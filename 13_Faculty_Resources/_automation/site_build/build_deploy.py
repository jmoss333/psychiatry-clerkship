import os, shutil, json, sys
from datetime import date
from pathlib import Path
# Shared, audience-neutral assembly logic (tokenizer, synonyms, tool keywords,
# search index, HTML polish/dark passes, page contract). Extracted 2026-07-26 —
# see common.py's module docstring. resident_section.py imports the same module,
# so these no longer exist as two drifting copies.
import common
import concept_cards
import review_companions
import qbank_public
import hashlib
import frontdoor_catalog
import shipped_pages
import welcome_compass
from site_extras import MS3_EXTRA_TOOLS
# Session-portable paths (fixed 2026-07-01): derive from this script's own location instead of a
# hard-coded sandbox mount, so the build runs under any Cowork session or the real filesystem.
HERE=os.path.dirname(os.path.abspath(__file__))
LIB=os.path.abspath(os.path.join(HERE,"..","..",".."))   # .../Psychiatry-Clerkship-Library
ROOT=os.path.dirname(LIB)                                 # parent dir that holds the deploy repos
OUT=os.environ.get("OUT_DIR", os.path.join(ROOT,"clerkship-hub-deploy"))
SPA=os.path.join(HERE,"spa_index.html")                   # SPA shell (co-located with this script)
MARKED=os.path.join(HERE,"marked.min.js")                 # vendored marked (co-located)
MANIFEST=os.path.join(HERE,"site_manifest.json")          # content/tool build manifest
CLINICAL_CSS=os.path.join(HERE,"clinical-warm.css")       # shared dark-mode tokens
THEME_SCAN=os.path.join(HERE,"theme_scan.js")             # the measurement (shared with the gate)
THEME_AUDIT=os.path.join(HERE,"theme_audit.js")           # the panel that renders it (on demand)
ANALYTICS_JS=os.path.join(HERE,"analytics.js")            # usage analytics emitter
FRONTDOOR_CSS=os.path.join(HERE,"frontdoor","frontdoor.css")
CURRICULUM=os.path.join(LIB,"curriculum.json")
ORIENTATION_PACKET=os.path.join(
    LIB,
    "14_Tracks",
    "MS3",
    "Student_Ready_Pack",
    "01_orientation",
    "MS3_orientation_packet.md",
)

def _relpath(p):
    for base in (LIB,HERE):
        try:
            r=os.path.relpath(p,base)
            if not r.startswith(".."): return r
        except ValueError:
            pass
    return p

def _abort_missing(missing):
    if not missing: return
    print("BUILD ABORTED — %d required source asset(s) missing:" % len(missing))
    for p in missing: print("   -", _relpath(p))
    raise SystemExit(1)

def _copy_required(src,dst,missing):
    if os.path.exists(src):
        shutil.copy2(src,dst)
    else:
        missing.append(src)

_bootstrap_missing=[
    p
    for p in [
        MANIFEST,
        SPA,
        MARKED,
        CLINICAL_CSS,
        FRONTDOOR_CSS,
    ]
    if not os.path.exists(p)
]
_abort_missing(_bootstrap_missing)

try:
    _curriculum,_orientation_packet=welcome_compass.load_ms3_preflight_sources(
        CURRICULUM,ORIENTATION_PACKET
    )
    _shipped_document=shipped_pages.load_shipped_pages(LIB)
    _compass_cards=welcome_compass.prepare_cards(
        _curriculum["learningPaths"]["ms3"]["weeks"],
        _shipped_document,
    )
    _safety_text=welcome_compass.extract_safety_rule(_orientation_packet)
    _compass_fragment=welcome_compass.render_compass(_compass_cards,_safety_text)
except welcome_compass.CompassPreflightError as error:
    print(error)
    raise SystemExit(1)
except (
    OSError,
    UnicodeError,
    json.JSONDecodeError,
    KeyError,
    TypeError,
    shipped_pages.ShippedPagesError,
    welcome_compass.CompassContractError,
) as error:
    print("BUILD ABORTED — MS3 Compass:",error)
    raise SystemExit(1)

if os.path.exists(OUT): shutil.rmtree(OUT)
os.makedirs(OUT+"/content"); os.makedirs(OUT+"/tools")

# Source→slug map: data-driven since 2026-07-05 (was ~73 literal tuples inline).
# site_manifest.json (co-located) is the single source of truth for what ships;
# the QA gate's orphaned-source check audits the NN_Category/ tree against it.
# New content pages: register in site_manifest.json AND in nav[] below to ship.
_manifest=json.load(open(MANIFEST,encoding="utf-8"))
tools=[tuple(x) for x in _manifest["tools"]]
tool_assets=[tuple(x) for x in _manifest.get("toolAssets",[])]
# Hidden from the sidebar list + search per Dr. Moss's request (2026-07-06) — superseded by the
# question bank practice tool. Files still ship (still in `tools` above) and stay fully reachable
# by direct link / the home "Start review" card / per-page tool docks (all look items up by
# filename, not by sidebar visibility) — see the `hidden` flag on the nav item below.
HIDDEN_TOOLS={"shelf-mode.html"}

# ---- pre-flight: verify every REQUIRED source asset exists BEFORE we build ----
# (added 2026-07-03) A renamed/missing required source used to throw FileNotFoundError
# mid-build and fail the Netlify deploy for BOTH sites with a bare traceback. Fail fast
# here with the COMPLETE list of missing assets so the fix is obvious.
_required=[os.path.join(LIB,src) for src,_,_ in tools]+[
    os.path.join(LIB,src) for src,_ in tool_assets
]+[
    LIB+"/07_Evidence_and_Reading/Landmark_Trials/quizzes.json",
    LIB+"/question_bank.json",
]+[os.path.join(LIB,"_prototypes","agitation-trainer","vendor",f) for f in ["react.min.js","react-dom.min.js"]]
_abort_missing([p for p in _required if not os.path.exists(p)])

_missing_req=[]
for src,dst,_ in tools:
    _copy_required(os.path.join(LIB,src), OUT+"/tools/"+dst, _missing_req)
for src,dst in tool_assets:
    _copy_required(os.path.join(LIB,src), OUT+"/tools/"+dst, _missing_req)
_abort_missing(_missing_req)

# ---- MS3-only tools ----
# The list lives in site_extras.py, not here: an MS3-only tool is shipped and attestable
# but NOT in site_manifest.json, so shipped_pages.py has to be able to enumerate it without
# executing this script. The preparation guide uses this audience-specific route.
_missing_ms3_extra=[]
for src,dst,_title in MS3_EXTRA_TOOLS:
    _copy_required(os.path.join(LIB,src),os.path.join(OUT,"tools",dst),_missing_ms3_extra)
_abort_missing(_missing_ms3_extra)

# ---- video library (week stingers and tool spotlights; the day-in-the-life orientation clip
# was retired from both sites on 2026-09-25 with the welcome and orientation videos) ----
# Design source: Clerkship_video_handoff package (2026-07-02/03). Each .mp4 is exported by hand
# from the design tool (Cowork can't click "Export"). This list copies active source files that exist;
# page embedding and missing-media treatment are handled separately by the generated-site media guard.
# See _prototypes/video-library/README.md for the exact export filenames + placement map.
VIDEO_MEDIA=[
 "week-intro-1.mp4","week-intro-2.mp4","week-intro-3.mp4","week-intro-4.mp4","week-intro-5.mp4","week-intro-6.mp4",
 "tool-spotlight-interview-circle.mp4","tool-spotlight-capacity.mp4","tool-spotlight-violence.mp4",
 "tool-spotlight-withdrawal.mp4","tool-spotlight-bfcrs.mp4","tool-spotlight-decision-aids.mp4",
 "tool-spotlight-reel.mp4","week-stingers-reel.mp4",
]
_vidsrc=LIB+"/_prototypes/video-library"
_vidfound=0
if os.path.isdir(_vidsrc):
    os.makedirs(OUT+"/media",exist_ok=True)
    for _vf in VIDEO_MEDIA:
        _p=os.path.join(_vidsrc,_vf)
        if os.path.exists(_p): shutil.copy2(_p, OUT+"/media/"+_vf); _vidfound+=1
print("video library:",_vidfound,"of",len(VIDEO_MEDIA),"assets found in _prototypes/video-library/")

_missing_req=[]
_copy_required(LIB+"/07_Evidence_and_Reading/Landmark_Trials/quizzes.json", OUT+"/tools/quizzes.json", _missing_req)
_abort_missing(_missing_req)
_aud=LIB+"/07_Evidence_and_Reading/Landmark_Trials/audio"
if os.path.isdir(_aud): common.copytree_with_virtiofs_retry(_aud, OUT+"/audio")

# Patient replies in the Documentation reading share the same URLs in both editions.
_quote_audio = os.path.join("audio", "quote-med-pass")
os.makedirs(os.path.join(OUT, _quote_audio), exist_ok=True)
for _reply in ("opening.mp3", "experience.mp3", "decision.mp3"):
    _copy_required(os.path.join(LIB, "02_Clinical_Skills", "Documentation", _quote_audio, _reply),
                   os.path.join(OUT, _quote_audio, _reply), _missing_req)
_abort_missing(_missing_req)

# ---- OE NotebookLM brief audio: copy + deck-align into quizzes.json (exact-title join) ----
import csv as _csv, re as _re2
# OE NotebookLM brief audio is a hard deploy input (live /audio_oe/ media).
# Fail closed below: a moved or missing source dir must abort the build, not
# silently ship a site with no OE audio (the pre-2026-08 Handoffs/ path was
# nearly deleted as stale precisely because this block used to skip silently).
_oedir=LIB+"/12_Media/audio_oe"
if os.path.isdir(_oedir) and os.path.exists(_oedir+"/MANIFEST.csv"):
    os.makedirs(OUT+"/audio_oe", exist_ok=True)
    _oemap={}
    for _r in _csv.DictReader(open(_oedir+"/MANIFEST.csv",encoding="utf-8")):
        _fn=_r["filename"]; _src=os.path.join(_oedir,_fn)
        if os.path.exists(_src):
            shutil.copy2(_src, OUT+"/audio_oe/"+_fn)
            _key=_re2.sub(r'[^a-z0-9]+',' ',_r["source_title"].lower()).strip()
            # audio_card_title is faculty-side NotebookLM promo copy (MANIFEST.csv) — NOT
            # attested clinical content. C1 fix: do not surface it to learners (see
            # media_manifest.json for the corrected accessibility note).
            _oemap[_key]={"audio":_fn,"audioDur":_r["duration"],"oe":_r["number"]}
    _qp=OUT+"/tools/quizzes.json"; _q=json.load(open(_qp,encoding="utf-8")); _na=0
    for _d in _q.get("decks",[]):
        _k=_re2.sub(r'[^a-z0-9]+',' ',(_d.get("title","")).lower()).strip()
        if _k in _oemap:
            _d["audio"]=_oemap[_k]["audio"]; _d["audioDur"]=_oemap[_k]["audioDur"]; _d["oe"]=_oemap[_k]["oe"]
            _na+=1
    json.dump(_q, open(_qp,"w",encoding="utf-8"))
    print("OE audio: copied",len(_oemap),"files | deck-aligned",_na,"quiz decks")
