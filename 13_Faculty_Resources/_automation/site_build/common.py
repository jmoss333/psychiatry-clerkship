"""Shared assembly logic for both audience builds (ms3 + resident).

Extracted 2026-07-26 (architecture review §3 rec 1.1/1.3). Before this module,
`build_deploy.py` and `resident_section.py` each carried their own copy of the
tokenizer, stopword set, synonym table, tool-keyword table, inverted-index
builder, and HTML polish/dark-mode passes. Those copies had measurably drifted:
22 of 37 synonym groups and 15 of 20 shared tool-keyword values differed between
the two sites. Everything both audiences need now lives here, once.

Two rules for anything added to this module:

1. **Audience-neutral only.** Anything that differs between ms3 and resident
   (nav, branding, which pages ship) stays in the caller. This module holds the
   machinery, not the content.
2. **Transforms must be verifiable.** Every HTML mutation here has a matching
   postcondition in `page_contract_failures()`. A transform that silently
   no-ops on a page authored slightly differently is the failure mode this
   module exists to eliminate — see the `rp-*` tools, which shipped without
   `clinical-warm.css`, the motion CSS, and the iframe link shim because they
   bypassed the pass entirely.

Deliberately NOT moved here: the `_headers` payload in `build_deploy.py`.
`tests/faculty-console-handler.test.mjs` regex-extracts that string literal from
the build script's source to assert the learner CSP, so it must remain a single
statically-inspectable literal in that file.
"""

from dataclasses import dataclass
import errno
import glob
import hashlib
from html.parser import HTMLParser
import json
import os
import re
import shutil
import subprocess
import sys
import time


def _copytree_error_is_all_eperm(error):
    """Return whether a shutil.Error contains only EPERM copy failures."""
    if not error.args or not isinstance(error.args[0], (list, tuple)) or not error.args[0]:
        return False
    for item in error.args[0]:
        if not isinstance(item, (list, tuple)) or len(item) < 3:
            return False
        detail = item[2]
        if isinstance(detail, OSError):
            if detail.errno != errno.EPERM:
                return False
        else:
            errno_token = "[Errno %d]" % errno.EPERM
            text = str(detail)
            if text != errno_token and not text.startswith(errno_token + " "):
                return False
    return True


def copytree_with_virtiofs_retry(source, destination, *, sleeper=time.sleep):
    """Copy a tree, retrying once after transient virtiofs EPERM metadata errors.

    Colima virtiofs can briefly expose newly created bind-mounted output entries
    with host ownership after their bytes have already copied.  Only that
    aggregate EPERM shape is retried; mixed and subsequent errors remain fatal.
    """
    try:
        return shutil.copytree(source, destination)
    except shutil.Error as error:
        if not _copytree_error_is_all_eperm(error):
            raise
    sleeper(2)
    return shutil.copytree(source, destination, dirs_exist_ok=True)

# ---------------------------------------------------------------------------
# Tokenizer (was duplicated: build_deploy.py + resident_section.py)
# ---------------------------------------------------------------------------

STOP = set(
    "a an and are as at be by for from has in is it of on or that the to was with you your".split()
)


def tok(text):
    """Lowercase → alnum-split → drop stopwords and 1-char tokens."""
    return [
        w
        for w in re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).split()
        if len(w) >= 2 and w not in STOP
    ]


# ---------------------------------------------------------------------------
# Synonym groups — union of the two previously-forked tables.
#
# MERGE POLICY: concatenate + dedupe, do NOT transitively merge groups that
# share a token. `build_synonyms()` already gives each token the union of every
# group it appears in, so overlapping groups compose correctly without being
# fused. Fusing them would be actively harmful: ["sud","alcohol","opioid",...]
# and ["cows","opioid withdrawal"] share "opioid", and merging would make a
# search for "cows" (opioid withdrawal) surface alcohol-withdrawal pages.
#
# Because this is a pure union, every synonym either site had before is still
# present — `check_search_quality.py`'s REQUIRED_SYNONYMS can only still pass.
# ---------------------------------------------------------------------------

# Groups that were present on the MS3 build.
_GROUPS_MS3 = [
    ["bpd", "borderline", "borderline personality", "emotionally unstable", "eupd"],
    # Keep broad anxiety searches from being dominated by panic case transcripts.
    ["anxiety", "generalized anxiety", "gad", "worry"],
    ["panic", "panic attack"],
    ["depression", "depressed", "mdd", "major depressive", "low mood", "hopeless"],
    ["bipolar", "manic", "mania", "bipolar disorder", "mood stabilizer"],
    ["ptsd", "trauma", "post traumatic", "complex trauma", "cptsd"],
    ["psychosis", "psychotic", "hallucination", "delusion", "thought disorder", "schizophrenia"],
    ["sud", "substance", "addiction", "alcohol", "drugs", "substance use", "opioid"],
    ["si", "suicide", "suicidal", "self harm", "nssi", "safety planning"],
    ["sleep", "insomnia"],
    ["adolescent", "teen", "teenager", "youth", "child", "children", "minor", "pediatric"],
    ["geriatric", "elderly", "older adult", "senior", "dementia"],
    ["perinatal", "pregnant", "postpartum", "maternal", "pregnancy"],
    ["discharge", "transition", "aftercare", "follow up", "disposition"],
    ["referral", "consult", "consultation", "handoff"],
    ["crisis", "emergency", "urgent", "acute"],
    ["assessment", "screening", "evaluation", "screen"],
    ["safety", "safety plan", "stanley brown", "crisis plan"],
    ["medication", "med", "rx", "prescription", "drug", "pharmacology"],
    ["family", "caregiver", "parent", "partner", "spouse", "relational"],
    ["mse", "mental status exam", "mental status"],
    ["ciwa", "alcohol withdrawal"],
    ["cows", "opioid withdrawal"],
    ["cssrs", "columbia", "suicide severity"],
    ["frst", "violence", "aggression", "violence risk"],
    ["ee", "expressed emotion"],
    ["ddx", "differential", "differential diagnosis"],
    ["capacity", "decisional capacity", "consent", "informed consent"],
    ["catatonia", "lorazepam", "bush francis"],
    ["delirium", "confusion", "encephalopathy", "inattention"],
    ["agitation", "restraint", "de-escalation", "seclusion"],
    ["nms", "neuroleptic malignant"],
    ["antipsychotic", "neuroleptic", "clozapine"],
    ["lithium", "valproate", "lamotrigine"],
    ["ss", "serotonin syndrome"],
    ["td", "tardive dyskinesia", "tardive"],
    ["ama", "against medical advice", "discharge ama"],
    ["dts", "delirium tremens"],
    ["wke", "wernicke", "wernicke encephalopathy"],
    ["aws", "alcohol withdrawal"],
    ["eps", "extrapyramidal", "extrapyramidal symptoms"],
    ["eating", "eating disorder", "anorexia", "bulimia", "binge eating", "refeeding", "arfid"],
]

# Groups the resident build had that MS3 did not. Most of the resident table was
# a narrower restatement of the MS3 groups above (already covered by the union);
# these are the genuinely resident-originated clinical concepts, and they are now
# available to BOTH sites.
_GROUPS_RES_ONLY = [
    ["ect", "neuromodulation", "tms"],
    ["commitment", "involuntary", "blue paper", "hold"],
    ["supervision", "epa", "milestone", "teaching", "feedback"],
    ["clozapine", "trs", "treatment resistant"],
    ["catatonia", "lorazepam", "bush francis", "bfcrs"],
]


def _dedupe_groups(*group_lists):
    seen, out = set(), []
    for groups in group_lists:
        for g in groups:
            key = frozenset(g)
            if key not in seen:
                seen.add(key)
                out.append(list(g))
    return out


SYNONYM_GROUPS = _dedupe_groups(_GROUPS_MS3, _GROUPS_RES_ONLY)


def build_synonyms(groups=None):
    """token -> sorted list of co-group tokens. Bidirectional within each group."""
    syn = {}
    for g in groups if groups is not None else SYNONYM_GROUPS:
        toks = set()
        for term in g:
            toks.update(tok(term))
        for t in toks:
            syn.setdefault(t, set()).update(toks - {t})
    return {k: sorted(syn[k]) for k in sorted(syn)}