else:
    _abort_missing([_oedir+"/MANIFEST.csv"])
# Recordings marked "served": false in media_manifest.json come back out, player and file.
from media_guard import strip_held_audio
_held_audio=strip_held_audio(OUT, LIB+"/media_manifest.json")
# NOTE: reviewed.json (the raw internal review ledger) is deliberately NOT copied
# here. Surface governance (risk-aware-publishing-warnings) publishes only the
# sanitized projection — governance.json, built further down from this same
# ledger via surface_governance.build_site_document()/write_site_document() — and
# check-static-site.mjs hard-fails any build that still ships the raw file.
_tm=LIB+"/topic_meta.json"
shutil.copy2(_tm, OUT+"/topic_meta.json") if os.path.exists(_tm) else open(OUT+"/topic_meta.json","w").write("{}")
_evidence_tools=os.path.join(LIB,"tools","evidence_registry")
if _evidence_tools not in sys.path:
    sys.path.insert(0,_evidence_tools)
from registry import build_public_projection, load_evidence_registry
_canonical_evidence=load_evidence_registry(Path(LIB)/"evidence_registry.json")
with open(os.path.join(OUT,"evidence_registry.json"),"w",encoding="utf-8") as _fh:
    json.dump(build_public_projection(_canonical_evidence),_fh,separators=(",", ":"),sort_keys=True)
    _fh.write("\n")
# "In the paper's own words": the verbatim spans from evidence_annotations.json, projected into
# the read-only index frontdoor/fd_ref_evidence.js loads under a reading's reference list. Spans
# only -- never the library's claimText (see evidence_excerpts.py). The resident build copies it.
import evidence_excerpts as _evidence_excerpts
_evidence_excerpts.write(OUT, Path(LIB)/"evidence_annotations.json")

# How We Know's figures are the ledger's, on every build (how_we_know_counts.py): faculty sign the
# page's words, and its counts keep up without them.
import how_we_know_counts as _hwk_counts
_hwk=Path(OUT)/"tools"/"how-we-know.html"
try:
    _hwk.write_text(_hwk_counts.fill(_hwk.read_text(encoding="utf-8"),
        json.loads((Path(LIB)/"evidence_annotations.json").read_text(encoding="utf-8"))),encoding="utf-8")
except _hwk_counts.CountsError as error:
    raise SystemExit("ERROR: %s"%error)
for _jn, _fallback in [
    ("tool_registry.json", '{"tools":[]}'),
    ("communication_cases.json", '{"cases":[]}'),
    ("reasoning_cases.json", '{"cases":[]}'),
    ("family_systems_scenarios.json", '{"scenarios":[]}'),
    ("longitudinal_case.json", '{"weeks":[]}')
]:
    _jp=os.path.join(LIB,_jn)
    if os.path.exists(_jp): shutil.copy2(_jp, OUT+"/"+_jn)
    else: open(OUT+"/"+_jn,"w",encoding="utf-8").write(_fallback)
# pharmacy.json is an internal registry (like reviewed.json) and never ships. The learner
# projection is derived here, every build: only drugs whose faculty review hash matches their
# text today, plus the RX# cards for them. The bytes written are re-read and re-verified
# against the source, so a build can never publish a drug whose review is not valid.
_pharmacy_dir=os.path.join(LIB,"13_Faculty_Resources","_automation","pharmacy")
if _pharmacy_dir not in sys.path:
    sys.path.insert(0,_pharmacy_dir)
import build_pharmacy_public as _pp
_pharmacy_src=json.load(open(os.path.join(LIB,"pharmacy.json"),encoding="utf-8"))
with open(os.path.join(OUT,"pharmacy_public.json"),"wb") as _fh:
    _fh.write(_pp.feed_bytes(LIB))
_pp_problems=_pp.verify(json.load(open(os.path.join(OUT,"pharmacy_public.json"),encoding="utf-8")),_pharmacy_src)
if _pp_problems:
    raise SystemExit("pharmacy_public.json failed verification: "+"; ".join(_pp_problems))
# A drill patient a learner misses comes back in Daily Review. The patients are the medication page's
# own, run against the feed just verified; the drug text in it is not touched.
import daily_patients as _daily_patients
try:
    _pp_bytes=_daily_patients.with_patients(_pp.feed_bytes(LIB))
except ValueError as _dp_err:
    raise SystemExit("BUILD ABORTED — %s"%_dp_err)
with open(os.path.join(OUT,"pharmacy_public.json"),"wb") as _fh:
    _fh.write(_pp_bytes)
# The same patients as a calendar people subscribe to (patient_calendar.py).
import patient_calendar as _patient_calendar
try:
    print("patient calendar (ms3): %d patient(s)"%_patient_calendar.install(OUT,"ms3"))
except ValueError as _pc_err:
    raise SystemExit("BUILD ABORTED — %s"%_pc_err)
# Publish only the explicit faculty-attested, active projection. Canonical drafts
# stay in the repository and faculty console, never in a learner download.
_qb_public=qbank_public.project_question_bank(
    json.load(open(LIB+"/question_bank.json",encoding="utf-8")))
with open(OUT+"/question_bank.json","w",encoding="utf-8") as _fh:
    # The released bank is precached on phones. Whitespace counts towards the offline budget.
    json.dump(_qb_public,_fh,ensure_ascii=False,separators=(",",":"))
    _fh.write("\n")
# Placement is another publication of question text, so it takes the same released
# bytes as practice and Anki. Missing categories are reported by static QA.
_pretest=qbank_public.pretest_pool(_qb_public)
with open(OUT+"/pretest_pool.json","w",encoding="utf-8") as _fh:
    json.dump(_pretest,_fh,ensure_ascii=False)
print("pretest pool:",len(_pretest["items"]),"of",len(qbank_public.PRETEST_CATEGORIES),"categories")
# Pre/post knowledge check (DRAFT, L8 outcomes design) -- CLERKSHIP_PREPOST, default off.
# Off: no forms file and the shell marker expands to nothing (see the needle block below).
_PREPOST=common.prepost_enabled()
if _PREPOST:
    _prepost=qbank_public.prepost_forms(_qb_public)
    with open(OUT+"/prepost_forms.json","w",encoding="utf-8") as _fh:
        json.dump(_prepost,_fh,ensure_ascii=False)
    print("pre/post forms: shipped, %d + %d items"%(len(_prepost["forms"]["A"]),len(_prepost["forms"]["B"])))
else:
    print("pre/post forms: off (CLERKSHIP_PREPOST=%s)"%common.prepost_mode())

# ---- local tool runtime vendor: no bedside CDN dependency ----
# Several React-based tools historically loaded React from cdnjs and went blank when ward
# Wi-Fi blocked public CDNs. Reuse the already-tracked UMD bundles from the resident
# prototype and rewrite shipped tool pages to relative files under /tools/vendor/.
VENDOR_SRC=os.path.join(LIB,"_prototypes","agitation-trainer","vendor")
VENDOR_DST=os.path.join(OUT,"tools","vendor")
_vendor_files=["react.min.js","react-dom.min.js"]
os.makedirs(VENDOR_DST,exist_ok=True)
_missing_req=[]
for _vf in _vendor_files:
    _copy_required(os.path.join(VENDOR_SRC,_vf), os.path.join(VENDOR_DST,_vf), _missing_req)
_abort_missing(_missing_req)

def _rewrite_tool_vendor_deps(_path):
    _t=open(_path,encoding="utf-8").read()
    _o=_t
    _t=_t.replace("https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js","vendor/react.min.js")
    _t=_t.replace("https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js","vendor/react-dom.min.js")
    if _t!=_o:
        open(_path,"w",encoding="utf-8").write(_t)

for _tool_html in [os.path.join(OUT,"tools",_f) for _f in os.listdir(os.path.join(OUT,"tools")) if _f.endswith(".html")]:
    _rewrite_tool_vendor_deps(_tool_html)

# ---- CRISIS-CONTACT BLOCK -------------------------------------------------------------
# 988 and the other crisis contacts live in ONE place: crisis_resources.json (derived from
# the ReConnect Psychiatry System crisis dataset, independently re-verified against official
# sources). crisis_block.py renders it; pages opt in with a marker comment. No crisis number
# is ever hand-maintained in a content page or tool.
# Required targets are asserted below — a safety surface can never silently lose the block.
sys.path.insert(0,HERE)
import crisis_block as _crisis
_crisis_data=_crisis.load(LIB)

# ---- WEEK-PAGE PAIRING BLOCK -------------------------------------------------------
# Joins a topic page, a DEPLOYED /audio_oe/ landmark brief and a practice tool into one
# collapsible block per week page. The briefs already ship to both sites (see the hard
# deploy input above) but until 2026-09-04 no content page linked any of them; this is
# that join. Registry-driven: adding or re-choosing a pairing is an edit to
# pairings.json, never to this script. Same marker-consumption contract as the crisis
# block, so resident_section.py's second pass is a no-op on pages injected here.
import pairings_block as _pairings
import week_listening as _week_listening
_pair_data=_pairings.resolve(_pairings.load(LIB), LIB, _week_listening.narrations(LIB,"ms3"))

# ---- TOPIC HUB BLOCK ---------------------------------------------------------------
# "Everything on this topic": one collapsed block per hub page naming every other surface
# the library has on that problem (pocket card, module, official-form reference, Case of
# the Week editions, reasoning/family/drill cases, question-bank count) -- generated from
# the registries, so a new case shows up the week it ships. Injected into the BUILT copy
# only: the source file is untouched and attestation hashes do not move. No marker: the
# renderer places the block before the page's "**Pair with**" paragraph (or at the end),
# and resident_section.py's sweep REPLACES it with the resident rendering (COTW twins and
# resident-only siblings differ per site). Registry: site_build/topic_hubs.json.
import topic_hub_block as _hub
_hub_data=_hub.resolve(_hub.load(LIB))