def quiz_cache_bust(quizzes_path):
    """Content-hash cache-bust for quizzes.json.

    Replaces the int(time.time()) value that made every deploy byte-differ in
    review.html/shelf-mode.html and busted learner caches even when quizzes.json
    was unchanged. Same content -> same URL -> reproducible builds + honest caching.
    """
    with open(quizzes_path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()[:12]


# ---------------------------------------------------------------------------
# Tool search keywords — union of the two forked tables, per key.
#
# Neither side was a superset: MS3 was richer for most keys that differed, but
# `review.html` and `shelf-mode.html` had resident-only terms ("rotation",
# "board review") that MS3 lacked. Union
# preserves both. Resident-only tools (rp-*) are included and are simply never
# referenced by the MS3 nav, so they cost that build nothing.
#
# NOTE (follow-on, architecture review rec 1.2): this table's real home is a
# `searchKeywords` field on `tool_registry.json`, which already exists and has a
# schema. Keeping it here for now so this change stays a pure de-duplication.
# ---------------------------------------------------------------------------

_TOOLKW_MS3 = {
    "mse.html": "mental status exam appearance behavior speech mood affect thought process content perception cognition insight judgment interview",
    "interview-circle.html": "interview circle radial domain map psychiatric intake history hpi chief complaint substance family social mental status safety risk non-linear conversation clinical skills interviewing not a checklist",
    "communication-practice.html": "what do you say next communication practice branching dialogue rapid spoken drill say it out loud rehearsal timer 20 second suicide psychosis validation rupture repair medication ambivalence family meeting collateral motivational interviewing relational skills",
    "diagnostic-reasoning.html": "diagnostic reasoning workbench differential diagnosis problem representation illness script bayesian updating diagnostic humility anchoring premature closure syndrome formulation inpatient psychiatry case practice delirium catatonia mania psychosis substance trauma personality",
    "family-systems.html": "family systems practice collateral call family meeting discharge barrier map expressed emotion psychoeducation confidentiality boundaries means safety caregiver support inpatient psychiatry",
    "family-turn-map.html": "family meeting speaking turns patient voice interruption invite patient to finish student communication",
    "three-chairs.html": "three chairs empty chair going home what stays private checking in rupture repair Sam Jo family meeting communication boundaries privacy listening consent expectations handoff support person",
    "deescalation-rehearsal.html": "verbal de-escalation rehearsal practice say it aloud frightened pacing patient agitation calm words personal space limit setting offer choices restless legs role-play simulation observer checklist",
    "pacing-case.html": "what's behind the pacing one-minute case akathisia restlessness anxious antipsychotic dose increase side effect inner urge to move differential",
    "family-listening-lab.html": "family meeting listening communication repair clarification patient voice support person student role-play",
    "family-meeting-sim.html": "family meeting simulator simulation rehearsal angry parent ambivalent spouse silent teen adolescent guardian discharge meeting involuntary hold interpreter household co-parents two homes older adult psychosis siblings struggling parent validation agenda safety planning means safety firearm non-blaming repair",
    "one-patient-six-weeks.html": "one patient six weeks longitudinal case arc six week rotation timeline alliance interview mental status exam differential diagnosis medical rule out medication ambivalence family collateral safety suicide discharge handoff reflection",
    # #429 — intent mapping for medication refusal, SUBMITTED FOR FACULTY REVIEW.
    # This string is both the tool's only indexed body AND its search snippet (`snip`,
    # the first 170 characters), so the clause that matters clinically — refusal is not
    # by itself evidence of incapacity — is deliberately the FIRST thing in it. The rest
    # carries the words a learner actually types on the unit (refuses / refusing /
    # refusal / refuse / declines / declining / medication / medications / meds /
    # treatment), because common.tok() does not stem: "refuses" cannot reach "refusal".
    # Audience-neutral and free of patient-specific legal or clinical direction by
    # design — it says what capacity IS assessed by, never what to do about a refusal.
    "capacity.html": "Patient refuses medication: refusal is not by itself evidence of incapacity. Decisional capacity is judged one decision at a time, by four abilities, understand, appreciate, reason, and communicate a choice, the same four that make informed consent meaningful. A patient who refuses medication may still have capacity to refuse a dose or decline treatment outright. Reach for this when a patient refuses or declines medications, when a patient is refusing medications or declining meds or treatment, and you need to tell a considered refusal from an impaired one. A patient refusing medications may be weighing side effects rather than failing to understand them. Refusal is a reason to assess, never a finding: a patient who refuses a medication may simply disagree, and a patient who accepts one may still lack capacity.",
    "oral.html": "treatment team rounding prep rounds presentation oral one liner assessment plan handoff gather present practice timer collateral update 30 second sixty 60 second micro update",
    "violence.html": "violence risk aggression frst agitation safety prediction de-escalation",
    "cssrs.html": "columbia suicide severity rating scale cssrs suicidal ideation screening safety planning",
    "withdrawal.html": "withdrawal alcohol ciwa opioid cows detox benzodiazepine taper thiamine",
    "reflection.html": "reflection professional identity formation reflective writing pif",
    "screeners.html": "phq-9 phq9 gad-7 gad7 depression anxiety screener screening score severity validated instrument cutoff",
    "scale-chooser.html": "which scale chooser rating scale screening instrument choose select phq-9 gad-7 cows ciwa 4at cam moca c-ssrs bfcrs aims audit-c rass what the score licenses",
    "shelf-mode.html": "shelf mode comat shelf exam simulation timed vignette question bank board review mixed blueprint mock test practice questions",
    "how-we-know.html": "how we know evidence provenance verbatim span citation critical appraisal source claim ledger journal club what the paper says",
    "review.html": "daily review spaced repetition srs flashcards sm-2 retention schedule due cards study streak memory test enhanced learning forgetting curve anki",
    "feedback.html": "feedback improve library suggest resource report broken link error confusing helpful rating comment survey suggestion box contact",
    "decision-aids.html": "algorithms decision aids visual trees flowchart rule out first move escalation ladder agitation restraint nms serotonin syndrome hyperthermia alcohol withdrawal timeline delirium tremens ciwa catatonia psychosis differential dark mode",
    "bfcrs.html": "bush francis catatonia rating scale bfcrs bfcsi catatonia screening immobility stupor mutism posturing catalepsy waxy flexibility negativism mitgehen gegenhalten echopraxia lorazepam challenge severity score",
    "question-bank-practice.html": "practice questions question bank comat shelf exam vignette single best answer sba two-tier confidence calibration trap feedback spaced repetition category filter mood psychosis anxiety substance neurocognitive pharmacology safety personality relational ethics",
}

_TOOLKW_RES = {
    "mse.html": "mental status exam appearance behavior speech mood affect thought",
    "interview-circle.html": "interview circle radial domain map intake history hpi substance family social mental status safety conversation interviewing checklist",
    # #429 — the resident short form. Kept a VERBATIM PREFIX of the MS3 entry above so
    # _merge_keywords() appends nothing and the shipped `snip` stays one readable
    # sentence pair; a re-worded twin here would tack its punctuation-bearing words onto
    # the end of the snippet (the merge de-dupes on raw whitespace-split words).
    "capacity.html": "Patient refuses medication: refusal is not by itself evidence of incapacity. Decisional capacity is judged one decision at a time, by four abilities, understand, appreciate, reason, and communicate a choice, the same four that make informed consent meaningful.",
    "oral.html": "rounding presentation oral assessment plan handoff timer collateral update 30 second sixty 60 second micro update",
    "violence.html": "violence risk aggression frst de-escalation",
    "cssrs.html": "columbia suicide severity rating scale ideation safety planning",
    "withdrawal.html": "withdrawal alcohol ciwa opioid cows benzodiazepine thiamine",
    "reflection.html": "reflection professional identity formation",
    "screeners.html": "phq-9 gad-7 depression anxiety screener cutoff",
    "scale-chooser.html": "which scale chooser rating scale screening instrument choose select phq-9 gad-7 cows ciwa 4at cam moca c-ssrs bfcrs aims audit-c rass what the score licenses",
    "shelf-mode.html": "board style question bank exam simulation vignette mixed blueprint mock test",
    "decision-aids.html": "algorithms decision aids trees escalation ladder nms serotonin withdrawal timeline ciwa catatonia",
    "bfcrs.html": "bush francis catatonia rating scale immobility mutism posturing waxy flexibility lorazepam challenge",
    "how-we-know.html": "how we know evidence provenance verbatim span citation critical appraisal source claim ledger journal club what the paper says",
    "review.html": "daily review spaced repetition srs flashcards retention due cards streak board review test enhanced learning forgetting curve",
    "feedback.html": "feedback improve library suggest resource report broken link error confusing helpful comment suggestion box",
    "rp-agitation.html": "agitation ladder prn trainer restraint de-escalation seclusion intramuscular haloperidol lorazepam olanzapine decision escalation",
    "rp-brief-psych.html": "five good minutes brief psychotherapy coach supportive bedside therapeutic conversation skills",
    "rp-canon-quiz.html": "canon quiz 200 paper spine landmark trials evidence self test board review recall",
    "rp-post-event-huddle.html": "post-event learning huddle debrief after an event agitation shift change handoff room move reassessment patient voice team communication system condition quality improvement systems practice",
}


def _merge_keywords(primary, secondary):
    """Union tokens per key, primary order first, then secondary-only tokens."""
    out = dict(primary)
    for key, extra in secondary.items():
        if key not in out:
            out[key] = extra
            continue
        have = out[key].split()
        seen = set(have)
        out[key] = " ".join(have + [w for w in extra.split() if w not in seen and not seen.add(w)])
    return out


TOOL_KEYWORDS = _merge_keywords(_TOOLKW_MS3, _TOOLKW_RES)


# ---------------------------------------------------------------------------
# Search index (was duplicated verbatim)
# ---------------------------------------------------------------------------


@dataclass
class _PassageElement:
    tag: str
    hidden: bool
    closed_details: bool = False
    seen_summary: bool = False


class _SearchPassageHTML(HTMLParser):
    """Keep readable source text, never embedded code or unrevealed exercises."""

    _omit = {"script", "style", "template", "pre", "code", "noscript", "svg", "head",
             "button", "select", "textarea", "h1", "h2", "h3", "h4", "h5", "h6", "table"}
    _blocks = {"p", "div", "section", "article", "header", "footer", "blockquote", "li",
               "ul", "ol", "dl", "dt", "dd", "figure", "figcaption", "details", "summary"}
    _void = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
             "meta", "param", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.stack = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        parent = self.stack[-1] if self.stack else None
        blocked = bool(parent and parent.hidden)
        if parent and parent.closed_details:
            # Only the first direct summary is displayed while the disclosure is closed.
            blocked = blocked or tag != "summary" or parent.seen_summary
            if tag == "summary":
                parent.seen_summary = True
        classes = (attributes.get("class") or "").split()
        if "fd-bedside-case__closed" in classes or "fd-bedside-case__open" in classes:
            details = next((node for node in reversed(self.stack) if node.tag == "details"), None)
            if details:
                inactive = "fd-bedside-case__open" if details.closed_details else "fd-bedside-case__closed"
                blocked = blocked or inactive in classes
        omitted = (tag in self._omit or "hidden" in attributes
                   or attributes.get("aria-hidden", "").lower() == "true"
                   or re.search(r"(?:display\s*:\s*none|visibility\s*:\s*hidden)\b",
                                attributes.get("style", ""), re.I))
        if not blocked and tag == "code":
            self.parts.append("\x00omit-code\x00")
        elif not blocked and (tag in self._blocks or omitted or tag in {"br", "hr"}):
            self.parts.append("\n\n")
        if tag not in self._void:
            self.stack.append(_PassageElement(tag, blocked or bool(omitted),
                                              closed_details=tag == "details" and "open" not in attributes))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self._void:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break
        if not (self.stack and self.stack[-1].hidden) and (tag in self._blocks or tag in self._omit - {"code"}):
            self.parts.append("\n\n")

    def handle_data(self, data):
        if self.stack:
            parent = self.stack[-1]
            if parent.hidden or parent.closed_details:
                return
            data = re.sub(r"(?m)^[ \t]{2,}", " ", data)
        self.parts.append(data)


def _search_passages(raw):
    """Complete source prose for excerpts, separate from the legacy scoring text.

    This is a conservative Markdown cleaner, not a renderer. Tables, headings,
    code and metadata are omitted rather than presented without their context.
    No character cap: a matching sentence may occur at the end of a long block.
    """
    raw = raw.lstrip("\ufeff").replace("\r\n", "\n")
    raw = re.sub(r"\A(---|\+\+\+)[ \t]*\n.*?\n\1[ \t]*(?:\n|$)", "", raw, flags=re.S)
    # Remove fences before parsing HTML: a code sample may contain an unclosed
    # tag, which must not hide real prose that follows the closing code fence.
    unfenced, fence = [], None
    for line in raw.splitlines():
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", re.sub(r"^\s{0,3}(?:>\s*)+", "", line))
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
            continue
        if marker:
            fence = marker[1]
            unfenced.append("")
        else:
            unfenced.append(line)
    # Preserve Markdown line boundaries while the HTML parser discards comments,
    # hidden subtrees, scripts, styles and templates used by interactive lessons.
    parser = _SearchPassageHTML()
    parser.feed("\n".join(unfenced))
    parser.close()
    lines = "".join(parser.parts).splitlines()
    visible = []
    for line in lines:
        quote_free = re.sub(r"^\s{0,3}(?:>\s*)+", "", line)
        if re.match(r"^\s*(?:=+|-+)\s*$", quote_free) and visible:
            visible[-1] = ""  # Setext heading, not prose.
            continue
        if (re.match(r"^(?: {4}|\t)", quote_free)
                or re.match(r"^ {0,3}\[[^\]]+\]:", quote_free)
                or re.match(r"^\s{0,3}#{1,6}(?:\s|$)", quote_free)
                or re.match(r"^\s*(?:[-*_]\s*){3,}$", quote_free)
                or re.search(r"(?<!\\)\|", quote_free)):
            visible.append("")
            continue
        item = re.match(r"^\s*(?:[-+*]|\d+[.)])\s+(.*)$", quote_free)
        if item:
            visible.extend(["", item[1]])
        else:
            visible.append(quote_free)

    passages, seen = [], set()
    for block in re.split(r"\n\s*\n", "\n".join(visible)):
        # Code inside a sentence can carry a drug name or negation: omit the
        # whole block rather than manufacture a different sentence by deletion.
        if "\x00omit-code\x00" in block or re.search(r"(`+).*?\1", block, flags=re.S):
            continue
        block = re.sub(r"!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)", "", block)
        block = re.sub(r"!\[[^\]]*\](?:\[[^\]]*\])?", "", block)
        block = re.sub(r"\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)", r"\1", block)
        block = re.sub(r"\[\^[^\]]+\]", "", block)
        block = re.sub(r"\[([^\]]+)\]\[[^\]]*\]", r"\1", block)
        block = re.sub(r"\[([^\]]+)\]", r"\1", block)
        block = re.sub(r"(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1", r"\2", block, flags=re.S)
        block = re.sub(r"(?<!\w)([*_])(?=\S)(.+?)(?<=\S)\1(?!\w)", r"\2", block, flags=re.S)
        block = re.sub(r"\\([\\`*_{}\[\]()#+\-.!>~|])", r"\1", block)
        block = re.sub(r"\s+", " ", block).strip()
        # Existing page-specific naming exceptions do not authorize new surfaces.
        # Omit the whole passage so excerpts keep exact source wording elsewhere.
        if "ReConnect" in block:
            continue
        if block and not block.startswith("Review status:") and block not in seen:
            passages.append(block)
            seen.add(block)
    return passages


class _SearchProse(HTMLParser):
    """Keep the words learners can read or hear in embedded activity markup."""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.links = []
        self.skip = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip = True
        elif not self.skip:
            self.parts.extend(value for key, value in attrs
                              if key in ("alt", "aria-label", "placeholder", "title") and value)
            if tag == "a":
                self.links.extend(value for key, value in attrs
                                  if key == "href" and value and value.startswith(("https://", "http://")))

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip = False

    def handle_data(self, text):
        if not self.skip:
            self.parts.append(text)


def build_search_index(nav, out_dir, tool_keywords=None, label="", reachable_refs=None):
    """Pre-tokenized inverted index + bidirectional synonyms → search-index.json.

    Weights: title 4, section 2, markdown headings 2, body 1.

    Each doc also carries `L`, its raw token count, and the index carries `avgLen`.
    Scorers divide tf by the BM25 pivot `(1 - b) + b*(L/avgLen)` with b = 0.5.

    Without any normalisation the model was raw tf, so a long catalogue page that
    mentions every topic once out-scored the page that teaches one: on the resident
    build `psychotherapy` returned podcast_library.md with psychotherapy.md outside
    the top five, and `cbt` and `psychodynamic` both returned rounds_questions.md.

    b = 0.5 and a PIVOT rather than sqrt(L/avgLen), both deliberately. A tool page's
    indexed body is its TOOL_KEYWORDS string — a couple of dozen tokens against a
    corpus mean near 1,400 — so its L is small for a reason that has nothing to do
    with how specific the page is. Under sqrt that inflated every tool by ~10x and
    measurably broke clinical queries: `delirium` returned exp_consult.md instead of
    delirium.md, and `ptsd` returned t_dissociative.md instead of t_anxiety.md. The
    pivot's floor of (1-b) caps any short page's boost at 2x while still demoting a
    5x-mean catalogue page to ~0.3x, which fixes the catalogue problem without
    inventing a new one. Keeping magnitudes near their old range also matters because
    the exact-title bonus the scorers add is a flat +25: scaling every score down by a
    constant would quietly turn search into title-only matching.

    `hidden` means "not in the sidebar", which is NOT the same as "not reachable".
    Once the sidebar was replaced by the Library tab, a page could be placed in the
    Library (or required on the Path) and still carry the old hidden flag — and this
    function dropped it from the index, so the Library showed a page search could not
    find. On the resident build that silently hid 19 pages, including t_sleep.md,
    cultural_psychiatry.md, ect_neuromodulation.md and ethics_legal.md; MS3 lost 2.

    `reachable_refs` is the set of refs a learner can reach by browsing this site —
    Library-placed plus Path items, i.e. frontdoor_catalog.reachable_refs(payload).
    A hidden item in that set is indexed; a hidden item outside it (week1..week6.md,
    rotation-curator.html — the pages curriculum.json's libraryExclude removes from
    the Library on purpose) still is not. Callers that pass nothing keep the old
    hidden-is-excluded behaviour, which is what the unit tests exercise directly.
    """
    keywords = TOOL_KEYWORDS if tool_keywords is None else tool_keywords
    reachable = set(reachable_refs or ())
    postings, docs, lengths = {}, [], []
    passage_docs = {}

    def addtok(docid, text, wt):
        terms = tok(text)
        for t in terms:
            d = postings.setdefault(t, {})
            d[docid] = d.get(docid, 0) + wt
        return len(terms)

    for sec in nav:
        for it in sec["items"]:
            if it.get("hidden") and it["f"] not in reachable:
                continue
            f, k, title, section = it["f"], it["k"], it["t"], sec["section"]
            heads = body = link_targets = ""
            if k == "md":
                p = os.path.join(out_dir, "content", f)
                raw = open(p, encoding="utf-8").read() if os.path.exists(p) else ""
                btxt = []
                for ln in raw.split("\n"):
                    s = ln.strip()
                    if s.startswith("#"):
                        heads += " " + s.lstrip("#").strip()
                    else:
                        btxt.append(s)
                # Button IDs and layout classes would otherwise dilute the clinical
                # terms on illustrated pages under the index's length normalization.
                prose = _SearchProse()
                prose.feed("\n".join(btxt))
                prose.close()
                body = " ".join(prose.parts)
                # Keep linked sources searchable by identifier without putting URLs in the snippet.
                link_targets = " ".join(prose.links)
            else:
                body = keywords.get(f, "")
            docid = len(docs)
            clean = re.sub(r"[#>*_`|\[\]()/-]+", " ", body)
            clean = re.sub(r"\s+", " ", clean).strip()
            doc = {"t": title, "f": f, "k": k, "sec": section, "snip": clean[:170]}
            if k == "md":
                passage_docs[f] = _search_passages(raw)
            # Surface governance (risk-aware-publishing-warnings, Task 3): once nav
            # items carry a `.governance` triplet (annotate_navigation()), copy it
            # onto the matching search doc so the learner search UI can show the
            # same status without a second round-trip. Absent for nav that hasn't
            # been annotated (pre-governance builds, or tests exercising this
            # function directly) — nothing downstream requires the key to exist.
            governance = it.get("governance")
            if governance is not None:
                doc["governance"] = governance
            docs.append(doc)
            # Raw token count, NOT the weighted sum: document length is a property of
            # the page, and weighting it would make a long title count as four pages.
            doc["L"] = (addtok(docid, title, 4) + addtok(docid, section, 2)
                        + addtok(docid, heads, 2) + addtok(docid, body, 1) + addtok(docid, link_targets, 1))
            lengths.append(doc["L"])

    post, df = {}, {}
    for t, dd in postings.items():
        post[t] = [[docid, tf] for docid, tf in sorted(dd.items())]
        df[t] = len(dd)
    syn = build_synonyms()
    # Mean document length, so a scorer can apply the pivot above — see the
    # length-normalisation note in the docstring. Stored rather than derived so both
    # scorers (the SPA and check_search_quality.py) read the same number, and floored
    # at 1 so an all-empty fixture index cannot produce a zero divisor.
    avg_len = max(1.0, sum(lengths) / len(lengths)) if lengths else 1.0
    # Optional excerpt prose is fetched only when needed, keeping the offline
    # search index within its existing precache budget. Its URL binds exact bytes.
    passage_bytes = json.dumps({"version": 1, "docs": passage_docs},
                               ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    passage_file = "search-passages-%s.json" % hashlib.sha256(passage_bytes).hexdigest()
    # The resident assembler starts from the MS3 output tree. Replace its feed,
    # so neither stale prose nor another audience's source survives in this build.
    for old_file in os.listdir(out_dir):
        if old_file != passage_file and re.fullmatch(r"search-passages-[0-9a-f]{64}\.json", old_file):
            os.remove(os.path.join(out_dir, old_file))
    with open(os.path.join(out_dir, passage_file), "wb") as fh:
        fh.write(passage_bytes)
    idx = {"version": 1, "n": len(docs), "avgLen": avg_len,
           "synonyms": syn, "docs": docs, "postings": post, "df": df,
           "passagesFile": passage_file}
    with open(os.path.join(out_dir, "search-index.json"), "w", encoding="utf-8") as fh:
        fh.write(json.dumps(idx, ensure_ascii=False, separators=(",", ":")))
    print(
        "search-index%s: docs %d | tokens %d | synonym-keys %d"
        % (" (" + label + ")" if label else "", len(docs), len(post), len(syn))
    )
    return idx


# ---------------------------------------------------------------------------
# HTML passes
#
# Each transform below has a matching assertion in `page_contract_failures()`.
# ---------------------------------------------------------------------------

# Legacy mid-tone that failed WCAG AA against the warm surface.
CONTRAST_FIX = ("#87786a", "#665a4f")

SKIP_LINK = '<a class="skip-link" href="#root">Skip to content</a>'
# A-5: coarse pointers get 44px minimum hit targets (WCAG 2.1 AA 2.5.5 Target Size).
# Ships in the same <style> block as the skip-link so one injection covers both.
SKIP_LINK_CSS = (
    "<style>.skip-link{position:absolute;left:-999px;top:0;"
    "background:var(--surface,#fff);color:var(--primary-dark,#a84830);"
    "padding:8px 12px;z-index:1000}.skip-link:focus{left:8px}"
    "@media(pointer:coarse){.chip,.tab,.btn,.seg,button,"
    '[role="tab"],[role="button"]{min-height:44px}}</style>'
)
FAVICON_LINK = '<link rel="icon" href="/favicon.svg">'
CLINICAL_CSS_LINK = '<link rel="stylesheet" href="/clinical-warm.css">'
_CLINICAL_CSS_LINK_RE = re.compile(r"<link[^>]+clinical-warm\.css", re.IGNORECASE)


def _links_clinical_css(text):
    """True only when the shared dark-token stylesheet is linked as an ELEMENT.

    Deliberately not `"clinical-warm.css" in text`: that is what let a comment naming the file
    disable dark mode for a whole page (2026-09-10, the SPA shell).
    """
    return bool(_CLINICAL_CSS_LINK_RE.search(text))
# Usage analytics. CW_SITE tells the emitter which site it is on; CW_PAGE (when
# known at build time) tells it which page. The emitter sends only allowlisted
# keys and never an identifier. See
# docs/superpowers/specs/2026-09-04-usage-analytics-design.md
ANALYTICS_TAG = '<script src="/analytics.js" defer></script>'


def analytics_head(site, page=None):
    """The tags every built page carries, in <head> order.

    `page` must be a build-time-known literal identical to this page's own
    slug in shipped_pages.json (e.g. a tool's own output filename) -- never
    derived from a URL, query string, or anything read in the browser. Pass
    None for a file with no single fixed page identity: the SPA shell
    (index.html) serves dozens of content pages by client-side routing, so no
    one CW_PAGE literal could describe it truthfully, and a wrong one would be
    silently dropped by the collector's allowlist anyway (worse than none,
    since it looks instrumented but never counts).
    """
    tag = "<script>window.CW_SITE='%s'" % site
    if page:
        # Structurally safe, not just incidentally safe: every current slug is
        # already [A-Za-z0-9._-] (a filesystem basename), so this never fires
        # today -- but %s-into-a-single-quoted-JS-string has no enforcement of
        # that without this assertion, and a future slug source (or a typo)
        # could otherwise break out of the string literal.
        if not re.fullmatch(r"[A-Za-z0-9._-]+", page):
            raise ValueError(
                "analytics_head: page slug %r is not build-time-safe for JS "
                "string interpolation (must match [A-Za-z0-9._-]+)" % (page,)
            )
        tag += ";window.CW_PAGE='%s'" % page
    tag += "</script>" + ANALYTICS_TAG
    return tag


# Regex for the exact literal analytics_head() ever produces, so it can be
# removed again when a site's OWN enablement disagrees with what it inherited
# (see resident_section.py's reconciliation block, the only caller). Never
# used during a normal build -- there, the tag is either injected or it is
# not; this exists only to undo an inherited mismatch.
_ANALYTICS_TAG_RE = re.compile(
    r"<script>window\.CW_SITE='[A-Za-z0-9_-]+'"
    r"(?:;window\.CW_PAGE='[A-Za-z0-9._-]+')?</script>"
    r"<script src=\"/analytics\.js\" defer></script>\n?"
)


def strip_analytics_tag(text):
    """Remove the usage-analytics <script> tag(s) analytics_head() injects."""
    return _ANALYTICS_TAG_RE.sub("", text)


# The emitter file itself, co-located with this module (build_deploy.py has
# its own ANALYTICS_JS constant computed the same way; resident_section.py
# has none, since it normally inherits the file via the MS3 copytree -- this
# constant exists for the one case where it must copy the file itself: its
# own site enabled while ms3's build was not).
ANALYTICS_JS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "analytics.js")

ANALYTICS_MODES = ("off", "ms3", "res", "both")


def analytics_mode():
    """Read CLERKSHIP_ANALYTICS from the environment; default 'off'.

    See docs/superpowers/specs/2026-09-04-usage-analytics-design.md's Rollout
    section (steps 2-4): the emitter ships behind an off-by-default build
    flag so enabling it -- and with it, deciding the spec's open learner-
    notice question by omission -- is a deliberate, reversible, per-site call
    the repo owner makes, never a default an agent or a build silently picks.
    Values: off (default, ships nothing), ms3, res, both.
    """
    raw = os.environ.get("CLERKSHIP_ANALYTICS", "off").strip().lower()
    if raw not in ANALYTICS_MODES:
        raise ValueError(
            "CLERKSHIP_ANALYTICS must be one of %s, got %r"
            % ("|".join(ANALYTICS_MODES), raw)
        )
    return raw


def analytics_enabled_for(site, mode=None):
    """Whether `site` ('ms3' or 'res') should ship the usage-analytics emitter."""
    mode = analytics_mode() if mode is None else mode
    return mode == "both" or mode == site


# Pre-paint theme init: runs before first paint so dark mode never flashes. Injected only into
# pages that ship without their own boot (see apply_dark_mode's `"cw_theme" not in t` guard).
#
# This must stay BYTE-IDENTICAL to the inline <script> at the top of spa_index.html. It cannot
# import that script -- both run before anything else loads, which is the whole point -- so the
# duplication is structural, and test_common.py's TestThemeInit is what stops the two copies
# drifting. They already drifted once: the shell learned the 'system' mode on 2026-09-10 and this
# copy did not, which left a learner on a dark-preferring phone reading a dark shell and light
# tool pages. `cw_theme` holds a MODE (system/light/dark); documentElement holds the RESOLVED
# attribute (light/dark), so CSS only ever sees two values. An unrecognised or absent mode reads
# as system, not light -- a device that never expressed a preference follows its OS.
#
# ONE TRY PER CAPABILITY, never one around the lot. A browser can throw on the mere ACT of
# touching localStorage -- Chrome with site data blocked does -- and when the OS resolution sat
# inside the storage try, that throw aborted the boot before matchMedia was ever consulted.
# Nothing was painted; clinical-warm.css scopes the dark palette to [data-theme="dark"], so no
# attribute means light, and a storage-blocked learner on a dark OS got a white page with no
# control anywhere that could change it. Each capability is guarded on its own and each failure
# degrades to the safe default its own scenario row records.
#
# THE LISTENER LIVES HERE, and that is a placement decision rather than a convenience. 'system'
# resolved only at boot means "your OS as of page load", and since unset now reads as system that
# is the default for every existing device. The subscription belongs to the one piece of theme
# code present on EVERY themed page: the tool pages carry this boot and get no frontdoor modules
# at all, and the shell posts a resolved theme into a tool frame only on an explicit theme CHANGE,
# never on an OS flip -- so a controller-side listener would leave an embedded tool on the old
# palette for as long as the learner stayed in it. A second resolver beside this one is also the
# drift 0ed0a4c had to repair.
#
# The mode is re-read on every paint rather than captured, so the "only while system" gate is
# live: a learner who picks Light in the panel stops following the OS from that moment, in this
# tab and in any other. The listener repaints the ATTRIBUTE and nothing else -- it never writes
# cw_theme, so the panel's active segment is untouched and no render is needed.
#
# Four pages own their theme from <body> and carry no boot, so they get none of this
# (tests/theme-bootless-pages.test.mjs). A second owner repainting under their own state is a
# desync, not a feature.
THEME_INIT = (
    "<script>(function(){var q=null;try{q=(window.matchMedia&&"
    "window.matchMedia('(prefers-color-scheme: dark)'))||null;}catch(e){}"
    "function p(){var s=null;try{s=localStorage.getItem('cw_theme');}catch(e){}"
    "var m=(s==='light'||s==='dark'||s==='system')?s:'system';"
    "var a=(m==='system')?((q&&q.matches)?'dark':'light'):m;"
    "try{document.documentElement.setAttribute('data-theme',a);}catch(e){}}p();"
    "if(q){try{if(q.addEventListener){q.addEventListener('change',p);}"
    "else if(q.addListener){q.addListener(p);}}catch(e){}}})();</script>"
)

# ?theme-audit — a LOADER, not the tool. Every colour defect this library shipped in 2026-09 was
# the same thing: a colour that does not flip. The gate in bin/check_design_drift.py catches the
# four shapes it has been taught, on the routes someone encoded; this makes the whole family
# visible on ANY page, in five seconds, to a person. theme_audit.js is ~11 KB and would be dead
# weight on 30 pages, so what ships is this: ~200 bytes that fetch nothing unless the URL asks.
# rotation-curator.html is offline BY CONTRACT. check-static-site.mjs hard-fails on any network
# transport API in it — fetch, XHR, WebSocket, and `createElement("script")` among them — because
# the faculty edition builder must not be able to reach the network at all. A debug hook is not a
# reason to weaken that, so it is the one page that does not get the loader below. Found the hard
# way: the first build with the loader failed with "network transport API in rotation-curator.html".
NO_NETWORK_PAGES = frozenset({"rotation-curator.html"})

THEME_AUDIT_LOADER = (
    "<script>(function(){if(!/[?&]theme-audit\\b/.test(location.search))return;"
    "var s=document.createElement('script');s.src='/theme-audit.js';s.defer=true;"
    "document.head.appendChild(s);})();</script>"
)

MOTION_CSS = (
    "@media(prefers-reduced-motion:no-preference){"
    "@keyframes ccRise{from{transform:translateY(10px)}to{transform:none}}"
    ".cc-rise{animation:ccRise .28s ease both}}"
    "button:active,a.btn:active,.btn:active,.tab:active,.opt:active,.tyo:active,"
    ".tile:active,.chip:active,.navitem:active,.navsec:active,.qbtn:active,"
    ".deckbtn:active,.thmbtn:active{transform:scale(.975)}"
    "html{-webkit-tap-highlight-color:transparent}"
)

# In-iframe link interceptor: when a tool runs inside the SPA shell, route its
# index.html?page=/?tool= links to the parent so they open in-app rather than
# nesting a second SPA or dead-ending in a new tab.
IFRAME_NAV = (
    "<!--ifn--><script>(function(){if(window.self===window.top)return;"
    "document.addEventListener('click',function(ev){"
    "var a=ev.target&&ev.target.closest&&ev.target.closest('a[href]');if(!a)return;"
    "var m=(a.getAttribute('href')||'').match(/index\\.html\\?(page|tool)=([^&#\"']+)/);"
    "if(m){ev.preventDefault();try{window.parent.postMessage("
    "{type:'openPage',f:decodeURIComponent(m[2])},'*');}catch(_){}}}, true);})();</script>"
)

# Direct-open way back (2026-11-09). A tool opened in its own tab -- the curriculum pages link
# several with target="_blank", and any shared tool URL lands this way -- had no route to the
# rest of the site: no header, no nav, and the browser's Back button goes nowhere in a new tab.
# Inside the shell the tool is framed under the shell's own header, so this does nothing there
# (the same self/top test IFRAME_NAV uses, inverted). One in-flow link after the skip link; it
# is not fixed, so it cannot cover a tool's own bars, and it is hidden in print.
HUB_LINK = (
    "<!--hub--><style>.cw-hub{display:block;padding:8px 16px;"
    "font:600 13px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;"
    "background:var(--surface,#fff);color:var(--text,#3b332c);"
    "border-bottom:1px solid var(--border,#e4ded3);text-decoration:none}"
    ".cw-hub:hover,.cw-hub:focus{text-decoration:underline}"
    "@media(pointer:coarse){.cw-hub{padding:13px 16px}}"
    "@media print{.cw-hub{display:none}}</style>"
    "<script>(function(){if(window.self!==window.top)return;"
    "function add(){var b=document.body;if(!b||b.querySelector('.cw-hub'))return;"
    "var a=document.createElement('a');a.className='cw-hub';a.href='/?tab=library';"
    "a.textContent='\u2190 Library';a.setAttribute('aria-label','Back to the Library');"
    "var s=b.querySelector('.skip-link');"
    # Inside a <nav> landmark, so a screen reader's landmark list finds it and axe's `region`
    # rule stops reporting it as orphan content on every directly opened tool (2026-11-25).
    "var n=document.createElement('nav');n.setAttribute('aria-label','Site');n.appendChild(a);"
    "if(s&&s.parentNode===b){b.insertBefore(n,s.nextSibling);}else{b.insertBefore(n,b.firstChild);}}"
    "if(document.body){add();}else{document.addEventListener('DOMContentLoaded',add);}})();</script>"
)


# What a page says about its own review never ships. The site's notice above every page and tool
# gives the live answer, read from the sign-off ledger on each build. Words in the page are fixed, so
# they go wrong the day it is signed or changed: on 2026-12-27 six signed pages still called
# themselves pending. Only the built copy changes, so no signature on a source is touched.
_REVIEW_STAMP = r"eviewed and attested by [^()\n]{3,60}?(?: \(\d{4}-\d\d-\d\d\)| — \d{4}-\d\d-\d\d)"
_PAGE_REVIEW_WORDS = re.compile(
    r"^> \*\*Review status:\*\*.*\n?"
    r"|^> \*\*R" + _REVIEW_STAMP + r"\.\*\*[ \t]*\n?"
    r"|(?:^| · )\*\*Pending re-attestation:\*\*.*"
    r"|(?: —|;| and) r" + _REVIEW_STAMP +
    r"| R" + _REVIEW_STAMP + r"\."
    r"| and carry faculty signature as of \d{4}-\d\d-\d\d"
    r"| Pending faculty attestation\.",
    re.MULTILINE,
)
# A tool's label sits inside its code, so it is matched word for word. When one of these tools is next
# edited for another reason, take the label out of its source and delete its row here.
_TOOL_REVIEW_WORDS = {
    "family-meeting-sim.html": (
        ('<span class="pill draft">Draft · faculty review pending</span>', ""),
        ('<span class="pill draft">Draft</span>', ""),
    ),
    "interaction-cards.html": ((", faculty-attested 2026-08-23.", "."),),
    "rp-post-event-huddle.html": (
        (" Event 1 attested 2026-09-04; Event 2 pending faculty attestation.", ""),
    ),
}


def strip_review_banners(out_dir):
    """Take what each built page and tool says about its own review out of it."""
    n = 0
    tools = [os.path.join(out_dir, "tools", name) for name in sorted(_TOOL_REVIEW_WORDS)]
    for f in glob.glob(os.path.join(out_dir, "content", "*.md")) + [f for f in tools if os.path.exists(f)]:
        with open(f, encoding="utf-8") as fh:
            t = fh.read()
        t2 = _PAGE_REVIEW_WORDS.sub("", t) if f.endswith(".md") else t
        for words, instead in _TOOL_REVIEW_WORDS.get(os.path.basename(f), ()):
            t2 = t2.replace(words, instead)
        if t2 != t:
            with open(f, "w", encoding="utf-8") as fh:
                fh.write(t2)
            n += 1
    return n


# DECISION: facilitator-material-relabel-only (decisions.json, 2026-09-24). The notes for whoever
# leads a Case of the Week stay on the learner page, but their headings said "not for learner
# distribution" to the learner reading them. The built page gets one label that is true there.
_FACILITATOR_HEADING = re.compile(
    r"^(#{1,6} (?:Part 2 — )?Facilitator (?:notes|guide)).*"
    r"(?:\n+\*\(Keep separate from the learner handout\.\)\*)?",
    re.IGNORECASE | re.MULTILINE,
)


def label_facilitator_notes(out_dir):
    """Head the notes for whoever leads a case with words that are true on a learner page."""
    n = 0
    for f in glob.glob(os.path.join(out_dir, "content", "*.md")):
        with open(f, encoding="utf-8") as fh:
            t = fh.read()
        t2 = _FACILITATOR_HEADING.sub(r"\1 (try the questions first)", t, count=1)
        if t2 != t:
            with open(f, "w", encoding="utf-8") as fh:
                fh.write(t2)
            n += 1
    return n


def strip_claim_anchors(out_dir, known_ids):
    """Remove `[^source-id]` claim anchors from built markdown.

    Anchors bind an individual claim to the registry source that backs it, so a
    number can't sit unsourced beside sourced ones (see
    validate_claim_anchors.py). They are author- and reviewer-facing metadata and
    never ship — a learner should read the sentence, not the bookkeeping.

    Only anchors naming a REAL registry id are stripped. The validator uses a
    permissive pattern because it has to catch typos, but a build-time rewrite
    must never damage prose: `arr[^2]` and a regex sample like `[^a-z]` both
    match the permissive pattern, and both survive here untouched.
    """
    ids = sorted({i for i in (known_ids or []) if i}, key=len, reverse=True)
    if not ids:
        return 0
    pattern = re.compile(r"\[\^(?:%s)\]" % "|".join(re.escape(i) for i in ids))
    n = 0
    for f in glob.glob(os.path.join(out_dir, "content", "*.md")):
        t = open(f, encoding="utf-8").read()
        t2 = pattern.sub("", t)
        if t2 != t:
            open(f, "w", encoding="utf-8").write(t2)
            n += 1
    return n


def apply_contrast_fix(paths):
    """Darken the legacy mid-tone so it clears WCAG AA."""
    old, new = CONTRAST_FIX
    n = 0
    for f in paths:
        if not os.path.exists(f):
            continue
        t = open(f, encoding="utf-8").read()
        t2 = t.replace(old, new)
        if t2 != t:
            open(f, "w", encoding="utf-8").write(t2)
            n += 1
    return n


def copy_required_sources(pairs, lib_root, dest_dir, label=""):
    """Copy (source_rel, dest_name) pairs into dest_dir, aborting on ANY missing source.

    The resident derived-twin build starts as a copytree of the finished MS3
    build, so a bare `if os.path.exists(...)` skip means a renamed resident-only
    source silently ships the inherited MS3 file under the resident nav title
    with every gate green (2026-08-01 audit, reproduced). Collect every missing
    source and abort, mirroring build_deploy.py's _abort_missing convention.
    """
    missing = [src for src, _ in pairs if not os.path.exists(os.path.join(lib_root, src))]
    if missing:
        print(
            "BUILD ABORTED — %d required source file(s) missing%s:"
            % (len(missing), " (" + label + ")" if label else "")
        )
        for src in missing:
            print("   -", src)
        raise SystemExit(1)
    for src, dst in pairs:
        shutil.copyfile(os.path.join(lib_root, src), os.path.join(dest_dir, dst))
    return len(pairs)


def apply_verified_replacements(text, substitutions, label=""):
    """Apply (needle, replacement) pairs in order; abort if ANY needle is absent.

    The resident rebrand previously used bare str.replace() chains, so a reword
    of the MS3 shell copy silently shipped MS3 branding and the MS3 audience
    disclaimer on the resident site. Every needle is checked at its application
    point (order matters: earlier replacements may legitimately consume later
    needles' context) and all failures are reported together.
    """
    stale = []
    for needle, replacement in substitutions:
        if needle in text:
            text = text.replace(needle, replacement)
        else:
            stale.append(needle)
    if stale:
        print(
            "BUILD ABORTED — %d rebrand needle(s) failed to match%s:"
            % (len(stale), " (" + label + ")" if label else "")
        )
        for needle in stale:
            print("   - %r" % (needle[:100],))
        raise SystemExit(1)
    return text


def apply_page_chrome(path, is_index=False):
    """Skip-link, root anchor, favicon. Idempotent."""
    t = open(path, encoding="utf-8").read()
    o = t

    if not is_index:
        t = t.replace('<div id="root"></div>', '<main id="root"></main>')
        # Some tool sources already ship a <main> wrapper but no id — give the
        # skip-link a resolvable #root target without duplicating an existing id.
        if 'id="root"' not in t and "<main" in t:
            t = re.sub(r"<main(?![^>]*\bid=)", '<main id="root"', t, count=1)

    if "rel=\"icon\"" not in t and "<head>" in t:
        t = t.replace("<head>", "<head>\n" + FAVICON_LINK, 1)

    # The SPA shell ships its own skip-link (href="#content") — never double-inject.
    if 'class="skip-link"' not in t and "<body" in t:
        t = re.sub(r"(<body[^>]*>)", r"\1\n" + SKIP_LINK, t, count=1)
    if ".skip-link{" not in t and "</head>" in t:
        t = t.replace("</head>", SKIP_LINK_CSS + "\n</head>", 1)

    # WP-03: bare accent text (--primary #bc573a, darkened from #c25a3c 2026-09-10) is
    # ~4.2:1 on the light backgrounds and still
    # fails WCAG AA for normal-size text. Repoint to --primary-dark; the literal fallback
    # covers tools whose light :root lacks the token, and clinical-warm.css overrides
    # --primary-dark to #dd9277 in dark mode, which also passes. The closing paren in the
    # pattern leaves --primary-dark/--primary-light alone, and only text colour is
    # rewritten — backgrounds and borders keep the brand accent.
    # check-static-site.mjs hard-fails on any bare occurrence surviving into the build.
    # Tool pages only — the SPA shell is deliberately excluded, matching the pre-refactor
    # pass. The pattern also matches `border-color:var(--primary)`, so widening it to the
    # index would silently restyle shell borders as well as text.
    if not is_index:
        t = re.sub(r"color:\s*var\(--primary\)", "color:var(--primary-dark,#a84830)", t)

    if t != o:
        open(path, "w", encoding="utf-8").write(t)
    return t != o


def apply_dark_mode(path, is_index=False, cache_bust=None, page_slug=None, inject_analytics=False):
    """Theme init, dark tokens via clinical-warm.css, motion CSS, iframe nav shim.

    `page_slug` is this file's own build-time-known slug (its basename, passed
    by `apply_full_page_pass` below) -- used only for the usage-analytics tag.

    `inject_analytics` gates the usage-analytics tag ONLY -- every other
    transform here is unconditional. Defaults False (the flag's own default;
    see analytics_enabled_for()) so a caller that does not pass it explicitly
    never ships the emitter by accident.
    """
    t = open(path, encoding="utf-8").read()
    o = t

    if "--on-brand:#" not in t:
        t = t.replace("--surface:#ffffff;", "--surface:#ffffff; --on-brand:#ffffff;", 1)
    t = re.sub(r"(background(?:-color)?)\s*:\s*#(?:fff|ffffff)\b", r"\1:var(--surface)", t)
    t = re.sub(r"color\s*:\s*#(?:fff|ffffff)\b", "color:var(--on-brand)", t)

    if "cw_theme" not in t and "<head>" in t:
        t = t.replace("<head>", "<head>\n" + THEME_INIT, 1)

    if (os.path.basename(path) not in NO_NETWORK_PAGES
            and "theme-audit.js" not in t and "</head>" in t):
        t = t.replace("</head>", THEME_AUDIT_LOADER + "\n</head>", 1)

    # Dark tokens come from the linked stylesheet — one file, not N inline copies.
    #
    # _links_clinical_css matches the <link> ELEMENT, not the bare filename. A substring test
    # here shipped the entire SPA shell with NO dark palette on 2026-09-10: a source comment in
    # spa_index.html happened to name the file, the guard read that as "already linked", and
    # skipped the injection. Nothing failed — the shell simply stayed light with data-theme="dark"
    # stamped on <html>. Same fix applied to the missing-asset check below, which was fooled
    # identically and so could not report it.
    #
    # EVERY tool links it since 2026-12-25 (the Clear look), including the eight that ship their own
    # [data-theme="dark"] block. Those used to be skipped so the shared sheet could not override
    # their private palettes; one look across the library means it now should. Linked after the
    # tool's own <style>, so the shared tokens win in both themes, and any token only that tool
    # declares (The Interview Room's room colours) keeps its own light and dark values.
    if not _links_clinical_css(t) and "</head>" in t:
        t = t.replace("</head>", CLINICAL_CSS_LINK + "\n</head>", 1)

    # Usage analytics. Injected here so every polished page carries it from one
    # source; the emitter itself sends only allowlisted keys. The default site
    # is ms3 because resident_section.py derives the resident build from the
    # MS3 one and rewrites CW_SITE in its own pass (see resident_section.py).
    # Gated behind CLERKSHIP_ANALYTICS (off by default -- see
    # analytics_enabled_for()): the spec's Rollout step 2 requires the emitter
    # ship behind an off-by-default build flag, so a caller that does not ask
    # for it must get nothing, not a tag pointing at a file nobody copied.
    if inject_analytics and "analytics.js" not in t and "</head>" in t:
        t = t.replace("</head>", analytics_head("ms3", page_slug) + "\n</head>", 1)

    if "cc-rise" not in t and "</style>" in t:
        t = t.replace("</style>", MOTION_CSS + "\n</style>", 1)

    if not is_index and "<!--ifn-->" not in t and "</body>" in t:
        t = t.replace("</body>", IFRAME_NAV + "\n</body>", 1)

    if not is_index and "<!--hub-->" not in t and "</body>" in t:
        t = t.replace("</body>", HUB_LINK + "\n</body>", 1)

    if cache_bust:
        t = t.replace('"quizzes.json"', '"quizzes.json?v=' + cache_bust + '"').replace(
            "'quizzes.json'", "'quizzes.json?v=" + cache_bust + "'"
        )

    if t != o:
        open(path, "w", encoding="utf-8").write(t)
    return t != o


# ---------------------------------------------------------------------------
# Shared learner-logic snippets — single-sourced, build-injected.
# ---------------------------------------------------------------------------
# The SM-2 grader is learner-facing scheduling logic shared by three tools
# (question bank, family systems, daily review). Hand-synced copies drifted
# (2026-08 audit: review.html carried a third divergent variant). The canonical
# body lives in one .js file per marker; each consumer carries only the marker.
# tests/sm2-behavior.test.mjs pins the behaviour; tests/family-srs-parity.test.mjs
# pins consumer wiring; page_contract_failures() below turns a skipped injection
# into a hard build failure.
SNIPPET_MARKERS = {
    "/*__SM2_APPLY_GRADE__*/": "sm2_apply_grade.js",
    "/*__PHI_HEURISTIC__*/": "phi_heuristic.js",
    "/*__SW_REGISTER__*/": "sw_register.js",
    "/*__CALIB_LOG__*/": "calib_log.js",
    # Nested: calib_log.js itself carries this marker, so it must come AFTER CALIB_LOG in
    # this (insertion-ordered) dict. Inert unless CLERKSHIP_OUTCOMES stamps CW_OUTCOMES.
    "/*__OUTCOME_TALLY__*/": "outcome_tally.js",
    "/*__PHASE_POLICY__*/": "phase_policy.js",
    "/*__SESS_CAPSULE__*/": "sess_capsule.js",
    "/*__BLOCK_STORE__*/": "block_store.js",
    "/*__SESSION_RECEIPT__*/": "session_receipt.js",
    "/*__SRS_STORE__*/": "srs_store.js",
    "/*__FAM_RETRIEVAL__*/": "fam_retrieval.js",
    "/*__RX_RETRIEVAL__*/": "rx_retrieval.js",
    "/*__CONCEPT_RECALL__*/": "concept_recall.js",
    "/*__TODAYS_FIVE__*/": "todays_five.js",
    "/*__FD_STATE__*/": "frontdoor/fd_state.js",
    "/*__FD_READING_PLACE__*/": "frontdoor/fd_reading_place.js",
    "/*__FD_TOOL_PINS__*/": "frontdoor/fd_tool_pins.js",
    "/*__FD_CAPTURE_EMAIL__*/": "frontdoor/fd_capture_email.js",
    "/*__FD_DATA__*/": "frontdoor/fd_data.js",
    "/*__FD_ICONS__*/": "frontdoor/fd_icons.js",
    "/*__FD_OFFLINE__*/": "frontdoor/fd_offline.js",
    "/*__FD_EDITION_CATALOG__*/": "frontdoor/fd_edition_catalog.js",
    "/*__FD_EDITION_CONTRACT__*/": "frontdoor/fd_edition_contract.js",
    "/*__FD_EDITION_PROJECT__*/": "frontdoor/fd_edition_project.js",
    "/*__FD_EDITION_V1_SALVAGE__*/": "frontdoor/fd_edition_v1_salvage.js",
    "/*__QR_GENERATOR_1_4_4__*/": "vendor/qrcode-generator-1.4.4.js",
    "/*__FD_CURATOR__*/": "frontdoor/fd_curator.js",
    "/*__FD_EDITION_STUDENT__*/": "frontdoor/fd_edition_student.js",
    "/*__FD_TODAY__*/": "frontdoor/fd_today.js",
    "/*__FD_DUE__*/": "frontdoor/fd_due.js",
    "/*__FD_BLOCK__*/": "frontdoor/fd_block.js",
    "/*__FD_APP_PRACTICE__*/": "frontdoor/fd_app_practice.js",
    "/*__FD_APP__*/": "frontdoor/fd_app.js",
    "/*__FD_SHELL__*/": "frontdoor/fd_shell.js",
    "/*__FD_PATH__*/": "frontdoor/fd_path.js",
    "/*__FD_LIBRARY__*/": "frontdoor/fd_library.js",
    "/*__FD_CARE_NAVIGATOR__*/": "frontdoor/fd_care_navigator.js",
    "/*__FD_CARE_PACK__*/": "frontdoor/fd_care_pack.js",
    "/*__FD_CARE_PROFILE__*/": "frontdoor/fd_care_profile.js",
    "/*__FD_CARE_PACKET__*/": "frontdoor/fd_care_packet.js",
    "/*__FD_CARE_PACKET_SHEET__*/": "frontdoor/fd_care_packet_sheet.js",
    "/*__FD_CARE_SEARCH__*/": "frontdoor/fd_care_search.js",
    "/*__FD_CARE__*/": "frontdoor/fd_care.js",
    "/*__FD_READER__*/": "frontdoor/fd_reader.js",
    "/*__FD_PLAYER__*/": "frontdoor/fd_player.js",
    "/*__FD_OSCE_STATION__*/": "frontdoor/fd_osce_station.js",
    "/*__FD_MORGAN_EXPOSURE__*/": "frontdoor/fd_morgan_exposure.js",
    "/*__FD_FEVER_EXAMS__*/": "frontdoor/fd_fever_exams.js",
    "/*__FD_BEDSIDE_CASES__*/": "frontdoor/fd_bedside_cases.js",
    "/*__FD_REF_EVIDENCE__*/": "frontdoor/fd_ref_evidence.js",
    "/*__FD_READING_QUESTION__*/": "frontdoor/fd_reading_question.js",
    "/*__READING_REPLAY__*/": "reading_replay.js",
    "/*__FD_PAGE_CHANGED__*/": "frontdoor/fd_page_changed.js",
    "/*__FD_CASE_ROUNDS__*/": "frontdoor/fd_case_rounds.js",
    "/*__FD_GUIDE__*/": "frontdoor/fd_guide.js",
    "/*__FD_SEARCH__*/": "frontdoor/fd_search.js",
    "/*__FD_TREE__*/": "frontdoor/fd_tree.js",
    "/*__FD_SHEET__*/": "frontdoor/fd_sheet.js",
    "/*__FD_WIRE__*/": "frontdoor/fd_wire.js",
}


# ---------------------------------------------------------------------------
# Pre/post knowledge check (L8 outcomes design, DRAFT) -- off by default.
# ---------------------------------------------------------------------------
# CLERKSHIP_PREPOST=off|on. Deliberately NOT a SNIPPET_MARKERS entry: those always expand,
# and this one must expand to NOTHING in an off build. The shell carries the marker exactly
# once; the build replaces it either with frontdoor/fd_prepost.js (on) or with "" (off), and
# writes prepost_forms.json only when on. The resident shell is a copy of the MS3 one.
PREPOST_MODES = ("off", "on")
PREPOST_MARKER = "/*__FD_PREPOST__*/"
PREPOST_SNIPPET = os.path.join(os.path.dirname(os.path.abspath(__file__)), "frontdoor", "fd_prepost.js")
PREPOST_SIGNATURE = "function fdPrepostSectionHtml("


def prepost_mode():
    """Read CLERKSHIP_PREPOST from the environment; default 'off'."""
    raw = os.environ.get("CLERKSHIP_PREPOST", "off").strip().lower()
    if raw not in PREPOST_MODES:
        raise ValueError(
            "CLERKSHIP_PREPOST must be one of %s, got %r" % ("|".join(PREPOST_MODES), raw)
        )
    return raw


def prepost_enabled(mode=None):
    """Whether this build ships the pre/post knowledge-check UI and its forms."""
    mode = prepost_mode() if mode is None else mode
    return mode == "on"


def apply_prepost_marker(text, enabled=False):
    """Expand the shell's pre/post marker: the snippet when enabled, nothing otherwise.

    Fails closed (ValueError) when the marker is missing or duplicated, so a refactor of
    the shell cannot silently drop the off-by-default guarantee or ship two copies.
    """
    if text.count(PREPOST_MARKER) != 1:
        raise ValueError("pre/post marker %s missing or duplicated in the shell" % PREPOST_MARKER)
    body = open(PREPOST_SNIPPET, encoding="utf-8").read() if enabled else ""
    return text.replace(PREPOST_MARKER, body, 1)


def inject_shared_snippets(path):
    """Replace shared-snippet markers with their canonical bodies. Idempotent."""
    t = open(path, encoding="utf-8").read()
    out = t
    for marker, fname in SNIPPET_MARKERS.items():
        if marker in out:
            snip = open(
                os.path.join(os.path.dirname(os.path.abspath(__file__)), fname),
                encoding="utf-8",
            ).read()
            out = out.replace(marker, snip)
    if out != t:
        open(path, "w", encoding="utf-8").write(out)
        return True
    return False


# ---------------------------------------------------------------------------
# Outcome counters (L8 outcomes design, DRAFT) -- a second, independent gate.
# ---------------------------------------------------------------------------
# CLERKSHIP_OUTCOMES=off|on, default off. It decides only whether pages that carry
# outcome_tally.js (injected through calib_log.js) receive the CW_OUTCOMES stamp that
# arms it. Turning it on changes nothing unless CLERKSHIP_ANALYTICS also ships the
# emitter for that site, because cwOutcomeTally() needs cwAnalytics. It is separate from
# CLERKSHIP_ANALYTICS on purpose: the page-view counters may already be enabled for a
# site, and merging this code must not widen what that site sends until the owner
# decides, after the ethics determination, to turn this gate on.
OUTCOMES_MODES = ("off", "on")
OUTCOMES_FLAG_TAG = "<script>window.CW_OUTCOMES=1</script>"


def outcomes_mode():
    """Read CLERKSHIP_OUTCOMES from the environment; default 'off'."""
    raw = os.environ.get("CLERKSHIP_OUTCOMES", "off").strip().lower()
    if raw not in OUTCOMES_MODES:
        raise ValueError(
            "CLERKSHIP_OUTCOMES must be one of %s, got %r" % ("|".join(OUTCOMES_MODES), raw)
        )
    return raw


def outcomes_enabled(mode=None):
    """Whether this build stamps CW_OUTCOMES into outcome-tally pages."""
    mode = outcomes_mode() if mode is None else mode
    return mode == "on"


def apply_outcomes_flag(path, enabled=False):
    """Stamp OUTCOMES_FLAG_TAG into a page that carries cwOutcomeTally. Idempotent.

    Only pages whose injected snippets define cwOutcomeTally are touched; a page
    without it has nothing to arm. Defaults False, the flag's own default.
    """
    if not enabled:
        return False
    t = open(path, encoding="utf-8").read()
    if "function cwOutcomeTally(" not in t or OUTCOMES_FLAG_TAG in t or "</head>" not in t:
        return False
    t = t.replace("</head>", OUTCOMES_FLAG_TAG + "\n</head>", 1)
    open(path, "w", encoding="utf-8").write(t)
    return True


def outcomes_flag_leaks(out_dir):
    """Every shipped .html under out_dir that carries the CW_OUTCOMES stamp."""
    leaked = []
    for dirpath, _dirnames, filenames in os.walk(out_dir):
        for fname in filenames:
            if fname.endswith(".html"):
                fp = os.path.join(dirpath, fname)
                if OUTCOMES_FLAG_TAG in open(fp, encoding="utf-8").read():
                    leaked.append(os.path.relpath(fp, out_dir))
    return sorted(leaked)


def apply_full_page_pass(out_dir, cache_bust=None, inject_analytics=False, inject_outcomes=False):
    """Run chrome + dark-mode over every shipped HTML page in a build.

    Safe to re-run: every transform is idempotent. Callers that write additional
    HTML after the main pass (e.g. resident-only tools) should call this again
    rather than hand-rolling a subset — hand-rolled subsets are exactly how the
    rp-* tools ended up shipping without clinical-warm.css and the iframe shim.

    `inject_analytics` is this CALL's own decision (typically the caller's own
    site under analytics_enabled_for()), threaded straight to apply_dark_mode.
    Defaults False so a caller that has not been updated to pass it explicitly
    never ships the emitter.

    `inject_outcomes` arms outcome_tally.js (see outcomes_enabled()); same default.
    """
    pages = sorted(glob.glob(os.path.join(out_dir, "tools", "*.html")))
    index = os.path.join(out_dir, "index.html")
    if os.path.exists(index):
        pages.append(index)
    for p in pages:
        is_index = os.path.abspath(p) == os.path.abspath(index)
        # Every non-shell page in this loop is its own standalone HTML document
        # named after its shipped_pages.json slug (a tool's own output
        # filename) -- so the basename IS the build-time-known page identity
        # analytics_head() needs. The SPA shell has no single one (see there).
        page_slug = None if is_index else os.path.basename(p)
        inject_shared_snippets(p)
        apply_outcomes_flag(p, enabled=inject_outcomes)
        apply_page_chrome(p, is_index=is_index)
        apply_dark_mode(
            p,
            is_index=is_index,
            cache_bust=cache_bust,
            page_slug=page_slug,
            inject_analytics=inject_analytics,
        )
    return len(pages)


# ---------------------------------------------------------------------------
# Page contract — the postconditions that make the passes above verifiable.
# ---------------------------------------------------------------------------


def _snippet_signature(snippet_text):
    """A single stable line from a snippet body, safe to count occurrences of.

    Used to catch a snippet injected more than once — e.g. a consumer that
    pasted the marker twice, so `inject_shared_snippets()` (which replaces
    *all* marker occurrences) expands two live copies of the function. That's
    worse than an unexpanded marker: nothing about the page looks broken.
    """
    for line in snippet_text.splitlines():
        line = line.strip()
        if line.startswith("function ") and len(line) < 60:
            return line
    return None


def page_contract_failures(out_dir):
    """Return [(relative_path, [unmet requirement, ...]), ...] for shipped HTML.

    This is the check that converts a silently-skipped transform into a build
    failure. Before it existed, a tool authored with `<div id='root'>` instead of
    `<div id="root">`, or with a different CDN path, simply received nothing from
    the polish pass and shipped degraded.
    """
    failures = []
    index_abs = os.path.abspath(os.path.join(out_dir, "index.html"))
    pages = sorted(glob.glob(os.path.join(out_dir, "tools", "*.html")))
    if os.path.exists(index_abs):
        pages.append(index_abs)

    snippet_signatures = {}
    for marker, fname in SNIPPET_MARKERS.items():
        snip = open(
            os.path.join(os.path.dirname(os.path.abspath(__file__)), fname),
            encoding="utf-8",
        ).read()
        snippet_signatures[marker] = _snippet_signature(snip)

    for p in pages:
        t = open(p, encoding="utf-8").read()
        is_index = os.path.abspath(p) == index_abs
        missing = []

        if 'class="skip-link"' not in t:
            missing.append("skip-to-content link")
        # The SPA shell targets #content; tools target #root.
        if not is_index and 'id="root"' not in t:
            missing.append('#root anchor for the skip link')
        if "cw_theme" not in t:
            missing.append("pre-paint theme init (cw_theme)")
        if not _links_clinical_css(t):
            missing.append("shared design tokens (clinical-warm.css link)")
        if 'rel="icon"' not in t:
            missing.append("favicon link")
        if not is_index and "<!--ifn-->" not in t:
            missing.append("in-iframe link interceptor")
        if not is_index and "<!--hub-->" not in t:
            missing.append("direct-open Library link")
        # Icon sprite (icon_sprite.py): the shell index carries exactly one, expanded; no page
        # may ship the raw marker. fdIcon() output points at its symbols, so a missing sprite
        # would draw nothing rather than fail loudly.
        if "<!--fd-icon-sprite-->" in t:
            missing.append("unexpanded icon sprite marker <!--fd-icon-sprite-->")
        if is_index and t.count('id="fd-icon-sprite"') != 1:
            missing.append("exactly one icon sprite (id=\"fd-icon-sprite\"), found %d"
                           % t.count('id="fd-icon-sprite"'))
        for marker in SNIPPET_MARKERS:
            if marker in t:
                missing.append("unexpanded shared-snippet marker %s" % marker)
            else:
                sig = snippet_signatures.get(marker)
                if sig and t.count(sig) > 1:
                    missing.append(
                        "shared-snippet body for marker %s injected more than "
                        "once (%d copies) — a duplicated marker in the source "
                        "expands into duplicate function definitions"
                        % (marker, t.count(sig))
                    )

        if missing:
            failures.append((os.path.relpath(p, out_dir), missing))
    return failures


def assert_page_contract(out_dir, label=""):
    """Hard-fail the build if any shipped page missed a transform."""
    failures = page_contract_failures(out_dir)
    if failures:
        print(
            "BUILD ABORTED — %d shipped page(s) failed the page contract%s:"
            % (len(failures), " (" + label + ")" if label else "")
        )
        for rel, missing in failures:
            print("   -", rel)
            for m in missing:
                print("       missing:", m)
        raise SystemExit(1)
    n = len(glob.glob(os.path.join(out_dir, "tools", "*.html"))) + (
        1 if os.path.exists(os.path.join(out_dir, "index.html")) else 0
    )
    print("page contract%s: %d page(s) verified" % (" (" + label + ")" if label else "", n))


# ---------------------------------------------------------------------------
# Service worker emission — per-site precache manifest, embedded in sw_template.js.
#
# Emitted LAST in each build (build_deploy.py / resident_section.py), after tool
# governance, so the manifest reflects the completed, published-artifact file
# tree exactly — an sw.js built from an intermediate tree would precache stale
# or now-deleted paths.
#
# Media (audio/audio_oe/media/anki dirs, and .mp4/.vtt/.m4a/.mp3/.wav anywhere)
# is deliberately excluded from BOTH the manifest and the VERSION hash: media
# changes are Range-request/streamed by the browser, never precached (see
# `isMedia()` in sw_template.js), and must not move VERSION or every media
# re-encode would force-bust every learner's cache for no reason.
#
# tool-governance.json is excluded for the same reason as sw.js/robots.txt/
# 404.html, but the failure mode is subtler: it embeds `current_revision()` =
# `git rev-parse HEAD` (validate_tool_governance.py), so its bytes change on
# EVERY commit — including docs-only ones with zero content/tool changes.
# Left in the manifest it would churn VERSION (and force-bust the whole
# precache for every learner) on every single deploy. It is already served
# `Cache-Control: public, max-age=0, must-revalidate` via `_headers`, so
# precaching it buys no offline value anyway — the browser always revalidates
# it before use.
# ---------------------------------------------------------------------------

SW_EXCLUDE_PREFIXES = ("audio/", "audio_oe/", "media/", "anki/")
SW_EXCLUDE_EXTS = (".mp4", ".vtt", ".m4a", ".mp3", ".wav")
# The last two names are files no learner opens, kept out of the offline cache by the owner's
# decision of 2026-11-29 (D-2026-11-29-01). They were 829,748 bytes of the resident precache.
# - tools/rotation-curator.html: the faculty edition builder (audience="faculty", hidden in
#   nav, in libraryExclude and searchExclude). Its "offline by contract" (NO_NETWORK_PAGES)
#   means the page itself makes no network requests. It says nothing about precaching.
# - og-card.png: the social-preview image. Only the shell's og:image tag names it.
# patient-of-the-day.ics (January 2027) is the same kind of file: a calendar app fetches it, never a page.
SW_EXCLUDE_NAMES = {
    "sw.js", "robots.txt", "404.html", "tool-governance.json",
    "tools/rotation-curator.html", "og-card.png", "patient-of-the-day.ics",
}
# Netlify control files at the publish root are CONSUMED by Netlify at deploy time and
# never served: a GET for /_headers or /_redirects returns 404. One unservable PRECACHE
# entry makes `cache.addAll()` reject, so the install event fails and the worker never
# installs on either site (offline mode silently dead; 2026-10-16 review, P0). Dot-paths
# are excluded for the same reason (Netlify does not reliably serve hidden files).
# check-static-site.mjs (section 7c) HARD-fails if any of these reappear in sw.js.
SW_NETLIFY_RESERVED_ROOT_NAMES = {"_headers", "_redirects", "netlify.toml"}
# The budget is a tripwire against media creeping into a precached directory, not a size the
# sites aim for. Raised 10 -> 11 MiB on 2026-11-22 (owner's decision, D-2026-11-22-02): a
# content PR (#1281) put the resident precache at 10,491,905 bytes, 6,145 over, and every
# precached byte was pages, JSON, CSS or scripts. check-static-site.mjs (section 7c) enforces
# the same number; test_common.py pins the two together.
# Raised 11 -> 12 MiB on 2026-12-19 (owner's decision, D-2026-12-19-01): with #1315 merged with
# main, the resident precache came to 11,614,958 bytes, 80,622 over. Main had about 11 KB of
# headroom, and the new file was a 91,646-byte case illustration (.webp). Case illustrations stay
# precached so the exercises that use them keep their pictures offline.
SW_PRECACHE_BUDGET_BYTES = 12 * 1024 * 1024
SW_TEMPLATE_NAME = "sw_template.js"
_SW_VERSION_ANCHOR = "VERSION='__VERSION__';"
_SW_KILL_ANCHOR = "KILL=__KILL__;"
_SW_PRECACHE_PLACEHOLDER = "/*__PRECACHE_START__*/[]/*__PRECACHE_END__*/"


def _sw_assert_anchor_once(template, anchor, template_path):
    """Fail loudly if a template edit duplicates (or drops) a substitution anchor.

    A silent `.replace()` on a repeated anchor only patches the first
    occurrence, shipping an sw.js with a literal unsubstituted `__VERSION__`/
    `__KILL__`/precache-marker token baked in — worse than a build failure,
    since nothing about it looks broken until a learner's browser chokes on it.
    """
    count = template.count(anchor)
    if count != 1:
        raise AssertionError(
            "sw_template.js anchor %r must appear exactly once in %s (found %d)"
            % (anchor, template_path, count)
        )


def _sw_precache_url(rel_posix):
    """out_dir-relative posix path -> the URL sw.js should key its cache entry by."""
    return "/" if rel_posix == "index.html" else "/" + rel_posix


def _sw_is_excluded(rel_posix):
    # Source excerpts are an optional online enhancement; ordinary search stays
    # precached. Only the generated root filename is excluded, never arbitrary JSON.
    if re.fullmatch(r"search-passages-[0-9a-f]{64}\.json", rel_posix):
        return True
    if rel_posix in SW_EXCLUDE_NAMES:
        return True
    if rel_posix in SW_NETLIFY_RESERVED_ROOT_NAMES:
        return True
    if any(segment.startswith(".") for segment in rel_posix.split("/")):
        return True
    if any(rel_posix.startswith(prefix) for prefix in SW_EXCLUDE_PREFIXES):
        return True
    if rel_posix.lower().endswith(SW_EXCLUDE_EXTS):
        return True
    return False


def inject_concept_digest(out_dir, expected):
    """Bind both consumers to exact feed bytes; replace an inherited MS3 digest."""
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise ValueError("concept digest must be a lowercase SHA-256")
    tag = '<meta name="cw-concept-digest" content="%s">' % expected
    pattern = r'<meta\b[^>]*\bname=[\'"]cw-concept-digest[\'"][^>]*>'
    for relative in ("tools/review.html", "index.html"):
        path = os.path.join(out_dir, relative)
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
        text = re.sub(pattern, "", text, flags=re.IGNORECASE)
        text, count = re.subn(r"</head\s*>", lambda match: tag + "\n" + match[0],
                              text, flags=re.IGNORECASE)
        if count != 1 or len(re.findall(pattern, text, re.IGNORECASE)) != 1:
            raise ValueError("concept digest injection failed: " + relative)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)