# ---- CASE-OF-THE-WEEK ARCHIVE on the index page ------------------------------------
# The index (cotw_index.md) is the only Library-placed route to the weekly cases, and its
# line-up was hand-written -- on 2026-10-17 it listed 12 of 17 shipped editions. The
# archive is now rendered from the registry at the page's marker: newest case first, every
# edition grouped under its topic hub. The index source is attested (one slug, two sources);
# the marker replaced the hand list once, and the registry's own `tldr` lines are the blurbs.
import cotw_archive_block as _archive
_archive_data=_archive.load(LIB)
# Required surfaces = where a learner is plausibly DOING risk work (assessing, rehearsing, or
# planning disposition around self-harm/violence), not merely reading about it. Reference and
# reading pages are deliberately excluded so the block stays meaningful rather than wallpaper.
# DECISION: crisis-single-source  (decisions.json; scope rule: the learner must be DOING risk work here)
_CRISIS_REQUIRED_TOOLS={
    "cssrs.html","sp-interview.html","communication-practice.html",
    "family-systems.html","one-patient-six-weeks.html",
    # Family Conversation Simulator: the learner rehearses safety-plan roles and means-safety
    # counseling with families (discharge and adolescent scenarios) — risk work.
    "family-meeting-sim.html",
    # PHQ-9 item 9 is itself a suicide-risk screen (the tool escalates on it) — risk work.
    "screeners.html",
    # FRST one-pager: the learner screens imminent-violence warning signs, and its sibling
    # page violence.md already carries the block (MS3V05-F005).
    "violence.html",
    # MSE teaching module: its Safety stage rehearses the suicide, violence and vulnerability
    # elicitation ladders verbatim, the same ladders as its sibling pg_interview.md
    # (MS3V01-F005; author's scope call, 2026-09-07).
    "mse.html",
}
_CRISIS_REQUIRED_MD={
    # direct risk assessment & acute safety
    "suicide.md","pg_suicide.md","violence.md","agitation.md","ethics_legal.md",
    # populations where self-harm risk is core to the page's own teaching
    "t_mood.md","t_personality.md","t_psychosis.md","t_sud.md","t_geri.md",
    "t_eating.md","t_dissociative.md","t_adjustment.md","t_perinatal.md",
    # bedside work & disposition — the peri-discharge transition is the highest-risk window
    "brief_psychotherapy.md","exp_family.md","family_playbook.md","collateral_workflow.md",
    # therapy module: teaches safety-plan delivery, lethal-means counseling, and discharge
    # bridging — the learner is doing risk work, not merely reading about it (the Reading
    # Room page, by contrast, is a reading list and deliberately carries no crisis block)
    "therapy_on_the_unit.md",
    # safetyLevel:high, coaches suicide/self-harm/DV screening, and its discharge paragraph
    # tells the learner to hand the patient and family crisis contacts (MS3V03-F001).
    "t_anxiety.md",
    # The pocket guide has the learner rehearse the suicide, violence and vulnerability
    # elicitation ladders verbatim -- risk work under the scope rule, not a page that merely
    # mentions suicide (MS3V01-F005; author's scope call, 2026-09-07).
    "pg_interview.md",
    # Case-of-the-Week pages that rehearse risk work. These reach the injection pass through
    # the _cotw_slug(w,"ms3") entries appended to `md` above, so no pipeline change is needed
    # on this side; the resident twins are gated in resident_section.py instead.
    "cotw_20260723_suiciderisk_ms3.md",
    "cotw_20260810_panic_ms3.md",
    "cotw_20260827_bpd_ms3.md",
    # Q7 is a passive-SI assessment and safety-planning exercise, the same work the panic
    # case's Q6 does (peer-review M11-008; author's scope call J3, 2026-09-24).
    "cotw_20260720_mdd_ms3.md",
    # OSCE Station 1 has the student conduct a focused suicide risk assessment and state an
    # acute risk impression -- rehearsed risk work (M09-011; J3). The marker sits in the
    # learner-facing Student task, not in examiner material a build-time strip may remove.
    "osce.md",
}
_crisis_tools_done=set()
for _tool_html in [os.path.join(OUT,"tools",_f) for _f in os.listdir(os.path.join(OUT,"tools")) if _f.endswith(".html")]:
    _t=open(_tool_html,encoding="utf-8").read()
    _t,_did=_crisis.inject_html(_t,_crisis_data)
    if _did:
        open(_tool_html,"w",encoding="utf-8").write(_t)
        _crisis_tools_done.add(os.path.basename(_tool_html))

# md content pages: [source rel, out name, title] — see site_manifest.json
md=[tuple(x) for x in _manifest["md"]]
# ---- Case of the Week: per-week pages are registry-driven (single source of truth:
# 08_Cases_and_Simulation/case-of-the-week/cotw_registry.json). The weekly automation only
# prepends one entry there + drops two source files — no edits to this script or the manifest.
_COTW_DIR="08_Cases_and_Simulation/case-of-the-week"
_cotw_weeks=json.load(open(os.path.join(LIB,_COTW_DIR,"cotw_registry.json"),encoding="utf-8")).get("weeks",[])
# The slug formula is shared (site_build/cotw_slug.py) rather than restated here:
# five files carried their own copy until 2026-09, and the console's copy going stale
# is what hid 22 pending pages from faculty attestation for two months. See ADR-002.
from cotw_slug import cotw_slug as _cotw_slug
md+=[(os.path.join(_COTW_DIR,w["ms3_src"]),_cotw_slug(w,"ms3"),w["label"]) for w in _cotw_weeks]
# Per-case topic_meta is DERIVED from the same registry at build time (cotw_meta.py) rather
# than hand-added every week — that is what keeps `metadata missing (topic_meta)` from
# reappearing, and what puts cases on the shelfBlueprint crosswalk. Hand-written entries win.
import cotw_meta as _cotw_meta
_cm_add,_cm_skip,_,_cm_untagged=_cotw_meta.inject(OUT,_cotw_weeks,"ms3")
print("cotw topic_meta: %d derived, %d hand-written kept"%(_cm_add,_cm_skip))
if _cm_untagged: print("  NOTE no 'blueprint' in cotw_registry.json (case absent from the crosswalk): "+", ".join(_cm_untagged))
missing=[]
_PAIRINGS_REQUIRED_MD={"week%d.md"%_n for _n in range(1,7)}
_pair_md_done=set()
_crisis_md_done=set()
_hub_md_done=set()
_archive_md_done=False
for src,dst,_ in md:
    p=os.path.join(LIB,src)
    if os.path.exists(p):
        shutil.copy2(p, OUT+"/content/"+dst)
        _t=open(p,encoding="utf-8").read()
        _t,_did=_crisis.inject_markdown(_t,_crisis_data)
        _t,_pdid=_pairings.inject_markdown(_t,_pair_data,dst,"ms3")
        _t,_hdid=_hub.inject_markdown(_t,_hub_data,dst,"ms3")
        _t,_adid=_archive.inject_markdown(_t,_archive_data,dst,"ms3")
        _compass_did=False
        if dst=="welcome.md":
            _t,_compass_did=welcome_compass.inject_compass(_t,_compass_fragment)
        if _did or _pdid or _hdid or _adid or _compass_did:
            open(OUT+"/content/"+dst,"w",encoding="utf-8").write(_t)
        if _did: _crisis_md_done.add(dst)
        if _pdid: _pair_md_done.add(dst)
        if _hdid: _hub_md_done.add(dst)
        if _adid: _archive.assert_complete(_t,_archive_data,"ms3"); _archive_md_done=True
    else: missing.append(src)

# Fail the build if a required safety surface lost its crisis block (marker deleted, page
# renamed, or dropped from the manifest). Silent loss of 988 is the failure this prevents.
_crisis_gap=sorted((_CRISIS_REQUIRED_MD-_crisis_md_done)|(_CRISIS_REQUIRED_TOOLS-_crisis_tools_done))
if _crisis_gap:
    print("BUILD ABORTED — crisis-contact block missing from required safety surface(s):")
    for _g in _crisis_gap: print("   -",_g,"(expected the crisis-block marker in its source)")
    raise SystemExit(1)
print("crisis block injected:",len(_crisis_md_done),"content page(s) +",len(_crisis_tools_done),"tool(s)")

# Same hard-fail shape as the crisis gate: a week page whose marker was deleted during an
# unrelated edit stops rendering its pairing silently otherwise.
_pair_gap=sorted(_PAIRINGS_REQUIRED_MD-_pair_md_done)
if _pair_gap:
    print("BUILD ABORTED — pairing block missing from week page(s):")
    for _g in _pair_gap: print("   -",_g,"(expected the pairing-block marker in its source)")
    raise SystemExit(1)
print("pairing block injected:",len(_pair_md_done),"week page(s)"+("; left out, no live narration: "+", ".join(_pair_data["left_out"]) if _pair_data["left_out"] else ""))

# Same hard-fail shape again: every hub the registry names for this site must have received
# its block. A hub page dropped from the manifest, or a rename, would otherwise ship a topic
# with no hub and nothing to say so.
_hub_gap=sorted(set(_hub.hubs_for_site(_hub_data,"ms3"))-_hub_md_done)
if _hub_gap:
    print("BUILD ABORTED — topic hub block missing from hub page(s):")
    for _g in _hub_gap: print("   -",_g,"(listed in site_build/topic_hubs.json but not injected)")
    raise SystemExit(1)
print("topic hub block injected:",len(_hub_md_done),"hub page(s)")

# The index must carry the archive (marker present and consumed) and the archive must list
# every shipped edition -- assert_complete above fails the build on a missing case.
if not _archive_md_done:
    print("BUILD ABORTED — Case-of-the-Week archive not rendered on cotw_index.md (marker missing from its source?)")
    raise SystemExit(1)
print("case-of-the-week archive injected on cotw_index.md")

# ---- QA-gate source map: every source path this build knows about, written NEXT TO the
# build dir (<OUT>.source-map.json), never inside it — nothing ships. check-static-site.mjs
# reads it to hard-fail any content-convention markdown in the source tree that the build
# ignores (the "10 pages dropped at git cutover" failure class).
_srcmap=sorted({s for s,_,_ in tools}|{s for s,_ in tool_assets}|{s for s,_,_ in md})
open(OUT.rstrip("/\\")+".source-map.json","w",encoding="utf-8").write(json.dumps({"sources":_srcmap}))