def inject_review_qb_inventory(out_dir, items):
    """Embed the complete released QB ID set for local-only Daily Review restores."""
    if not isinstance(items, list):
        raise ValueError("review question-bank inventory is not an array")
    inventory = []
    seen = set()
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
            raise ValueError("review question-bank inventory has an invalid ID")
        if item["id"] in seen:
            raise ValueError("review question-bank inventory has a duplicate ID: " + item["id"])
        retired = item.get("retired", False)
        if not isinstance(retired, bool):
            raise ValueError("review question-bank inventory has an invalid retired flag")
        seen.add(item["id"])
        inventory.append({"id": item["id"], "retired": retired})
    payload = json.dumps(inventory, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    tag = '<script id="cw-review-qb-inventory" type="application/json">' + payload + '</script>'
    path = os.path.join(out_dir, "tools", "review.html")
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    pattern = r'<script\b[^>]*\bid=[\'\"]cw-review-qb-inventory[\'\"][^>]*>.*?</script\s*>'
    text = re.sub(pattern, "", text, flags=re.IGNORECASE | re.DOTALL)
    text, count = re.subn(r"</head\s*>", lambda match: tag + "\n" + match[0], text,
                          flags=re.IGNORECASE)
    if count != 1 or len(re.findall(pattern, text, flags=re.IGNORECASE | re.DOTALL)) != 1:
        raise ValueError("review question-bank inventory injection failed")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def inject_review_source_digests(out_dir):
    """Bind review restores to the exact published bytes of each card source."""
    source_files = {
        "articles": "tools/quizzes.json",
        "topics": "topic_meta.json",
        "family": "family_systems_scenarios.json",
        "communication": "communication_cases.json",
        "reasoning": "reasoning_cases.json",
        "pharmacy": "pharmacy_public.json",
        "replay": "reading_questions.json",
    }
    digests = {}
    for key, relative in source_files.items():
        path = os.path.join(out_dir, *relative.split("/"))
        with open(path, "rb") as handle:
            digests[key] = hashlib.sha256(handle.read()).hexdigest()
    payload = json.dumps(digests, sort_keys=True, separators=(",", ":"))
    tag = '<script id="cw-review-source-digests" type="application/json">' + payload + '</script>'
    path = os.path.join(out_dir, "tools", "review.html")
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    pattern = r'<script\b[^>]*\bid=[\'\"]cw-review-source-digests[\'\"][^>]*>.*?</script\s*>'
    text = re.sub(pattern, "", text, flags=re.IGNORECASE | re.DOTALL)
    text, count = re.subn(r"</head\s*>", lambda match: tag + "\n" + match[0], text,
                          flags=re.IGNORECASE)
    if count != 1 or len(re.findall(r'\bid=[\'\"]cw-review-source-digests[\'\"]', text,
                                     flags=re.IGNORECASE)) != 1:
        raise ValueError("review source digest injection failed")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
    return digests


def slim_shell(out):
    """Leave the source comments out of the shell's published copy (slim_shell.mjs).

    Call it once the shell is finished and before emit_service_worker, whose VERSION hashes the
    published bytes. The resident build starts from the slimmed MS3 shell, so none of its text
    anchors may be a comment; one that is stops that build with its usual missing-needle error.
    """
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "slim_shell.mjs")
    done = subprocess.run(["node", script, str(out)], check=True, stdout=subprocess.PIPE, text=True)
    print(done.stdout.strip())