_tool_titles={d:n for _,d,n in tools}
def _md(t,f,hidden=False):
    return dict({"t":t,"f":f,"k":"md"},**({"hidden":True} if hidden else {}))
def _tool(f,t=None,hidden=None):
    return dict({"t":t or _tool_titles.get(f,f),"f":f,"k":"tool"},**({"hidden":True} if (hidden if hidden is not None else f in HIDDEN_TOOLS) else {}))
_week_items=[
    _md(welcome_compass.week_nav_title(card),card.landing_ref,True)
    for card in _compass_cards
]
# The manifest, both navs and the Compass must agree on a week page's title; the curriculum
# is the source and the manifest is checked against it here (2026-09-05 review, finding 8).
# Deliberately compared against site_manifest.json, the PRODUCER a maintainer edits to fix a
# drift, rather than shipped_pages.json, the derived listing -- and it reuses the `md` rows
# this script already loaded rather than opening the manifest again, because
# tests/shipped-pages-readers.test.mjs freezes the set of direct manifest readers.
_manifest_titles={row[1]:row[2] for row in md}
_week_title_drift=[
    (card.landing_ref,_manifest_titles.get(card.landing_ref),welcome_compass.week_nav_title(card))
    for card in _compass_cards
    if _manifest_titles.get(card.landing_ref)!=welcome_compass.week_nav_title(card)
]
if _week_title_drift:
    print("BUILD ABORTED — week page titles drift between site_manifest.json and curriculum.json:")
    for _slug,_have,_want in _week_title_drift: print("   -",_slug,"manifest",repr(_have),"curriculum",repr(_want))
    raise SystemExit(1)
nav=[
 {"section":"Orientation","pinned":True,"items":[_md("Welcome to the Rotation","welcome.md"),_md("Orientation Packet","orientation.md"),_md("Core Reading List","core_readings.md")]+_week_items},
 {"section":"Start the Encounter","items":[_md("Interview & MSE","pg_interview.md"),_tool("mse.html","Mental Status Exam"),_tool("interview-circle.html","The Interview Circle"),_tool("sp-interview.html","The Interview Room — AI Standardized Patient"),_tool("screeners.html","Screeners: PHQ-9 & GAD-7"),_tool("scale-chooser.html","Which Scale?")]},
 {"section":"Understand the Problem","items":[_md("Differential Dx Scaffolds","ddx.md"),_tool("diagnostic-reasoning.html","Diagnostic Reasoning Workbench"),_md("Formulation & DDx","pg_formulation.md"),_md("Case Formulation","case_formulation.md"),_md("Medical Workup & Mimics","medical_workup.md"),_md("Mood","t_mood.md"),_md("Psychosis","t_psychosis.md"),_md("Anxiety/Trauma/OCD","t_anxiety.md"),_md("Anxiety in Clinic: GAD & Phobias","t_gad.md"),_md("Personality","t_personality.md"),_md("Substance Use","t_sud.md"),_md("Geriatric","t_geri.md"),_md("Perinatal","t_perinatal.md"),_md("Neurodevelopmental Disorders","t_neurodev.md"),_md("Eating Disorders","t_eating.md"),_md("Neurocognitive (Dementia)","t_neurocog.md"),_md("Somatic Symptom & Related","t_somatic.md"),_md("Sleep-Wake Disorders","t_sleep.md"),_md("Dissociative Disorders","t_dissociative.md"),_md("Sexual, Paraphilic & Gender","t_sexual.md"),_md("Impulse-Control & Conduct","t_impulse.md"),_md("Adjustment Disorders","t_adjustment.md"),_md("Culture, Disparities & Formulation","cultural_psychiatry.md")]},
 {"section":"Assess Safety and Acuity","pinned":True,"items":[_md("Suicide Risk & Safety","pg_suicide.md"),_md("Suicide Risk & Safety Planning","suicide.md"),_md("After a Patient Dies by Suicide","after_patient_suicide.md"),_tool("cssrs.html","Columbia C-SSRS — Official Form & Training"),_md("Violence Risk","violence.md"),_md("Safety Events: What to Report and How","safety_events.md"),_tool("violence.html","Violence Risk (FRST)"),_md("Agitation & Restraint","agitation.md"),_md("Restraint & Seclusion: Practice Case","restraint_case.md"),_md("Catatonia","catatonia.md"),_tool("bfcrs.html","Bush-Francis Catatonia Scale (BFCRS) — Official Form & Training"),_md("Hyperthermia & Toxidromes","toxidromes.md"),_md("Delirium","delirium.md"),_tool("withdrawal.html","Withdrawal: COWS Tool · CIWA-Ar Official Form & Training"),_tool("capacity.html","Decisional Capacity"),_md("Consult Questions: Capacity, Delirium, Catatonia, Withdrawal","exp_consult.md"),_md("Ethics & the Law: Confidentiality, Tarasoff, Reporting","ethics_legal.md"),_md("Maine Law & Capacity: Statute Navigator","maine_law.md"),_tool("maine-law-navigator.html","Maine Law Navigator")]},
 {"section":"Make a Plan","items":[_md("Psychopharmacology Primer","psychopharm_primer.md"),_md("Medication Monitoring & Labs","med_monitoring.md"),_md("Protocol Library","protocol_library.md"),_md("ECT & Neuromodulation","ect_neuromodulation.md"),_md("Treatment Basics","exp_tx.md"),_tool("decision-aids.html","Algorithms & Decision Aids"),_tool("interaction-cards.html","Interaction Cards — One Action"),_tool("pharmacy.html","Psychiatric Pharmacy"),_md("Nutrition & Metabolic Health","nutrition_metabolic.md"),_md("Osteopathic (OMM) Resources","omm_resources.md")]},
 {"section":"Communicate with Patients","items":[_tool("communication-practice.html","What Do You Say Next?"),_md("Psychotherapies at a Glance","psychotherapy.md"),_md("Motivational Interviewing","motivational_interviewing.md"),_md("Brief Psychotherapy on the Unit","brief_psychotherapy.md"),_md("Therapy on the Unit","therapy_on_the_unit.md"),_tool("reflection.html","Reflection & Identity")]},
 {"section":"Work with Family and Systems","items":[_tool("family-systems.html","Family Systems Practice"),_tool("family-meeting-sim.html","Family Conversation Simulator"),_tool("family-listening-lab.html","The Next Sentence: Family Listening Lab"),_tool("family-turn-map.html","Family Turn Map: Give Maya Her Turn Back"),_tool("three-chairs.html","Three Chairs"),_tool("deescalation-rehearsal.html","De-escalation Rehearsal"),_md("I Need Collateral: 10-Minute Workflow","collateral_workflow.md"),_md("Family & Discharge","exp_family.md"),_md("Family Meeting Playbook (90-min)","family_playbook.md"),_md("Family Therapy Modalities","family_modalities.md")]},
 {"section":"Present and Work with the Team","items":[_md("Documentation & Oral Presentation","doc_oral.md"),_tool("oral.html","Treatment Team Rounding Prep"),_md("High-Yield Rounds Questions","rounds_questions.md")]},
 {"section":"Practice and Exam Prep","items":[_tool("question-bank-practice.html","Practice Questions — Question Bank"),_tool("one-patient-six-weeks.html","Case Journeys"),_tool("pacing-case.html","What’s Behind the Pacing?"),_tool("prepare-for-tomorrow.html","Prepare for tomorrow"),_tool("review.html","Daily Review (Spaced Repetition)"),_tool("shelf-mode.html","Shelf Mode — Exam Simulation"),_md("COMAT & Shelf Review","shelf.md"),_md("Rapid Review — Buzzwords","rapid_review.md"),_md("OSCE Stations","osce.md"),_md("Practice Cases","cases.md"),_md("Landmark Trials — Listen & Test","landmark_trials.md"),_md("Anki Flashcard Decks","anki.md")]},
 {"section":"Case of the Week","items":[_md("Index — All Cases","cotw_index.md")]+[_md(w["label"],_cotw_slug(w,"ms3")) for w in _cotw_weeks]},
 {"section":"Evidence and Reference","items":[_md("Weekly Reading Map","reading_map.md"),_tool("how-we-know.html","How We Know"),_md("Evidence-Based Inpatient Psychiatry","evidence_inpatient.md"),_md("The Therapy Reading Room","therapy_reading_room.md"),_md("OUR Place Book Catalog (66 titles)","ms3_book_catalog.md"),_md("MS3 Book Library","book_library.md"),_md("Podcast Library (Psychiatry & Psychotherapy)","podcast_library.md")]},
 {"section":"Feedback","items":[_tool("feedback.html","Improve this library — send feedback"),_tool("rotation-curator.html","Faculty: Curate a rotation edition",True)]},
]
_navorder=["Orientation","Start the Encounter","Understand the Problem","Assess Safety and Acuity","Make a Plan","Communicate with Patients","Work with Family and Systems","Present and Work with the Team","Practice and Exam Prep","Case of the Week","Evidence and Reference","Feedback"]
nav=sorted(nav,key=lambda s:_navorder.index(s["section"]) if s["section"] in _navorder else 999)
welcome_compass.assert_nav_projection(nav,_compass_cards,label="MS3")

# ---------- SURFACE GOVERNANCE: nav annotation ----------
# Canonical review/risk state (13_Faculty_Resources/reviewed.json) flattened into
# one sanitized, site-scoped document and copied onto every nav item as a compact
# {status,riskKind,riskLevel} triplet. Fails closed (SurfaceGovernanceError, an
# uncaught exception here) on a malformed ledger or a shipped slug with no ledger
# record — see surface_governance.py. Before Task 6 migrates the checked-in
# reviewed.json to the risk schema, this is EXPECTED to abort the real build; see
# .superpowers/sdd/2026-07-26-risk-aware-publishing-warnings/task-3-brief.md.
sys.path.insert(0, os.path.dirname(HERE))
from attestation_hash import project_topic_meta_faculty_review
from surface_governance import (
    load_effective_ledger,
    hash_report_summary,
    build_site_document,
    annotate_navigation,
    apply_tool_status,
    write_site_document,
)