def emit_service_worker(out_dir, kill=None):
    """Walk `out_dir` and write a per-site `sw.js` with an embedded precache list.

    - Precached set = every shipped file EXCEPT media (by prefix + extension,
      never precached — Range semantics belong to the network), sw.js /
      robots.txt / 404.html, tool-governance.json (embeds the git
      revision, so it churns every commit — see module docstring), Netlify
      control files (_headers / _redirects / netlify.toml — consumed, never
      served, so one 404 would abort install) and dot-paths.
    - `index.html` maps to `"/"` — sw.js must never precache-key `/index.html`,
      or a navigation request for `/` won't hit the cached entry offline.
    - VERSION = sha256(one `path:sha256(bytes)` line per precached file, sorted,
      newline-joined)[:12] — deterministic and media-independent, so unrelated
      media re-encodes never bump the cache version (see module docstring).
    - Budget: sum of precached byte sizes must stay <= 12 MiB, else the build
      aborts via `sys.exit` with the offending size — a runaway precache list
      would make first-load worse for the offline win it's meant to buy.
    - `kill` (or env `SW_KILL=="1"`) emits `var KILL=true;`, which makes the
      installed worker skip precache/fetch interception and unregister itself
      (see sw_template.js) — the rollback switch if the offline shell misbehaves
      in production.
    """
    entries = []
    for root, _dirs, files in os.walk(out_dir):
        for fname in files:
            abs_path = os.path.join(root, fname)
            rel_posix = os.path.relpath(abs_path, out_dir).replace(os.sep, "/")
            if _sw_is_excluded(rel_posix):
                continue
            entries.append((_sw_precache_url(rel_posix), abs_path))
    entries.sort(key=lambda e: e[0])

    total_bytes = 0
    hash_lines = []
    for url, abs_path in entries:
        data = open(abs_path, "rb").read()
        total_bytes += len(data)
        hash_lines.append("%s:%s" % (url, hashlib.sha256(data).hexdigest()))

    if total_bytes > SW_PRECACHE_BUDGET_BYTES:
        sys.exit(
            "sw precache budget exceeded: %d bytes precached > %d byte budget "
            "(trim the precache list or exclude the new asset as media)"
            % (total_bytes, SW_PRECACHE_BUDGET_BYTES)
        )

    version = hashlib.sha256("\n".join(hash_lines).encode("utf-8")).hexdigest()[:12]
    kill_flag = "true" if (kill or os.environ.get("SW_KILL") == "1") else "false"

    template_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), SW_TEMPLATE_NAME)
    template = open(template_path, encoding="utf-8").read()

    precache_json = json.dumps([url for url, _ in entries], ensure_ascii=False)
    # Targeted, not blind global replace: sw_template.js's own header comment
    # mentions "__VERSION__" and "__KILL__" as plain text to document the
    # template mechanism, and a bare .replace("__VERSION__", ...) would mangle
    # that comment into nonsense in the shipped artifact. Each anchor is also
    # asserted unique before substitution — see _sw_assert_anchor_once.
    for anchor in (_SW_VERSION_ANCHOR, _SW_KILL_ANCHOR, _SW_PRECACHE_PLACEHOLDER):
        _sw_assert_anchor_once(template, anchor, template_path)

    out = template.replace(_SW_VERSION_ANCHOR, "VERSION='%s';" % version)
    out = out.replace(_SW_KILL_ANCHOR, "KILL=%s;" % kill_flag)
    out = out.replace(
        _SW_PRECACHE_PLACEHOLDER,
        "/*__PRECACHE_START__*/" + precache_json + "/*__PRECACHE_END__*/",
    )

    with open(os.path.join(out_dir, "sw.js"), "w", encoding="utf-8") as fh:
        fh.write(out)
    print("service worker: emitted sw.js — VERSION %s, %d precached file(s), %d bytes" % (
        version, len(entries), total_bytes
    ))
    return version


# ---------------------------------------------------------------------------
# Deploy-preview CSP widening (issue #430)
#
# NOTE the module docstring: the `_headers` PAYLOAD stays in build_deploy.py as
# one statically-inspectable string literal, because
# tests/faculty-console-handler.test.mjs regex-extracts it from that source to
# pin the learner CSP. What lives here is the audience-neutral TRANSFORM both
# builds apply to the already-written file, never the payload itself.
# ---------------------------------------------------------------------------

PREVIEW_CONTEXT = "deploy-preview"

# The production directive, and the one deploy previews get instead.
FRAME_SRC_PRODUCTION = "frame-src 'self';"
FRAME_SRC_PREVIEW = "frame-src 'self' https://app.netlify.com;"

_CSP_LINE_RE = re.compile(r"^[ \t]*Content-Security-Policy:.*$", re.MULTILINE)


def preview_headers(text, context):
    """Widen `frame-src` for the Netlify Drawer, on deploy previews only (#430).

    Why: on a `deploy-preview` build Netlify injects
    `<script async src="/.netlify/scripts/cdp">` into every served HTML page.
    The script is same-origin, so it satisfies `script-src 'self'`, but the
    drawer it opens frames `https://app.netlify.com/`, which the site's
    `frame-src 'self'` blocks -- every preview page logged "Framing
    https://app.netlify.com/ violates the site's frame-src 'self' Content
    Security Policy directive", console noise that hides real preview-only
    failures. Production pages get no such injection and need no such
    allowance, so the fix is scoped to the one build context that has the
    problem.

    Netlify sets `CONTEXT` to `production`, `deploy-preview` or `branch-deploy`.
    For anything but `deploy-preview` -- including an empty/absent value, which
    is what a local build sees -- the text is returned UNCHANGED, byte for
    byte: the production CSP is never weakened by this function.

    The rewrite touches exactly one directive on exactly one line: the first
    `Content-Security-Policy:` line's single `frame-src 'self';`. Every other
    directive, every other header, and the Cache-Control blocks are untouched.
    Idempotent -- a line already carrying the widened directive is left alone,
    so running the transform twice (the resident build re-applies it to a file
    inherited from the MS3 build) yields the same output.

    Raises ValueError on a preview build whose CSP line carries neither form.
    A silent no-op there would quietly restore #430 the next time the
    `_headers` literal's frame-src is edited; failing loudly in the one context
    that is affected makes the drift impossible to miss and cannot reach
    production.
    """
    if context != PREVIEW_CONTEXT:
        return text

    match = _CSP_LINE_RE.search(text)
    if not match:
        raise ValueError(
            "preview_headers: no Content-Security-Policy line in the _headers "
            "payload -- the deploy-preview frame-src widening (#430) cannot apply"
        )

    line = match.group(0)
    if FRAME_SRC_PREVIEW in line:
        return text                      # already widened; idempotent
    if FRAME_SRC_PRODUCTION not in line:
        raise ValueError(
            "preview_headers: the Content-Security-Policy line carries neither "
            "%r nor %r -- the _headers frame-src directive changed shape and the "
            "deploy-preview widening (#430) needs updating with it"
            % (FRAME_SRC_PRODUCTION, FRAME_SRC_PREVIEW)
        )

    widened = line.replace(FRAME_SRC_PRODUCTION, FRAME_SRC_PREVIEW, 1)
    return text[: match.start()] + widened + text[match.end() :]