# The EFFECTIVE ledger: an attestation whose attested inputs no longer match its stored
# contentHash renders PENDING, because the receipt describes text this build no longer
# ships. The source reviewed.json is never rewritten -- the review happened, on its
# recorded date, over the older text; only the faculty console writes that file.
_ledger, _hash_report = load_effective_ledger(Path(LIB))
print(hash_report_summary(_hash_report))
# D6: the BUILT topic_meta.json follows the same demotion, so the Front Door sheet's
# "attested" line cannot outlive the text it attested (frontdoor/fd_data.js reads the built
# copy and looks at `status` alone). `reviewer` and `lastReviewed` stay: the review did
# happen. The SOURCE topic_meta.json is never touched -- and this runs after the last write
# to OUT/topic_meta.json (cotw_meta.inject, above) and before every read of it below.
_tm_built = json.load(open(OUT+"/topic_meta.json",encoding="utf-8"))
_tm_demoted = project_topic_meta_faculty_review(_tm_built, set(_hash_report["stale"]))
json.dump(_tm_built, open(OUT+"/topic_meta.json","w",encoding="utf-8"), ensure_ascii=False)
print("topic_meta facultyReview: %d demoted to pending (drift)" % _tm_demoted)
_surface_governance = build_site_document(_ledger, nav, "ms3")
nav = annotate_navigation(nav, _surface_governance)
open(OUT + "/nav.json", "w", encoding="utf-8").write(
    json.dumps(nav, ensure_ascii=False)
)
_missing_req=[]
_copy_required(SPA, OUT+"/index.html", _missing_req)
_copy_required(MARKED, OUT+"/marked.min.js", _missing_req)  # vendored (ward-wifi: no CDN dependency)
_copy_required(CLINICAL_CSS, OUT+"/clinical-warm.css", _missing_req)  # shared dark-mode tokens (linked into tools below)
# /theme-audit.js is theme_scan.js + theme_audit.js concatenated, in that order: the panel reads
# window.cwThemeScan, which the scan defines. Concatenated rather than two <script> tags so the
# loader stays ONE request on a page that only wanted a stylesheet, and so the two halves can
# never arrive out of order. tests/smoke/frozen-colour.spec.js injects theme_scan.js by itself.
if all(os.path.exists(p) for p in (THEME_SCAN, THEME_AUDIT)):
    with open(OUT+"/theme-audit.js","w",encoding="utf-8") as _ta:
        _ta.write(open(THEME_SCAN,encoding="utf-8").read())
        _ta.write("\n")
        _ta.write(open(THEME_AUDIT,encoding="utf-8").read())
else:
    _missing_req.extend(p for p in (THEME_SCAN, THEME_AUDIT) if not os.path.exists(p))
# Usage analytics emitter -- gated behind CLERKSHIP_ANALYTICS (default off; see
# common.analytics_enabled_for() and docs/superpowers/specs/2026-09-04-usage-
# analytics-design.md "Rollout"). Copied only when this build's own flag
# enables ms3, so a disabled build ships neither the file nor a <script> tag
# pointing at it (that tag is injected below by apply_full_page_pass, gated
# by the same _ANALYTICS_MS3 decision).
_ANALYTICS_MS3 = common.analytics_enabled_for("ms3")
if _ANALYTICS_MS3:
    _copy_required(ANALYTICS_JS, OUT+"/analytics.js", _missing_req)   # usage analytics emitter (tag injected per page)
_copy_required(FRONTDOOR_CSS, OUT+"/frontdoor.css", _missing_req)
# Reading illustrations ship at the same relative URL in both editions.
illustrations = os.path.join(LIB, "02_Clinical_Skills", "Case_Formulation", "illustrations")
os.makedirs(os.path.join(OUT, "illustrations"), exist_ok=True)
for scene in ("formulation-insurance.webp", "formulation-pharmacy.webp", "formulation-pharmacy-no-medication.webp", "formulation-admission.webp"):
    _copy_required(os.path.join(illustrations, scene), os.path.join(OUT, "illustrations", scene), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Ethics_Legal", "illustrations", "celia-and-sister.webp"),
               os.path.join(OUT, "illustrations", "celia-and-sister.webp"), _missing_req)