def apply_preview_headers(out_dir, context=None, label=""):
    """Run `preview_headers()` over an already-written `<out_dir>/_headers`.

    Read-transform-compare-write: the file is rewritten only when the transform
    actually changed it, so a production build leaves it byte-identical and a
    resident build that inherited an already-widened file from the MS3 build
    writes nothing. Returns True when the file was rewritten.
    """
    if context is None:
        context = os.environ.get("CONTEXT", "")
    path = os.path.join(out_dir, "_headers")
    with open(path, encoding="utf-8") as fh:
        original = fh.read()
    updated = preview_headers(original, context)
    if updated == original:
        return False
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(updated)
    print(
        "deploy-preview: frame-src widened for the Netlify Drawer "
        "(https://app.netlify.com)%s" % ((" - " + label) if label else "")
    )
    return True


DRAFT_TREES_NEEDLE = "var FD_DRAFT_TREES=false;"


def apply_draft_trees_flag(text, context=None):
    """Show unattested safety trees, under a DRAFT banner, ONLY on a Netlify deploy preview.

    2026-10-10 safety-drawer spec §4.7: an unattested decision tree must never reach a learner,
    and a preview is where faculty review one before attesting it. Production and branch deploys
    keep the literal `false`, byte-identical. A missing or duplicated needle raises, so a renamed
    shell variable fails the build instead of silently dropping the preview.
    """
    if context is None:
        context = os.environ.get("CONTEXT", "")
    if text.count(DRAFT_TREES_NEEDLE) != 1:
        raise ValueError("FD_DRAFT_TREES needle missing or duplicated in spa_index.html")
    if context != PREVIEW_CONTEXT:
        return text
    return text.replace(DRAFT_TREES_NEEDLE, "var FD_DRAFT_TREES=true;")