for scene in ("catie-patient-a.webp", "catie-patient-b.webp"):
    _copy_required(os.path.join(LIB, "07_Evidence_and_Reading", "Rounds_Questions", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
_copy_required(os.path.join(LIB, "06_Family_and_Relational", "illustrations", "leah-family-meeting.webp"),
               os.path.join(OUT, "illustrations", "leah-family-meeting.webp"), _missing_req)
for scene in ("jordan-portrait.webp", "eli-portrait.webp", "leah-portrait.webp", "marisol-portrait.webp"):
    _copy_required(os.path.join(LIB, "08_Cases_and_Simulation", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
_copy_required(os.path.join(LIB, "06_Family_and_Relational", "illustrations", "nico-portrait.webp"),
               os.path.join(OUT, "illustrations", "nico-portrait.webp"), _missing_req)
_copy_required(os.path.join(LIB, "14_Tracks", "MS3", "Student_Ready_Pack", "04_expansion_modules", "illustrations", "grief-bedside.webp"),
               os.path.join(OUT, "illustrations", "grief-bedside.webp"), _missing_req)
dayroom_audio = os.path.join("audio", "jules-agitation")
os.makedirs(os.path.join(OUT, dayroom_audio), exist_ok=True)
for cue in ("AG-04", "AG-05", "AG-06", "AG-07", "AG-08", "AG-09", "AG-12"):
    recording = os.path.join(dayroom_audio, cue + ".mp3")
    _copy_required(os.path.join(LIB, "04_Acute_and_Safety", "Agitation_and_Restraint", recording),
                   os.path.join(OUT, recording), _missing_req)
call_audio = os.path.join("audio", "grief-consult")
call_reading = os.path.join(LIB, "14_Tracks", "MS3", "Student_Ready_Pack", "04_expansion_modules")
os.makedirs(os.path.join(OUT, call_audio), exist_ok=True)
for recording in ("GC-01.mp3", "GC-02.mp3", "visit-a.mp3", "visit-b.mp3"):
    _copy_required(os.path.join(call_reading, call_audio, recording),
                   os.path.join(OUT, call_audio, recording), _missing_req)
grief_audio = os.path.join("audio", "grief-consult")
grief_reading = os.path.join(LIB, "14_Tracks", "MS3", "Student_Ready_Pack", "04_expansion_modules")
os.makedirs(os.path.join(OUT, grief_audio), exist_ok=True)
for recording in ("GC-01.mp3", "GC-02.mp3", "GC-03.mp3"):
    _copy_required(os.path.join(grief_reading, grief_audio, recording),
                   os.path.join(OUT, grief_audio, recording), _missing_req)
signout_audio = os.path.join("audio", "sam-evening-signout")
signout_reading = os.path.join(LIB, "14_Tracks", "MS3", "Student_Ready_Pack", "05_documentation_oral_presentation")
os.makedirs(os.path.join(OUT, signout_audio), exist_ok=True)
for recording in ("SAM-07.mp3", "SAM-08.mp3"):
    _copy_required(os.path.join(signout_reading, signout_audio, recording),
                   os.path.join(OUT, signout_audio, recording), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Medical_Workup", "illustrations", "lang-morning-interview.webp"),
               os.path.join(OUT, "illustrations", "lang-morning-interview.webp"), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Neurocognitive", "illustrations", "mara-kitchen.webp"),
               os.path.join(OUT, "illustrations", "mara-kitchen.webp"), _missing_req)
_copy_required(os.path.join(LIB, "05_Psychopharmacology", "Monitoring_and_Labs", "illustrations", "lithium-night-shift.webp"),
               os.path.join(OUT, "illustrations", "lithium-night-shift.webp"), _missing_req)
for topic, scene in (
    ("Anxiety", "pacing-hallway.webp"),
    ("Mood", "mood-breakfast.webp"),
    ("Impulse_Control", "impulse-breakfast.avif"),
    ("Impulse_Control", "impulse-group-handoff.avif"),
    ("Anxiety", "ocd-drawer-breakfast.webp"),
    ("Anxiety", "ocd-drawer-later.webp"),
):
    _copy_required(os.path.join(LIB, "03_Core_Topics", topic, "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Psychosis", "illustrations", "ari-between-admissions.webp"),
               os.path.join(OUT, "illustrations", "ari-between-admissions.webp"), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Neurodevelopmental", "illustrations", "alex-lunch.webp"),
               os.path.join(OUT, "illustrations", "alex-lunch.webp"), _missing_req)
_copy_required(os.path.join(LIB, "06_Family_and_Relational", "illustrations", "ren-before-rounds.webp"),
               os.path.join(OUT, "illustrations", "ren-before-rounds.webp"), _missing_req)
ren_audio = os.path.join("audio", "ren-before-rounds")
os.makedirs(os.path.join(OUT, ren_audio), exist_ok=True)
for cue in ("REN-01.mp3", "REN-05.mp3", "REN-09.mp3", "REN-16.mp3"):
    _copy_required(os.path.join(LIB, "06_Family_and_Relational", ren_audio, cue),
                   os.path.join(OUT, ren_audio, cue), _missing_req)
for scene in ("ren-before-rounds.webp", "family-meeting-pause.webp", "nell-private.avif", "nell-meeting.avif"):
    _copy_required(os.path.join(LIB, "06_Family_and_Relational", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
_copy_required(os.path.join(LIB, "05_Psychopharmacology", "ECT_Neuromodulation", "illustrations", "robin-memory.webp"),
               os.path.join(OUT, "illustrations", "robin-memory.webp"), _missing_req)
_copy_required(os.path.join(LIB, "02_Clinical_Skills", "Brief_Psychotherapy", "illustrations", "noor-dayroom.webp"),
               os.path.join(OUT, "illustrations", "noor-dayroom.webp"), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Nutrition", "illustrations", "evening-route.avif"),
               os.path.join(OUT, "illustrations", "evening-route.avif"), _missing_req)
for scene in ("therapy-chain-phone.avif", "therapy-chain-hall.avif",
              "evening-call-home.avif", "evening-call-unit.avif"):
    _copy_required(os.path.join(LIB, "02_Clinical_Skills", "Psychotherapy", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
for posture in ("lying", "sitting", "standing"):
    scene = f"duarte-{posture}.webp"
    _copy_required(os.path.join(LIB, "03_Core_Topics", "Geriatric", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
# The library's self-hosted typeface, roman and italic, and its licence (clinical-warm.css
# @font-face). The resident build derives from this tree, so this one copy serves both sites.
os.makedirs(OUT+"/fonts", exist_ok=True)
for _font in ("hanken-grotesk-latin-wght-normal.woff2", "hanken-grotesk-latin-wght-italic.woff2",
              "hanken-grotesk-OFL.txt"):
    _copy_required(os.path.join(HERE,"fonts",_font), OUT+"/fonts/"+_font, _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Eating_Disorders", "illustrations", "referral-call.webp"),
               os.path.join(OUT, "illustrations", "referral-call.webp"), _missing_req)
_copy_required(os.path.join(LIB, "03_Core_Topics", "Personality", "illustrations", "personality-conversation.webp"),
               os.path.join(OUT, "illustrations", "personality-conversation.webp"), _missing_req)
for scene in ("bell-doorway.avif", "bell-seated.avif"):
    _copy_required(os.path.join(LIB, "03_Core_Topics", "Geriatric", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
for scene in ("cultural-chart.webp", "elena-interpreter.avif"):
    _copy_required(os.path.join(LIB, "03_Core_Topics", "Cultural_Psychiatry", "illustrations", scene),
                   os.path.join(OUT, "illustrations", scene), _missing_req)
_copy_required(os.path.join(LIB, "04_Acute_and_Safety", "Delirium", "illustrations", "delirium-shift.webp"),
               os.path.join(OUT, "illustrations", "delirium-shift.webp"), _missing_req)
for _topic, _plate in (("Agitation_and_Restraint", "dayroom-first-change.webp"),
                      ("Catatonia", "kit-breakfast.webp"), ("Catatonia", "kit-later.webp"),
                      ("Suicide_Risk_and_Safety_Planning", "lucia-on-unit.avif"),
                      ("Suicide_Risk_and_Safety_Planning", "lucia-at-night.avif"),
                      ("Toxidromes", "paired-fever-exams.webp")):
    _copy_required(os.path.join(LIB, "04_Acute_and_Safety", _topic, "illustrations", _plate),
                   os.path.join(OUT, "illustrations", _plate), _missing_req)
_abort_missing(_missing_req)
print("usage analytics:", "enabled (ms3)" if _ANALYTICS_MS3 else "disabled for ms3 (CLERKSHIP_ANALYTICS=%s)" % common.analytics_mode())
# Outcome counters (DRAFT, L8 outcomes design) -- CLERKSHIP_OUTCOMES, default off. Arms
# outcome_tally.js only; it sends nothing unless the emitter above also ships.
_OUTCOMES = common.outcomes_enabled()
print("outcome counters:", "armed (CLERKSHIP_OUTCOMES=on)" if _OUTCOMES else "off (CLERKSHIP_OUTCOMES=%s)" % common.outcomes_mode())

# Front Door modules stay dormant in this task, but their data is made site-specific now.
# Build after nav finalization so titles/kinds come from this site's actual browse catalog.
sys.path.insert(0, os.path.dirname(HERE))
from validate_tool_governance import (
    GovernanceError,
    build_governance_document,
    current_revision,
    validate_built_tool_inventory,
    write_atomic_json,
)
from validate_rotation_edition_catalog import (
    build_audience_projection as _build_rotation_projection,
    load_catalog as _load_rotation_catalog,
    load_governance as _load_rotation_governance,
    validate_catalog as _validate_rotation_catalog,
)
try:
    _core_revision=current_revision(Path(LIB))
except GovernanceError as error:
    raise SystemExit(f"tool governance INVALID — {error}") from error
try:
    _rotation_catalog=_load_rotation_catalog(Path(LIB))
    _rotation_governance=_load_rotation_governance(Path(LIB))
    _validate_rotation_catalog(_rotation_catalog,_rotation_governance,today=date.today())
    _rotation_projection=_build_rotation_projection(_rotation_catalog,_rotation_governance,"ms3")
    _fd_payload=frontdoor_catalog.build_frontdoor_payload(
        "ms3", _curriculum, nav, _core_revision,
        _rotation_projection, shipped=frontdoor_catalog.load_search_universe(LIB))
    _frontdoor_destinations=(OUT+"/index.html", OUT+"/tools/rotation-curator.html")
    for _frontdoor_destination in _frontdoor_destinations:
        frontdoor_catalog.inject_frontdoor_payload(
            _frontdoor_destination, _fd_payload,
            json.load(open(OUT+"/topic_meta.json",encoding="utf-8")),
            json.load(open(OUT+"/tool_registry.json",encoding="utf-8")))
except ValueError as _fd_error:
    print("BUILD ABORTED — Front Door payload:", _fd_error)
    raise SystemExit(1)
print("frontdoor payload:",sum(len(c["refs"]) for c in _fd_payload["curriculum"]["libraryColumns"]),"placed refs (ms3)")

# ---- released-bank-ids injection (shell servability parity) ----
# An allowlist excludes withdrawn and unknown saved IDs, even if an old browser
# still has the historical draft opt-in. Derive it from the actual public JSON.
_qb_items=json.load(open(OUT+"/question_bank.json",encoding="utf-8"))["items"]
_released_ids=sorted(i["id"] for i in _qb_items)
# Communication-case titles for the practice panel's spoken drills. The shell used to carry a
# hand-written id->title map that had already fallen two cases behind communication_cases.json,
# so three pages rendered an unnamed "What Do You Say Next?" tile beside named ones. Injecting
# the registry's own titles is the same verified-needle mechanism as the QB ids above, and the
# resident build inherits it (it rebrands this MS3-built index.html).
_cc=json.load(open(LIB+"/communication_cases.json",encoding="utf-8"))
_case_titles={c["id"]:c["title"] for c in _cc.get("cases",[]) if c.get("id") and c.get("title")}
_spa_out=OUT+"/index.html"
_spa_t=open(_spa_out,encoding="utf-8").read()
for _needle,_ids,_label in ((
        "var RELEASED_QB_IDS=[];",_released_ids,"RELEASED_QB_IDS"),(
        "var PRACTICE_CASE_TITLES={};",_case_titles,"PRACTICE_CASE_TITLES")):
    if _spa_t.count(_needle)!=1:
        print("BUILD ABORTED — %s needle missing or duplicated in spa_index.html"%_label)
        raise SystemExit(1)
    _spa_t=_spa_t.replace(_needle,"var %s=%s;"%(_label,json.dumps(_ids)))
try:
    _spa_t=common.apply_prepost_marker(_spa_t,_PREPOST)
except ValueError as _e:
    print("BUILD ABORTED — %s"%_e)
    raise SystemExit(1)
if not _PREPOST and (common.PREPOST_SIGNATURE in _spa_t or os.path.exists(OUT+"/prepost_forms.json")):
    print("BUILD ABORTED — CLERKSHIP_PREPOST=off but the pre/post check is present")
    raise SystemExit(1)
# The longitudinal case ("One Patient, Six Weeks"), READ-ONLY, for Today's "On the unit this
# week" (one-thread redesign, Phase 1). Injected rather than fetched so the section exists at
# first render: a runtime fetch made Today's DOM churn after boot and two loads of the same page
# disagree on their core render signature. The file already ships beside index.html (copied
# above); this reads those same bytes and inlines them, escaped like every Front Door needle.
# Not a JSON object -> null, and fdWeekCaseStep renders nothing. The tool, its attestation hash
# and the file are untouched. The resident build inherits this (it rebrands this index.html).
try:
    _case_arc=json.load(open(OUT+"/longitudinal_case.json",encoding="utf-8"))
except (OSError,ValueError):
    _case_arc=None
if not isinstance(_case_arc,dict): _case_arc=None
_case_needle="var FD_CASE_ARC=null;"
if _spa_t.count(_case_needle)!=1:
    print("BUILD ABORTED — FD_CASE_ARC needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_case_needle,"var FD_CASE_ARC=%s;"%frontdoor_catalog._inline_json(_case_arc))
# The pairings registry, READ-ONLY, for the Library preview's "Practice with" (one-thread
# redesign, Phase 2). Same contract as FD_CASE_ARC: inlined so the Library renders at first paint,
# the `_note` dropped (it is authoring commentary, not data), anything that is not a JSON object
# with a `pairings` list injects null and the preview simply shows no practice line. The week
# pages' own pairing blocks (_pairings above) are built from the same file and are untouched.
try:
    _pairings_raw=json.load(open(LIB+"/pairings.json",encoding="utf-8"))
except (OSError,ValueError):
    _pairings_raw=None
if isinstance(_pairings_raw,dict) and isinstance(_pairings_raw.get("pairings"),list):
    _pairings_inline={"pairings":_pairings_raw["pairings"]}
else:
    _pairings_inline=None
_pairings_needle="var FD_PAIRINGS=null;"
if _spa_t.count(_pairings_needle)!=1:
    print("BUILD ABORTED — FD_PAIRINGS needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_pairings_needle,"var FD_PAIRINGS=%s;"%frontdoor_catalog._inline_json(_pairings_inline))
# The aftercare packet's standard inserts plus the crisis contacts they reference (care_inserts_payload.py).
# Validated here by the validator's own check(); a payload the packet cannot print safely aborts the
# build, so the last good deploy stays live. Crisis numbers are copied from crisis_resources.json, never
# typed. The resident build rebrands this index.html, so it inherits the payload and re-asserts the
# postcondition (resident_section.py).
import care_inserts_payload
try:
    _care_inserts=care_inserts_payload.build_payload()
    _spa_t=care_inserts_payload.inject(_spa_t,_care_inserts)
    care_inserts_payload.assert_injected(_spa_t)
except care_inserts_payload.PayloadError as _care_error:
    print("BUILD ABORTED — aftercare packet payload: %s"%_care_error)
    raise SystemExit(1)
# "Beyond this page" (README_MEDIA.md M1): media_map.json stores keys only; media_index.py
# resolves them against the two attested library pages and topic_meta.json (never written), fails
# the build naming any key that does not resolve to a verified entry, and emits NO pages while the
# map is a draft. Inlined like FD_PAIRINGS so the Reader renders it at first paint, and written
# beside index.html as media_index.json. The resident build swaps in its own index (an anchor that
# does not ship there is skipped), matching this exact inlined value.
import media_index as _media_index
_media_ms3=_media_index.build_or_abort(LIB,"ms3")
open(OUT+"/media_index.json","w",encoding="utf-8").write(_media_index.serialize(_media_ms3))
_media_needle="var FD_MEDIA=null;"
if _spa_t.count(_media_needle)!=1:
    print("BUILD ABORTED — FD_MEDIA needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_media_needle,"var FD_MEDIA=%s;"%frontdoor_catalog._inline_json(_media_ms3))
# The Reader's "Listen" player (12_Media/narration/README.md): narration_index.py lists only the
# narrations whose audio.status is "shipped" AND whose page is still attested at the hash the
# script was written from; a broken shipped row (off-layout url, no duration) aborts the build.
# The audio is not in the build: each player's src is a public object in the clerkship-listen
# bucket, which media-src in the _headers below must allow before any row is set to shipped.
# Inlined like FD_MEDIA so the player renders at first paint; the resident build inherits this
# value through its MS3 copy.
import narration_index as _narration_index
_narration=_narration_index.build_or_abort(LIB,"ms3")
_narration_needle="var FD_NARRATION=null;"
if _spa_t.count(_narration_needle)!=1:
    print("BUILD ABORTED — FD_NARRATION needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_narration_needle,"var FD_NARRATION=%s;"%frontdoor_catalog._inline_json(
    _narration_index.inline(_narration,edited=_narration_index.edited_since(LIB))))
# The newest Case of the Week for Today's "new this week" row (fd_today.js fdNewCase), from the
# same archive data that renders the index (cotw_archive_block.newest). Inlined like FD_MEDIA so
# the row exists at first render; the resident build swaps in its own edition by matching this
# exact value. Nothing here reads the clock -- the shell decides from the registry date whether
# the row shows -- so the built page stays byte-stable from one build to the next.
_cotw_newest_needle="var FD_COTW_NEWEST=null;"
if _spa_t.count(_cotw_newest_needle)!=1:
    print("BUILD ABORTED — FD_COTW_NEWEST needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_cotw_newest_needle,"var FD_COTW_NEWEST=%s;"%frontdoor_catalog._inline_json(_archive.newest(_archive_data,"ms3")))
# Today's "Updated since you read it" rows (fd_today.js fdUpdatedReads): every built reading that
# carries an author's content-updated marker, newest first (content_updates.py). Read from the
# BUILT pages, so it lists exactly what ships; refs and dates only, no text. Inlined like
# FD_COTW_NEWEST; the resident build swaps in its own list by matching this exact value.
import content_updates as _content_updates
if _spa_t.count(_content_updates.NEEDLE)!=1:
    print("BUILD ABORTED — FD_CONTENT_UPDATES needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_content_updates.NEEDLE,_content_updates.inline(OUT+"/content"))
print("content updates (ms3): %d marked page(s)"%len(_content_updates.derive(OUT+"/content")))
# Today's "One patient today" row (fd_today.js fdDailyPatient): the pharmacy page's own drill patients
# whose drug cards are all signed in the feed written above. Words stay in the page; see the module.
if _spa_t.count(_daily_patients.NEEDLE)!=1:
    print("BUILD ABORTED — FD_DAILY_PATIENTS needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
try:
    _spa_t=_spa_t.replace(_daily_patients.NEEDLE,_daily_patients.inline(OUT+"/pharmacy_public.json"))
    print("patient of the day: %d eligible"%len(_daily_patients.build(OUT+"/pharmacy_public.json")))
except ValueError as _dp_err:
    print("BUILD ABORTED —",_dp_err)
    raise SystemExit(1)
# Today's five (todays_five.js): the signed questions in teaching order, and how many of them are this
# site's core list. Ids only; the words stay in the question bank file. The resident build swaps in its own.
import core_questions as _core_questions
if _spa_t.count(_core_questions.NEEDLE)!=1:
    print("BUILD ABORTED — FD_CORE_QUESTIONS needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_core_questions.NEEDLE,_core_questions.inline(OUT+"/question_bank.json","ms3"))
# "Check yourself" inside a reading (fd_reading_question.js): placements from
# reading_questions.json, words from the released bank only. Checked against the BUILT pages, so a
# renamed heading aborts here instead of quietly losing the question.
import reading_questions as _reading_questions
if _spa_t.count(_reading_questions.NEEDLE)!=1:
    print("BUILD ABORTED — FD_READING_QUESTIONS needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
try:
    _rq_index,_rq_withheld=_reading_questions.build(OUT,_qb_public,json.load(open(LIB+"/question_bank.json",encoding="utf-8")))
except ValueError as _rq_err:
    print("BUILD ABORTED —",_rq_err)
    raise SystemExit(1)
_spa_t=_spa_t.replace(_reading_questions.NEEDLE,"var FD_READING_QUESTIONS=%s;"%frontdoor_catalog._inline_json(_rq_index))
print("reading questions: %d page(s)%s"%(len(_rq_index),"; withheld until attested: "+", ".join(_rq_withheld) if _rq_withheld else ""))
# "This week's listening" (week_listening.py, fd_player.js): the papers a week's page names, then one
# or two readings, as one list. Read against the BUILT site, after held recordings came out of it,
# so the list can never name one that is not here. The resident build swaps in its own by matching
# this exact value.
if _spa_t.count(_week_listening.NEEDLE)!=1:
    print("BUILD ABORTED — FD_WEEK_LISTENING needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_wl_index,_wl_left=_week_listening.build_or_abort(LIB,OUT,"ms3")
_spa_t=_spa_t.replace(_week_listening.NEEDLE,"var FD_WEEK_LISTENING=%s;"%frontdoor_catalog._inline_json(_wl_index))
print("week listening (ms3): %d week(s)%s"%(len(_wl_index),"; left out, not on this site: "+", ".join(_wl_left) if _wl_left else ""))
# A paper's own questions, beside its recording (paper_questions.py, fd_player.js). Read against the
# BUILT site too. Both sites have the same recordings and quizzes, so the resident build keeps this
# value from the index.html it copies.
import paper_questions as _paper_questions
if _spa_t.count(_paper_questions.NEEDLE)!=1:
    print("BUILD ABORTED — FD_PAPER_QUESTIONS needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_pq_index,_pq_off,_pq_unlisted=_paper_questions.build_or_abort(LIB,OUT)
_spa_t=_spa_t.replace(_paper_questions.NEEDLE,"var FD_PAPER_QUESTIONS=%s;"%frontdoor_catalog._inline_json(_pq_index))
print("paper questions: %d recording(s)%s%s"%(len(_pq_index),"; recording is off: "+", ".join(_pq_off) if _pq_off else "",
    "; no quiz listed for: "+", ".join(_pq_unlisted) if _pq_unlisted else ""))
# "Presenting tomorrow" (F4, 2026-10-18): which fields and links each hospital phase shows, and
# the syndromes that qualify on this site (presenting_tomorrow.py over topic_hubs.json, topic_meta
# and the case registries). Validated here -- a syndrome x phase cell that would render fewer than
# the registry's minimum items aborts the build -- then inlined like FD_MEDIA. The resident build
# swaps in its own value. The clinical lines themselves come from FD_TOPIC_META at render time.
import presenting_tomorrow as _presenting
_presenting_data=_presenting.resolve(_presenting.load(LIB))
_presenting_needle="var FD_PRESENTING=null;"
if _spa_t.count(_presenting_needle)!=1:
    print("BUILD ABORTED — FD_PRESENTING needle missing or duplicated in spa_index.html")
    raise SystemExit(1)
_spa_t=_spa_t.replace(_presenting_needle,"var FD_PRESENTING=%s;"%frontdoor_catalog._inline_json(_presenting.payload(_presenting_data,"ms3")))
print("presenting tomorrow (ms3): %d syndromes"%len(_presenting.syndromes(_presenting_data,"ms3")))
# Safety-drawer draft trees: previews only (common.apply_draft_trees_flag). The resident build
# copies this index.html, so both sites inherit the same value from the same CONTEXT.
try:
    _spa_t=common.apply_draft_trees_flag(_spa_t)
except ValueError as _draft_err:
    print("BUILD ABORTED —",_draft_err)
    raise SystemExit(1)
open(_spa_out,"w",encoding="utf-8").write(_spa_t)
print("released-qb injection:",len(_released_ids),"id(s)")
print("practice-case-title injection:",len(_case_titles),"case(s)")
print("case-arc injection:",len((_case_arc or {}).get("weeks") or []),"week(s)")
print("pairings injection:",len((_pairings_inline or {}).get("pairings") or []),"pairing(s)")
print("care-inserts injection:",len(_care_inserts["inserts"]),"insert(s),",len(_care_inserts["contacts"]),"crisis contact(s)")
print("media index (ms3): status=%s, %d page(s) render"%(_media_ms3["status"],len(_media_ms3["pages"])))

# ---- page->tool link divergence (report only; never fails the build) ----
# The practice panel reconciles two sources that disagree in OPPOSITE directions:
# tool_registry.relatedPages is the curated catalog view and under-links, while
# topic_meta.relatedTools over-links. The panel shows the union with the declared links
# leading, so neither is lost -- but the divergence is a curation signal, and it is invisible
# unless something prints it. Report it here so a growing gap is noticed rather than absorbed.
_tm_all=json.load(open(OUT+"/topic_meta.json",encoding="utf-8"))
_reg_pages={}
for _t in json.load(open(LIB+"/tool_registry.json",encoding="utf-8")).get("tools",[]):
    for _pg in _t.get("relatedPages",[]):
        _reg_pages.setdefault(_pg,set()).add(_t["file"])
_undeclared=_added=0
for _pg,_meta in sorted(_tm_all.items()):
    if not isinstance(_meta,dict): continue
    _declared=_reg_pages.get(_pg,set())
    _authored=set(_meta.get("relatedTools") or [])
    _added+=len(_declared-_authored)
    _undeclared+=len(_authored-_declared)
print("page->tool reconciliation: %d registry link(s) the pages did not list, "
      "%d authored link(s) the registry does not declare"%(_added,_undeclared))
print("tools:",len(tools)," md copied:",len(md)-len(missing)," missing:",missing)

# ---------- POLISH + A11Y + DARK-MODE PASS (shared with the resident build) ----------
# Every page transform lives in common.py so both audience builds apply the identical
# set. Previously these were two hand-maintained copies, and the resident-only rp-*
# tools bypassed them entirely. assert_page_contract() at the end of this file
# hard-fails any shipped page a transform silently missed.
import glob as _glob
common.strip_review_banners(OUT)
common.label_facilitator_notes(OUT)
# [^source-id] is reviewer bookkeeping, not learner text. Pass the real ids so a
# regex sample or array index that looks like an anchor is left alone.
common.strip_claim_anchors(OUT, [s.get("id") for s in _canonical_evidence.get("sources", [])])
common.apply_contrast_fix(
    _glob.glob(OUT+"/content/*.md")+_glob.glob(OUT+"/tools/*.html")+[OUT+"/index.html"]
)
_QV=common.quiz_cache_bust(OUT+"/tools/quizzes.json")   # content-hash cache-bust (reproducible)
common.apply_full_page_pass(OUT, cache_bust=_QV, inject_analytics=_ANALYTICS_MS3,
                            inject_outcomes=_OUTCOMES)
for _frontdoor_destination in (OUT+"/index.html", OUT+"/tools/rotation-curator.html"):
    frontdoor_catalog.assert_catalog_resolver_injected(_frontdoor_destination, _rotation_projection["revision"])

# The governed shell itself is a required risk-work surface because it renders the Safety Kit.
# Expand only after shared snippets: a marker introduced by a snippet must participate in the
# exactly-one count rather than arriving after an apparently clean early check. Unlike optional
# tool/page loops, zero or duplicate shell markers are both fatal; resident inherits this checked
# artifact and receives its own final-marker postcondition below.
_crisis.inject_required_html_file(OUT+"/index.html", _crisis_data, "Front Door shell index")
print("crisis block injected: shell index")

# Icon sprite (C1, icons & wayfinding): the vendored Lucide subset as one hidden <symbol> sprite,
# so fdIcon()'s <use href="#ic-NAME"> resolves. Verified replacement of the one marker comment;
# hidden, 0x0, aria-hidden, and referenced by nothing yet, so it changes no rendered pixel. The
# resident build inherits it with this index; common.assert_page_contract requires exactly one.
import icon_sprite as _icon_sprite
print("icon sprite injected: shell index, %d glyph(s)"%_icon_sprite.inject_sprite_file(OUT+"/index.html"))


open(OUT+"/favicon.svg","w",encoding="utf-8").write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#1f6f5f"/><text x="32" y="45" font-family="Georgia,serif" font-size="40" fill="#fff" text-anchor="middle">\u03c8</text></svg>')
# Nothing here is for search engines. The calendar is the one exception: Google Calendar asks robots.txt
# before it fetches a calendar someone subscribed to.
open(OUT+"/robots.txt","w",encoding="utf-8").write("User-agent: *\nAllow: /%s\nDisallow: /\n"%_patient_calendar.NAME)
# Link-preview card, home-screen icon and web manifest (share_assets.py). After the favicon so
# the whole "what does this site look like from outside" surface is written in one place.
import share_assets as _share_assets
print("share assets: %d file(s) + share block in the shell index (ms3)"%_share_assets.install(OUT,"ms3"))
open(OUT+"/404.html","w",encoding="utf-8").write('<!doctype html><meta charset="utf-8"><title>Not found</title><meta name="robots" content="noindex,nofollow"><style>body{font-family:system-ui,sans-serif;background:#f4f8f7;color:#14211e;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}a{color:#17574a}</style><div><h1>Page not found</h1><p><a href="/">Return to the clerkship hub</a></p></div>')
open(OUT+"/_headers","w",encoding="utf-8").write("/*\n  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: geolocation=(), camera=(), microphone=(self)\n  Content-Security-Policy: default-src 'self'; img-src 'self' data:; media-src 'self' blob: https://sp-interview-proxy.netlify.app https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' https://sp-interview-proxy.netlify.app https://clerkship-metrics.netlify.app https://clerkship-faculty-attest.netlify.app; frame-src 'self'; frame-ancestors 'self' https://clerkship-faculty-attest.netlify.app\n/*.html\n  Cache-Control: public, max-age=0, must-revalidate\n/content/*\n  Cache-Control: public, max-age=0, must-revalidate\n/audio/*\n  Cache-Control: public, max-age=604800\n/audio_oe/*\n  Cache-Control: public, max-age=604800\n/media/*\n  Cache-Control: public, max-age=604800\n/tools/quizzes.json\n  Cache-Control: public, max-age=86400\n/search-index.json\n  Cache-Control: public, max-age=86400\n/evidence_registry.json\n  Cache-Control: public, max-age=0, must-revalidate\n/tool_registry.json\n  Cache-Control: public, max-age=0, must-revalidate\n/tool-governance.json\n  Cache-Control: public, max-age=0, must-revalidate\n/communication_cases.json\n  Cache-Control: public, max-age=0, must-revalidate\n/reasoning_cases.json\n  Cache-Control: public, max-age=0, must-revalidate\n/family_systems_scenarios.json\n  Cache-Control: public, max-age=0, must-revalidate\n/governance.json\n  Cache-Control: public, max-age=0, must-revalidate\n/favicon.svg\n  Cache-Control: public, max-age=604800\n/sw.js\n  Cache-Control: public, max-age=0, must-revalidate\n/patient-of-the-day.ics\n  Content-Type: text/calendar; charset=utf-8\n  Cache-Control: public, max-age=3600\n")

# Deploy-preview only (#430): Netlify injects /.netlify/scripts/cdp into preview HTML, whose
# drawer frames https://app.netlify.com/ and trips the frame-src above. The literal written
# just now stays the production payload verbatim (it is regex-pinned by
# tests/faculty-console-handler.test.mjs); this re-reads the written file and widens frame-src
# ONLY when CONTEXT=deploy-preview. Production and branch-deploy stay byte-identical.
common.apply_preview_headers(OUT, label="ms3")

print("polish pass: banners stripped, contrast darkened, <main>+favicon on tools, robots/404/_headers written")


# ---------- MEDIA GUARD: drop <video> embeds whose asset was never exported ----------
# Keeps per-week / per-tool embeds from shipping as broken players when only the reels exist.
# A landmark recording held back above gives way to the paper's recording in Dr. Moss's voice, when
# it has one, and otherwise to a line of text where its player was.
from media_guard import note_held_audio, play_voiced_papers, strip_missing_media
play_voiced_papers(OUT, _narration_index.papers(LIB), _held_audio)
note_held_audio(OUT, _held_audio)
strip_missing_media(OUT)

common.build_search_index(nav, OUT, label="ms3",
                          reachable_refs=frontdoor_catalog.reachable_refs(_fd_payload))

# Final shell postcondition after every MS3 index transform and before page/static QA.
_crisis.assert_no_html_marker_file(OUT+"/index.html", "final Front Door shell index")

# Postcondition gate (architecture review rec 1.3): prove every shipped page actually
# received the chrome/dark transforms rather than silently missing them.
common.assert_page_contract(OUT, label="ms3")

# Usage analytics fail-closed postcondition. This build is always a fresh
# rmtree+rebuild (no copytree inheritance like resident_section.py has), so
# this should hold trivially -- but it is the cheap, direct check that a
# disabled build actually shipped nothing, rather than trusting the gate
# above never to have an unnoticed second injection path.
if not _ANALYTICS_MS3:
    _analytics_leaked = []
    if os.path.exists(OUT + "/analytics.js"):
        _analytics_leaked.append("analytics.js")
    for _dirpath, _dirnames, _filenames in os.walk(OUT):
        for _fname in _filenames:
            if not _fname.endswith(".html"):
                continue
            _fp = os.path.join(_dirpath, _fname)
            if "CW_SITE" in open(_fp, encoding="utf-8").read():
                _analytics_leaked.append(os.path.relpath(_fp, OUT))
    if _analytics_leaked:
        raise SystemExit(
            "usage analytics: disabled for ms3 (CLERKSHIP_ANALYTICS=%s) but "
            "still present: %s" % (common.analytics_mode(), ", ".join(sorted(_analytics_leaked)))
        )

# Outcome-counter fail-closed postcondition: an off build carries no CW_OUTCOMES stamp
# anywhere. The resident build is a copy of this tree, so this also covers it.
if not _OUTCOMES:
    _outcomes_leaked = common.outcomes_flag_leaks(OUT)
    if _outcomes_leaked:
        raise SystemExit(
            "outcome counters: CLERKSHIP_OUTCOMES=%s but the CW_OUTCOMES stamp is present: %s"
            % (common.outcomes_mode(), ", ".join(_outcomes_leaked))
        )

# ---------- SURFACE GOVERNANCE: direct-tool status + public artifact ----------
# After every tool-HTML-mutating pass (polish, crisis block, media guard) so the
# injected status block is the last thing written into each tool's markup.
# apply_tool_status() fails closed on any "tool"-kind entry: it's called with the
# document built from THIS site's OWN nav (above), so it only ever expects tool
# files this same build actually ships.
apply_tool_status(Path(OUT) / "tools", _surface_governance)
write_site_document(Path(OUT) / "governance.json", _surface_governance)
print("surface governance: emitted", len(_surface_governance["items"]), "items (ms3)")

# ---------- TOOL GOVERNANCE ----------
# Source hashes remain over canonical source files; this final comparison proves the emitted
# inventory exactly covers the completed built tools directory before publishing the artifact.
try:
    _governance, _governance_warnings = build_governance_document(
        Path(LIB), "ms3", revision=_core_revision, enforce_expected_count=True
    )
    validate_built_tool_inventory(_governance, Path(OUT) / "tools", site="ms3")
    write_atomic_json(Path(OUT) / "tool-governance.json", _governance)
except GovernanceError as error:
    raise SystemExit(f"tool governance INVALID — {error}") from error
for _warning in _governance_warnings:
    print(_warning)
print("tool governance: emitted", len(_governance["items"]), "items")

# ---------- RELEASED CONCEPTS ----------
# Recompute from this build's post-overlay effective ledger, including in the
# resident build: the copied MS3 feed and digest are never release authority.
_concept_raw = concept_cards.feed_bytes(Path(LIB), "ms3")
(Path(OUT) / "tools" / "concepts.json").write_bytes(_concept_raw)
common.inject_concept_digest(Path(OUT), hashlib.sha256(_concept_raw).hexdigest())
common.inject_review_qb_inventory(
    Path(OUT), json.loads((Path(OUT) / "question_bank.json").read_text(encoding="utf-8"))["items"]
)

# One explicitly paired, source-backed evidence bridge. The output is small,
# plain JSON; review.html never derives study claims from quiz feedback.
(Path(OUT) / "tools" / "review_companions.json").write_bytes(
    review_companions.feed_bytes(Path(LIB), "ms3")
)
common.inject_review_source_digests(Path(OUT))

# ---------- SLIM SHELL ----------
common.slim_shell(OUT)

# ---------- SERVICE WORKER ----------
# Last artifact step: the precache manifest must reflect the completed,
# published-artifact file tree, not an intermediate one.
common.emit_service_worker(OUT)
try:
    welcome_compass.assert_ms3_output(OUT, _compass_cards, _safety_text)
except welcome_compass.CompassContractError as _compass_error:
    print("BUILD ABORTED — MS3 Compass output:", _compass_error)
    raise SystemExit(1)
