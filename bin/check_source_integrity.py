#!/usr/bin/env python3
"""Every registry source, and every other paper cited by DOI or PMID on a shipped page, is checked for a retraction, erratum, expression of concern or update that the registry does not yet record.

WHY. `evidence_registry.json` carries `governance.correctionStatus` (none-known /
corrected / expression-of-concern / retracted) and `governance.supersededBy` on every
source, and nothing has ever verified either field against the world. Measured
2026-09-18 on main: 109 sources, 91 with a PMID or DOI, 105 `none-known`, 2 `corrected`,
0 `supersededBy`. The 8 sources under guideline surveillance are watched for page
changes; the other 101 — 46 systematic reviews and 27 primary studies among them — are
watched for nothing. A retracted paper licensing a claim in `evidence_annotations.json`
would pass every gate in this repo, because every gate checks the claim against the
paper's own words and none checks whether the paper still stands.

WHAT IT CHECKS. For each source with a PMID: PubMed's `CommentsCorrectionsList`
(`RetractionIn`, `ExpressionOfConcernIn`, `ErratumIn`, `UpdateIn`, `RepublishedIn`) and
the `Retracted Publication` publication type. For each source with a DOI: Crossref's
`updated-by` relation (retraction, correction, expression of concern, new version). The
two are independent opinions; either one raises a finding. A finding is raised only when
the world says MORE than the registry records — a source already marked `retracted`
whose PubMed record says retracted is `recorded`, not a finding.

THE CITED HALF (2026-12-29). The registry is not the reading list: an audit that day found 633
papers cited by DOI or PMID on shipped pages and 435 of them outside the registry, so a
retraction of any of those would have gone unreported. The same two questions are now asked
about every DOI and PMID in the text of every file `shipped_pages.json` names (source and
extraSources) that the registry half does not already ask about. Three things differ:
  - Crossref is asked CROSSREF_BATCH papers per request, not one, because one-by-one requests
    for the whole set drew HTTP 429s; a DOI the batch answer omits is then asked by itself,
    so an alias or an unknown DOI is resolved and never dropped;
  - each run also asks about one paper known to be retracted (CONTROL_DOI / CONTROL_PMID).
    If either service stops reporting that retraction the run is exit 2: "0 retractions"
    means something only from a check that can still see one;
  - these papers license no stored claim, so a retraction is P1 here. The weekly job raises
    it to P0 when a page under 04_Acute_and_Safety/ cites the paper.
A link to PubMed Central counts as a citation of that paper's PMID. A paper cited with none of
the three cannot be watched, and is not counted here.

SEVERITY. P0 a retraction of a source that licenses at least one stored claim; P1 any
other retraction, an expression of concern, an erratum on a licensing source, or an
identifier PubMed answers "no such record" to; P2 an erratum on a non-licensing source,
or an update / republication / new version (the shape a Cochrane update takes — a
supersession signal, not a defect). Severity is data for triage; this tool never edits
the registry, the ledger, or any page. Recording a correction is a faculty decision.

WHAT IT DELIBERATELY DOES NOT DO. It does not classify a source as primary / secondary /
viewpoint (that judgment failed in August 2026 and no metadata check makes it). It does
not use Retraction Watch (licensing varies; PubMed lags it by weeks, and that lag is
accepted). It does not treat a DOI Crossref has never heard of as a defect — DataCite
DOIs exist — it lists them as `doi-not-in-crossref`, informational.

COVERAGE. The verdict is printed with what was examined: sources declared, sources with
an identifier, sources answered by PubMed, sources answered by Crossref, and the
identifier-less sources listed by id. A transport failure on any batch is exit 2, never
a clean pass over fewer sources than declared — a 404 from a .gov host on a datacenter
runner is a bot-block, not a finding (see `bin/verify_findings_offrunner.py`), and NCBI
answers a 429 to an unthrottled client.

MODES
  (default)        query PubMed and Crossref for every identified source and every other cited
                   paper; exit 1 on findings
  --json           same, as machine-readable JSON on stdout
  --out FILE       also write the JSON report to FILE (for the surveillance inbox)
  --ids a,b,c      restrict to those registry ids (quick recheck of one finding)
  --registry-only  skip the papers cited on shipped pages (--ids implies it)
  --pubmed-only    skip Crossref (halves the requests; Crossref is the second opinion)
  --self-test      prove each classification can fire and stays silent on the good case,
                   and that a transport failure is exit 2 rather than a pass

EXIT CODES. 0 clean over every declared identified source, 1 at least one finding, 2 the
checker could not determine (registry unreadable, transport failure, or fewer sources
answered than asked). There is no exit code that means "did not look".

Set NCBI_API_KEY in the environment to lift NCBI's rate limit from 3 to 10 requests per
second; the tool throttles either way. The key travels as a query parameter because that
is the only place NCBI reads it; it is a low-privilege key and must still never be
committed.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / "evidence_registry.json"
ANNOTATIONS = ROOT / "evidence_annotations.json"

# What ships is one derived file, read through its own loader (ADR-002): it raises on a
# malformed entry, where a private parser would quietly return a shorter list.
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation" / "site_build"))
import shipped_pages  # noqa: E402

UA = "clerkship-source-integrity/1.0 (+https://github.com/jmoss333/psychiatry-clerkship; education)"
EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"
ESEARCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
CROSSREF = "https://api.crossref.org/works/"
CROSSREF_LIST = "https://api.crossref.org/works"
TIMEOUT_S = 20
PUBMED_BATCH = 50
PUBMED_THROTTLE_S = 0.4
PUBMED_SEARCH_BATCH = 25
CROSSREF_THROTTLE_S = 0.25
CROSSREF_BATCH = 25
CROSSREF_LIST_THROTTLE_S = 1.5   # Crossref allows one list request a second
CROSSREF_CITED_RETRIES = 4       # it 429s about one request in ten from a shared address
RETRIES = 2

# Wakefield 1998, retracted by The Lancet in 2010. The positive control for the cited half.
CONTROL_DOI = "10.1016/s0140-6736(97)11096-0"
CONTROL_PMID = "9500320"

# Everything the world can say, ranked. A finding fires when the found rank exceeds the
# recorded rank; the registry's own vocabulary is the right-hand column.
KIND_RANK = {"none": 0, "updated": 1, "erratum": 2, "expression-of-concern": 3, "retracted": 4}
RECORDED_RANK = {"none-known": 0, "corrected": 2, "expression-of-concern": 3, "retracted": 4}

PUBMED_REFTYPES = {
    "RetractionIn": "retracted",
    "ExpressionOfConcernIn": "expression-of-concern",
    "ErratumIn": "erratum",
    "UpdateIn": "updated",
    "RepublishedIn": "updated",
}
CROSSREF_UPDATE_TYPES = {
    "retraction": "retracted",
    "partial_retraction": "retracted",
    "removal": "retracted",
    "withdrawal": "retracted",
    "expression_of_concern": "expression-of-concern",
    "correction": "erratum",
    "corrigendum": "erratum",
    "erratum": "erratum",
    "new_version": "updated",
    "new_edition": "updated",
    "addendum": "updated",
    "clarification": "updated",
}


class IntegrityError(RuntimeError):
    """The checker could not determine the answer. Never a pass."""


# ---------------------------------------------------------------------------------------
# Pure logic. Everything in this section takes plain data so --self-test can drive it with
# no network. The collectors further down are the only code that touches the outside world.
# ---------------------------------------------------------------------------------------

def load_registry(path: Path = REGISTRY) -> list[dict]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise IntegrityError(f"cannot read registry {path}: {exc}") from exc
    sources = data.get("sources") if isinstance(data, dict) else None
    if not isinstance(sources, list):
        raise IntegrityError(f"{path} has no sources[] list")
    return sources


def licensing_ids(path: Path = ANNOTATIONS) -> set[str]:
    """Source ids that license at least one stored claim. A missing ledger is an error,
    not an empty set — 'nothing licenses anything' would demote every retraction to P1."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise IntegrityError(f"cannot read annotations {path}: {exc}") from exc
    out = set()
    for ann in data.get("annotations", []):
        if ann.get("sourceId") and ann.get("claims"):
            out.add(ann["sourceId"])
    return out


def identifiers(source: dict) -> tuple[str, str]:
    cit = source.get("citation") or {}
    pmid = str(cit.get("pmid") or "").strip()
    doi = str(cit.get("doi") or "").strip()
    if pmid and not pmid.isdigit():
        pmid = ""
    if doi and not doi.lower().startswith("10."):
        doi = ""
    return pmid, doi.lower()


CITED_DOI_RE = re.compile(r"\b10\.\d{4,9}/[^\s\"'<>\\|`]+", re.I)
CITED_PMID_RE = re.compile(r"\bPMID:?\s*\]?\(?\s*(\d{4,9})\b"
                           r"|\b(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov/pubmed)/(\d{4,9})\b", re.I)
CITED_PMCID_RE = re.compile(r"\bPMC\d{4,9}\b", re.I)


def clean_doi(raw: str) -> str:
    """The DOI inside a match from page text: lower-cased, without the markup or punctuation
    that followed it. A closing bracket is kept when the DOI opened it (the Lancet's do)."""
    doi = raw.split("](")[0].replace("&amp;", "&")
    while True:
        cut = doi.rstrip(".,;:*_]}")
        if cut.endswith(")") and cut.count("(") < cut.count(")"):
            cut = cut[:-1]
        if cut == doi:
            break
        doi = cut
    return re.sub(r"/(?:full|abstract|pdf)$", "", doi.lower())


def cited_identifiers(root: Path = ROOT) -> tuple[dict, dict, int]:
    """Every DOI, PMID and PMCID in the text of every shipped file.

    Returns ({(kind, id): {file, ...}}, {doi: pmid}, files read). A DOI and a PMID are paired
    as one paper only where some line carries exactly one of each and no other line pairs that
    DOI differently; an unpaired identifier is asked about by itself, never dropped."""
    try:
        pages = shipped_pages.load_shipped_pages(root)["pages"]
    except shipped_pages.ShippedPagesError as exc:
        raise IntegrityError(f"cannot tell what ships: {exc}") from exc
    files = sorted({f for p in pages for f in [p.get("source"), *(p.get("extraSources") or [])] if f})
    found: dict[tuple[str, str], set[str]] = {}
    pairs: dict[str, set[str]] = {}
    for rel in files:
        try:
            text = (Path(root) / rel).read_text(encoding="utf-8")
        except (OSError, ValueError) as exc:
            raise IntegrityError(f"cannot read shipped file {rel}: {exc}") from exc
        for line in text.splitlines():
            dois = {clean_doi(m) for m in CITED_DOI_RE.findall(line)}
            pmids = {a or b for a, b in CITED_PMID_RE.findall(line)}
            pmcids = {m.upper() for m in CITED_PMCID_RE.findall(line)}
            for kind, idents in (("doi", dois), ("pmid", pmids), ("pmcid", pmcids)):
                for ident in idents:
                    found.setdefault((kind, ident), set()).add(rel)
            if len(dois) == 1 and len(pmids) == 1:
                pairs.setdefault(next(iter(dois)), set()).update(pmids)
    if not found:
        raise IntegrityError(f"no DOI or PMID found in {len(files)} shipped file(s)")
    return found, {d: next(iter(p)) for d, p in pairs.items() if len(p) == 1}, len(files)


def cited_sources(found: dict, pairs: dict, registry: list[dict]) -> tuple[list[dict], dict]:
    """The cited papers the registry half does not ask about, shaped like registry sources so
    examine() can take them, and {id: [files that cite it]}. The test is per identifier: a
    paper the registry knows only by DOI still has its cited PMID put to PubMed."""
    asked = set()
    for source in registry:
        pmid, doi = identifiers(source)
        asked |= {("pmid", pmid), ("doi", doi)}
    left = {key for key in found if key not in asked}
    sources, cited_in = [], {}
    for kind, ident in sorted(left):  # "doi" sorts before "pmid", so a pair is claimed first
        if (kind, ident) not in left:
            continue
        pair = ("pmid", pairs[ident]) if kind == "doi" and ident in pairs else None
        pair = pair if pair in left else None
        left -= {pair}
        sid = f"{kind}:{ident}"
        citation = {kind: ident, **({"pmid": pair[1]} if pair else {})}
        sources.append({"id": sid, "citation": citation})
        cited_in[sid] = sorted(found[(kind, ident)] | (found[pair] if pair else set()))
    return sources, cited_in


def parse_pubmed_xml(text: str) -> dict[str, dict]:
    """PMID -> {pubTypes, corrections: [{kind, refType, refSource, pmid}], doi and pmc if any}. Only the
    RefTypes in PUBMED_REFTYPES are kept; CommentIn/CommentOn are conversation, not status."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise IntegrityError(f"PubMed returned unparseable XML: {exc}") from exc
    out: dict[str, dict] = {}
    # A journal article and an NCBI Bookshelf record (a StatPearls chapter, a SAMHSA TIP) come
    # back in the same set under different roots. Reading only <PubmedArticle> made every book
    # PMID look unknown to PubMed and filed a false P1 "pmid-unresolved" (#878, #879).
    records = [(art.find("MedlineCitation"), "Article/PublicationTypeList/PublicationType",
                art.findall("PubmedData/ArticleIdList/ArticleId"))
               for art in root.iter("PubmedArticle")]
    records += [(art.find("BookDocument"), "PublicationType",
                 art.findall("BookDocument/ArticleIdList/ArticleId"))
                for art in root.iter("PubmedBookArticle")]
    for doc, pub_type_path, article_ids in records:
        if doc is None:
            continue
        pmid = (doc.findtext("PMID") or "").strip()
        if not pmid:
            continue
        pub_types = [p.text or "" for p in doc.findall(pub_type_path)]
        corrections = []
        for cc in doc.findall("CommentsCorrectionsList/CommentsCorrections"):
            kind = PUBMED_REFTYPES.get(cc.get("RefType", ""))
            if kind:
                corrections.append({
                    "kind": kind,
                    "refType": cc.get("RefType"),
                    "refSource": (cc.findtext("RefSource") or "").strip(),
                    "pmid": (cc.findtext("PMID") or "").strip(),
                })
        if "Retracted Publication" in pub_types and not any(c["kind"] == "retracted" for c in corrections):
            corrections.append({"kind": "retracted", "refType": "PublicationType", "refSource": "Retracted Publication", "pmid": ""})
        out[pmid] = {"pubTypes": pub_types, "corrections": corrections}
        for article_id in article_ids:
            if article_id.get("IdType") in ("doi", "pmc") and article_id.text:
                out[pmid][article_id.get("IdType")] = article_id.text.strip().lower()
    return out


def parse_crossref(message: dict) -> list[dict]:
    """Crossref work message -> [{kind, type, doi, updated}].

    DIRECTION MATTERS. `updated-by` lists the works that supersede or correct THIS one —
    that is the signal. `update-to` lists the works this one supersedes — reading it would
    flag every current Cochrane edition as superseded by its own predecessor, which is
    exactly what the first live run did on 2026-09-18 (five false P2s)."""
    out = []
    for upd in message.get("updated-by") or []:
        kind = CROSSREF_UPDATE_TYPES.get(str(upd.get("type", "")).lower())
        if kind:
            when = upd.get("updated") or {}
            out.append({
                "kind": kind,
                "type": upd.get("type"),
                "doi": upd.get("DOI", ""),
                "updated": (when.get("date-time") or "")[:10],
            })
    return out


def severity(kind: str, licenses_claims: bool) -> str:
    if kind == "retracted":
        return "P0" if licenses_claims else "P1"
    if kind == "expression-of-concern":
        return "P1"
    if kind == "erratum":
        return "P1" if licenses_claims else "P2"
    return "P2"  # updated / republished / new version — a supersession signal


def classify_source(source: dict, pubmed: dict | None, crossref: list[dict] | None,
                    licensing: set[str], pubmed_answered: bool) -> dict:
    """One source in, one row out. `pubmed` is the parsed record or None when PubMed
    answered the batch but had no record for this PMID; `pubmed_answered` says whether the
    PMID was asked at all. `crossref` is the parsed update list, or None when not asked."""
    sid = source.get("id", "?")
    pmid, doi = identifiers(source)
    gov = source.get("governance") or {}
    recorded = gov.get("correctionStatus", "none-known")
    recorded_rank = RECORDED_RANK.get(recorded, 0)
    superseded = bool(gov.get("supersededBy"))
    licenses = sid in licensing

    signals: list[dict] = []
    if pubmed:
        for c in pubmed["corrections"]:
            signals.append({"via": "pubmed", **c})
    for c in crossref or []:
        signals.append({"via": "crossref", **c})

    findings: list[dict] = []
    recorded_signals: list[dict] = []
    for sig in signals:
        kind = sig["kind"]
        if kind == "updated":
            if superseded:
                recorded_signals.append(sig)
            else:
                findings.append({"kind": kind, "severity": severity(kind, licenses), "signal": sig})
        elif KIND_RANK[kind] > recorded_rank:
            findings.append({"kind": kind, "severity": severity(kind, licenses), "signal": sig})
        else:
            recorded_signals.append(sig)

    if pmid and pubmed_answered and pubmed is None:
        findings.append({
            "kind": "pmid-unresolved",
            "severity": "P1",
            "signal": {"via": "pubmed", "refSource": f"PubMed returned no record for PMID {pmid}"},
        })

    # Keep the worst first so triage reads top-down.
    order = {"P0": 0, "P1": 1, "P2": 2}
    findings.sort(key=lambda f: order[f["severity"]])
    return {
        "id": sid,
        "pmid": pmid,
        "doi": doi,
        "licensesClaims": licenses,
        "recordedCorrectionStatus": recorded,
        "supersededBy": gov.get("supersededBy") or [],
        "findings": findings,
        "recordedSignals": recorded_signals,
        "worst": findings[0]["severity"] if findings else None,
    }


def summarize(rows: list[dict], declared: int, identified: int, pubmed_examined: int,
              crossref_examined: int, unverifiable: list[str], crossref_unknown: list[str]) -> dict:
    counts = {"P0": 0, "P1": 0, "P2": 0}
    for r in rows:
        for f in r["findings"]:
            counts[f["severity"]] += 1
    return {
        "schemaVersion": 1,
        "checkedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "sourcesDeclared": declared,
        "sourcesIdentified": identified,
        "pubmedExamined": pubmed_examined,
        "crossrefExamined": crossref_examined,
        "unverifiableById": sorted(unverifiable),
        "doiNotInCrossref": sorted(crossref_unknown),
        "findingCounts": counts,
        "sourcesWithFindings": sum(1 for r in rows if r["findings"]),
        "rows": rows,
    }


def _finding_lines(flagged: list[dict]) -> list[str]:
    lines = []
    for r in sorted(flagged, key=lambda r: r["worst"]):
        for f in r["findings"]:
            sig = f["signal"]
            where = sig.get("refSource") or sig.get("doi") or sig.get("type") or ""
            lines.append("  %s  %-28s %-22s via %-8s %s%s" % (
                f["severity"], r["id"], f["kind"], sig.get("via", "?"), where[:70],
                "  [licenses claims]" if r["licensesClaims"] else ""))
    return lines


def render_cited(summary: dict) -> str:
    flagged = [r for r in summary["rows"] if r["findings"]]
    c = summary["findingCounts"]
    lines = [
        "cited papers: %d shipped file(s) read, %d DOI(s) and PMID(s) found, %d of them covered by "
        "the registry; %d other paper(s), %d answered by PubMed, %d answered by Crossref"
        % (summary["filesRead"], summary["identifiersFound"], summary["identifiersInRegistry"],
           summary["sourcesDeclared"], summary["pubmedExamined"], summary["crossrefExamined"])
    ]
    if summary["doiNotInCrossref"]:
        lines.append("  doi not in crossref (informational): " + ", ".join(summary["doiNotInCrossref"]))
    if summary["pmcNotInPubmed"]:
        lines.append("  linked through PMC but not in PubMed, NOT checked: " + ", ".join(summary["pmcNotInPubmed"]))
    lines += _finding_lines(flagged)
    lines.append("cited papers: %s — P0 %d · P1 %d · P2 %d" % (
        "%d finding(s) across %d paper(s)" % (sum(c.values()), len(flagged)) if flagged else "clean",
        c["P0"], c["P1"], c["P2"]))
    return "\n".join(lines)


def render(summary: dict) -> str:
    lines = [
        "source integrity: %d source(s) declared, %d with a PMID or DOI, %d answered by PubMed, "
        "%d answered by Crossref, %d unverifiable by id"
        % (summary["sourcesDeclared"], summary["sourcesIdentified"], summary["pubmedExamined"],
           summary["crossrefExamined"], len(summary["unverifiableById"]))
    ]
    if summary["unverifiableById"]:
        lines.append("  unverifiable by id (no PMID, no DOI): " + ", ".join(summary["unverifiableById"]))
    if summary["doiNotInCrossref"]:
        lines.append("  doi not in crossref (informational): " + ", ".join(summary["doiNotInCrossref"]))
    flagged = [r for r in summary["rows"] if r["findings"]]
    lines += _finding_lines(flagged)
    c = summary["findingCounts"]
    if flagged:
        lines.append("source integrity: %d finding(s) across %d source(s) — P0 %d · P1 %d · P2 %d"
                     % (sum(c.values()), len(flagged), c["P0"], c["P1"], c["P2"]))
    else:
        lines.append("source integrity: clean (%d source(s) examined via PubMed, %d via Crossref)"
                     % (summary["pubmedExamined"], summary["crossrefExamined"]))
    return "\n".join(lines)


# ---------------------------------------------------------------------------------------
# Collectors — the only code that touches the network. Replaced wholesale by the self-test.
# ---------------------------------------------------------------------------------------

def _get(url: str, retries: int = RETRIES) -> tuple[int, bytes]:
    """GET with the house timeout and bounded retries on 429/5xx. Returns (status, body).
    A 404 is returned, not raised — the caller decides what a 404 means for its host."""
    last: Exception | None = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, method="GET")
        req.add_header("User-Agent", UA)
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return 404, b""
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(1.5 * (attempt + 1))
                last = exc
                continue
            raise IntegrityError(f"HTTP {exc.code} from {url.split('?')[0]}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            text = str(getattr(exc, "reason", exc))
            if "Tunnel connection failed" in text or "CONNECT" in text:
                raise IntegrityError("egress proxy denied the CONNECT tunnel to %s — reachability, not a finding"
                                     % urllib.parse.urlsplit(url).hostname) from exc
            last = exc
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))
                continue
    raise IntegrityError(f"transport failure for {url.split('?')[0]}: {last}")


def fetch_pubmed(pmids: list[str]) -> dict[str, dict]:
    """Batched efetch. Every batch must answer or the whole run is undeterminable."""
    out: dict[str, dict] = {}
    key = os.environ.get("NCBI_API_KEY", "").strip()
    for i in range(0, len(pmids), PUBMED_BATCH):
        batch = pmids[i:i + PUBMED_BATCH]
        params = {"db": "pubmed", "id": ",".join(batch), "retmode": "xml", "tool": "clerkship-source-integrity"}
        if key:
            params["api_key"] = key
        status, body = _get(EUTILS + "?" + urllib.parse.urlencode(params))
        if status != 200:
            raise IntegrityError(f"PubMed efetch answered HTTP {status}")
        out.update(parse_pubmed_xml(body.decode("utf-8", errors="replace")))
        time.sleep(PUBMED_THROTTLE_S)
    return out


def search_pubmed(idents: list[str]) -> list[str]:
    """PMIDs PubMed offers for these DOIs or PMCIDs. Candidates only: the caller keeps one when
    the record itself carries the identifier."""
    out: list[str] = []
    key = os.environ.get("NCBI_API_KEY", "").strip()
    for i in range(0, len(idents), PUBMED_SEARCH_BATCH):
        term = " OR ".join(f'"{x}"[AID]' for x in idents[i:i + PUBMED_SEARCH_BATCH])
        params = {"db": "pubmed", "term": term, "retmode": "json", "retmax": 200,
                  "tool": "clerkship-source-integrity"}
        if key:
            params["api_key"] = key
        status, body = _get(ESEARCH + "?" + urllib.parse.urlencode(params))
        try:
            if status != 200:
                raise ValueError(f"HTTP {status}")
            out += json.loads(body.decode("utf-8", errors="replace"))["esearchresult"]["idlist"]
        except (ValueError, KeyError, TypeError) as exc:
            raise IntegrityError(f"PubMed esearch returned an unexpected answer: {exc}") from exc
        time.sleep(PUBMED_THROTTLE_S)
    return out


def fetch_crossref(doi: str, retries: int = RETRIES) -> list[dict] | None:
    """Update list for one DOI, or None when Crossref does not know the DOI (404)."""
    status, body = _get(CROSSREF + urllib.parse.quote(doi, safe=""), retries=retries)
    time.sleep(CROSSREF_THROTTLE_S)
    if status == 404:
        return None
    if status != 200:
        raise IntegrityError(f"Crossref answered HTTP {status} for {doi}")
    try:
        message = json.loads(body.decode("utf-8", errors="replace")).get("message") or {}
    except ValueError as exc:
        raise IntegrityError(f"Crossref returned unparseable JSON for {doi}") from exc
    return parse_crossref(message)


def fetch_crossref_many(dois: list[str]) -> dict[str, list[dict] | None]:
    """{doi: update list, or None when Crossref does not know it} for every DOI asked about."""
    out: dict[str, list[dict] | None] = {}
    batchable = [d for d in dois if "," not in d]  # a comma would end the filter early
    for i in range(0, len(batchable), CROSSREF_BATCH):
        batch = set(batchable[i:i + CROSSREF_BATCH])
        status, body = _get(CROSSREF_LIST + "?" + urllib.parse.urlencode({
            "filter": ",".join("doi:" + d for d in sorted(batch)),
            "select": "DOI,updated-by", "rows": CROSSREF_BATCH}), retries=CROSSREF_CITED_RETRIES)
        time.sleep(CROSSREF_LIST_THROTTLE_S)
        if status != 200:
            raise IntegrityError(f"Crossref list answered HTTP {status}")
        try:
            items = json.loads(body.decode("utf-8", errors="replace"))["message"]["items"]
        except (ValueError, KeyError, TypeError) as exc:
            raise IntegrityError(f"Crossref list returned an unexpected body: {exc}") from exc
        for item in items:
            doi = str(item.get("DOI", "")).lower()
            if doi in batch:
                out[doi] = parse_crossref(item)
    for doi in dois:  # an alias, an unknown DOI, or a comma: ask for that one record
        if doi not in out:
            out[doi] = fetch_crossref(doi, retries=CROSSREF_CITED_RETRIES)
    return out


def examine_cited(registry: list[dict], *, root: Path = ROOT, pubmed_only: bool = False,
                  pubmed_search=None, pubmed_fetch=None, crossref_fetch_many=None) -> dict:
    """examine() over the cited papers the registry half does not cover. `registry` must be
    the whole registry, or its own papers would be asked about twice."""
    pubmed_search = pubmed_search or search_pubmed
    pubmed_fetch = pubmed_fetch or fetch_pubmed
    crossref_fetch_many = crossref_fetch_many or fetch_crossref_many
    found, pairs, files_read = cited_identifiers(root)
    # A PubMed Central link names a paper by a third id: read it as that paper's PMID.
    pmc_links = {ident: found.pop((kind, ident)) for kind, ident in list(found) if kind == "pmcid"}
    for pmid, record in pubmed_fetch(sorted(set(pubmed_search(sorted(pmc_links))))).items():
        found.setdefault(("pmid", pmid), set()).update(pmc_links.pop(record.get("pmc", "").upper(), ()))
    found = {key: files for key, files in found.items() if files}
    sources, cited_in = cited_sources(found, pairs, registry)
    ids = [identifiers(s) for s in sources]
    dois = sorted({d for _, d in ids if d})
    outside = sum(1 for pair in ids for x in pair if x)

    # Most pages give a DOI alone, so PubMed is searched by DOI for its half of the opinion.
    pmids = {p for p, _ in ids if p} | set(pubmed_search(sorted(d for p, d in ids if not p)))
    records = pubmed_fetch(sorted(pmids | {CONTROL_PMID}))
    seen = {"PubMed": (records.get(CONTROL_PMID) or {}).get("corrections")}
    answers: dict[str, list[dict] | None] = {}
    if not pubmed_only:
        answers = crossref_fetch_many(sorted({*dois, CONTROL_DOI}))
        seen["Crossref"] = answers.get(CONTROL_DOI)
    for service, signals in seen.items():
        if not any(s["kind"] == "retracted" for s in signals or []):
            raise IntegrityError(f"{service} did not report the control retraction "
                                 f"({CONTROL_DOI}, PMID {CONTROL_PMID}); its silence on other papers proves nothing")

    # PubMed's record says which PMID and DOI are one paper: give a DOI its PMID, and fold a
    # PMID cited on its own into that DOI's row, so one retraction is filed once.
    by_id = {s["id"]: s for s in sources}
    for pmid, record in records.items():
        paper = by_id.get("doi:" + record.get("doi", ""))
        if paper is None:
            continue
        if paper["citation"].setdefault("pmid", pmid) == pmid and by_id.pop("pmid:" + pmid, None):
            cited_in[paper["id"]] = sorted({*cited_in[paper["id"]], *cited_in["pmid:" + pmid]})

    summary = examine(list(by_id.values()), set(), pubmed_only=pubmed_only,
                      pubmed_fetch=lambda asked: {p: records[p] for p in asked if p in records},
                      crossref_fetch=lambda doi: answers[doi])
    for row in summary["rows"]:
        row["citedIn"] = cited_in[row["id"]]
    return {**summary, "filesRead": files_read, "identifiersFound": len(found),
            "identifiersInRegistry": len(found) - outside, "pmcNotInPubmed": sorted(pmc_links)}


def examine(sources: list[dict], licensing: set[str], *, pubmed_only: bool,
            pubmed_fetch=None, crossref_fetch=None) -> dict:
    pubmed_fetch = pubmed_fetch or fetch_pubmed
    crossref_fetch = crossref_fetch or fetch_crossref
    declared = len(sources)
    by_pmid: dict[str, list[dict]] = {}
    with_doi: list[tuple[dict, str]] = []
    unverifiable: list[str] = []
    identified = 0
    for s in sources:
        pmid, doi = identifiers(s)
        if not pmid and not doi:
            unverifiable.append(s.get("id", "?"))
            continue
        identified += 1
        if pmid:
            by_pmid.setdefault(pmid, []).append(s)
        if doi:
            with_doi.append((s, doi))

    pubmed_records = pubmed_fetch(sorted(by_pmid)) if by_pmid else {}
    crossref_results: dict[str, list[dict] | None] = {}
    if not pubmed_only:
        for s, doi in with_doi:
            if doi not in crossref_results:
                crossref_results[doi] = crossref_fetch(doi)

    rows = []
    pubmed_examined = 0
    crossref_examined = 0
    crossref_unknown: list[str] = []
    for s in sources:
        pmid, doi = identifiers(s)
        if not pmid and not doi:
            continue
        rec = pubmed_records.get(pmid) if pmid else None
        if pmid:
            pubmed_examined += 1
        cr = None
        if doi and not pubmed_only:
            cr = crossref_results.get(doi)
            if cr is None:
                crossref_unknown.append(s.get("id", "?"))
            else:
                crossref_examined += 1
        rows.append(classify_source(s, rec, cr, licensing, pubmed_answered=bool(pmid)))

    summary = summarize(rows, declared, identified, pubmed_examined, crossref_examined,
                        unverifiable, crossref_unknown)
    # Every declared source is either a row (it had an identifier and was asked) or is named
    # in the unverifiable list. Anything else is a hole, and a hole is not a pass.
    if len(rows) + len(unverifiable) != declared:
        raise IntegrityError("examined %d of %d declared sources" % (len(rows) + len(unverifiable), declared))
    return summary


# ---------------------------------------------------------------------------------------

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--json", action="store_true", help="machine-readable output on stdout")
    ap.add_argument("--out", type=Path, help="also write the JSON report to this file")
    ap.add_argument("--ids", help="comma-separated registry ids to restrict the run to")
    ap.add_argument("--pubmed-only", action="store_true", help="skip the Crossref second opinion")
    ap.add_argument("--registry-only", action="store_true",
                    help="skip the papers cited on shipped pages that the registry does not hold")
    ap.add_argument("--root", type=Path, default=ROOT, help="tree whose shipped pages are read")
    ap.add_argument("--registry", type=Path, default=REGISTRY)
    ap.add_argument("--annotations", type=Path, default=ANNOTATIONS)
    ap.add_argument("--self-test", action="store_true",
                    help="prove each classification can fire, stays silent on the good case, and that a transport failure is exit 2")
    args = ap.parse_args(argv)

    if args.self_test:
        return self_test()

    try:
        sources = load_registry(args.registry)
        licensing = licensing_ids(args.annotations)
        if args.ids:
            wanted = {x.strip() for x in args.ids.split(",") if x.strip()}
            sources = [s for s in sources if s.get("id") in wanted]
            missing = wanted - {s.get("id") for s in sources}
            if missing:
                raise IntegrityError("unknown registry id(s): " + ", ".join(sorted(missing)))
        summary = examine(sources, licensing, pubmed_only=args.pubmed_only)
        cited = None
        if not (args.ids or args.registry_only):
            cited = summary["cited"] = examine_cited(sources, root=args.root, pubmed_only=args.pubmed_only)
    except IntegrityError as exc:
        print(f"source integrity: COULD NOT DETERMINE — {exc}", file=sys.stderr)
        print("Refusing to report clean while examining less than was declared.", file=sys.stderr)
        return 2

    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    if args.json:
        print(json.dumps(summary, indent=2, sort_keys=True))
    else:
        print(render(summary))
        if cited:
            print(render_cited(cited))
    return 1 if summary["sourcesWithFindings"] or (cited and cited["sourcesWithFindings"]) else 0


# ---------------------------------------------------------------------------------------

_RETRACTED_XML = """<?xml version="1.0"?>
<PubmedArticleSet>
 <PubmedArticle><MedlineCitation><PMID>1000001</PMID><Article>
  <PublicationTypeList><PublicationType>Journal Article</PublicationType><PublicationType>Retracted Publication</PublicationType></PublicationTypeList>
  </Article>
  <CommentsCorrectionsList>
   <CommentsCorrections RefType="CommentIn"><RefSource>Lancet. 1998</RefSource><PMID>9</PMID></CommentsCorrections>
   <CommentsCorrections RefType="RetractionIn"><RefSource>Lancet. 2010 Feb 6;375(9713):445</RefSource><PMID>20137807</PMID></CommentsCorrections>
   <CommentsCorrections RefType="ExpressionOfConcernIn"><RefSource>Eur J Gastroenterol Hepatol. 2011</RefSource><PMID>21971344</PMID></CommentsCorrections>
  </CommentsCorrectionsList>
 </MedlineCitation></PubmedArticle>
 <PubmedArticle><MedlineCitation><PMID>1000002</PMID><Article>
  <PublicationTypeList><PublicationType>Journal Article</PublicationType><PublicationType>Meta-Analysis</PublicationType></PublicationTypeList>
  </Article></MedlineCitation></PubmedArticle>
 <PubmedArticle><MedlineCitation><PMID>1000003</PMID><Article>
  <PublicationTypeList><PublicationType>Review</PublicationType></PublicationTypeList></Article>
  <CommentsCorrectionsList>
   <CommentsCorrections RefType="UpdateIn"><RefSource>Cochrane Database Syst Rev. 2024</RefSource><PMID>77</PMID></CommentsCorrections>
   <CommentsCorrections RefType="ErratumIn"><RefSource>Cochrane Database Syst Rev. 2022</RefSource><PMID>78</PMID></CommentsCorrections>
  </CommentsCorrectionsList>
 </MedlineCitation></PubmedArticle>
 <PubmedArticle><MedlineCitation><PMID>1000004</PMID><Article>
  <PublicationTypeList><PublicationType>Journal Article</PublicationType><PublicationType>Retracted Publication</PublicationType></PublicationTypeList>
  </Article></MedlineCitation></PubmedArticle>
 <PubmedBookArticle><BookDocument><PMID>1000005</PMID>
  <ArticleIdList><ArticleId IdType="bookaccession">NBK000005</ArticleId></ArticleIdList>
  <PublicationType>Study Guide</PublicationType>
 </BookDocument><PubmedBookData><PublicationStatus>ppublish</PublicationStatus></PubmedBookData></PubmedBookArticle>
</PubmedArticleSet>
"""


def _src(sid, pmid="", doi="", status="none-known", superseded=None):
    return {"id": sid, "citation": {"pmid": pmid, "doi": doi},
            "governance": {"correctionStatus": status, "supersededBy": superseded or []}}


def self_test() -> int:
    import tempfile

    checks: list[tuple[str, bool]] = []

    def expect(label: str, condition: bool) -> None:
        checks.append((label, bool(condition)))

    # --- parsing ------------------------------------------------------------------------
    recs = parse_pubmed_xml(_RETRACTED_XML)
    expect("parse: four articles and one Bookshelf record", len(recs) == 5)
    expect("parse: a <PubmedBookArticle> PMID is a record, not unresolved (#878/#879)",
           recs.get("1000005") == {"pubTypes": ["Study Guide"], "corrections": []})
    kinds1 = [c["kind"] for c in recs["1000001"]["corrections"]]
    expect("parse: RetractionIn kept, CommentIn dropped", kinds1 == ["retracted", "expression-of-concern"])
    expect("parse: RetractionIn carries its RefSource", recs["1000001"]["corrections"][0]["refSource"].startswith("Lancet. 2010"))
    expect("parse: clean article has no corrections", recs["1000002"]["corrections"] == [])
    expect("parse: UpdateIn and ErratumIn both kept", [c["kind"] for c in recs["1000003"]["corrections"]] == ["updated", "erratum"])
    expect("parse: 'Retracted Publication' pubtype alone implies retracted",
           [c["kind"] for c in recs["1000004"]["corrections"]] == ["retracted"])
    try:
        parse_pubmed_xml("<not xml")
        expect("parse: malformed XML raises", False)
    except IntegrityError:
        expect("parse: malformed XML raises", True)

    cr = parse_crossref({"updated-by": [
        {"type": "retraction", "DOI": "10.1/r", "updated": {"date-time": "2024-01-02T00:00:00Z"}},
        {"type": "correction", "DOI": "10.1/c"},
        {"type": "somethingelse", "DOI": "10.1/x"},
    ]})
    expect("crossref: retraction and correction mapped, unknown type dropped",
           [c["kind"] for c in cr] == ["retracted", "erratum"] and cr[0]["updated"] == "2024-01-02")
    expect("crossref: empty message has no updates", parse_crossref({}) == [])
    expect("crossref: update-to (the works THIS one supersedes) is ignored — direction pinned",
           parse_crossref({"update-to": [{"type": "new_version", "DOI": "10.1/older"}]}) == [])
    expect("crossref: updated-by new_version is a supersession signal",
           [c["kind"] for c in parse_crossref({"updated-by": [{"type": "new_version", "DOI": "10.1/newer"}]})] == ["updated"])

    # --- identifiers ------------------------------------------------------------------
    expect("ids: pmid must be digits", identifiers(_src("a", pmid="12x")) == ("", ""))
    expect("ids: doi must start with 10.", identifiers(_src("a", doi="https://doi.org/x")) == ("", ""))
    expect("ids: doi lower-cased", identifiers(_src("a", doi="10.1016/S0140"))[1] == "10.1016/s0140")

    # --- classification, both directions ------------------------------------------------
    lic = {"lic"}
    row = classify_source(_src("lic", pmid="1000001"), recs["1000001"], None, lic, True)
    expect("classify: retraction of a licensing source is P0", row["worst"] == "P0")
    expect("classify: expression of concern also raised as P1",
           [f["severity"] for f in row["findings"]] == ["P0", "P1"])
    row = classify_source(_src("nolic", pmid="1000001"), recs["1000001"], None, lic, True)
    expect("classify: retraction of a non-licensing source is P1", row["worst"] == "P1")
    row = classify_source(_src("lic", pmid="1000001", status="retracted"), recs["1000001"], None, lic, True)
    expect("classify: retraction already recorded is not a finding",
           row["findings"] == [] and len(row["recordedSignals"]) == 2)
    row = classify_source(_src("lic", pmid="1000001", status="corrected"), recs["1000001"], None, lic, True)
    expect("classify: 'corrected' does not cover a retraction", row["worst"] == "P0")
    row = classify_source(_src("lic", pmid="1000002"), recs["1000002"], None, lic, True)
    expect("classify: clean record, no findings", row["findings"] == [] and row["worst"] is None)
    row = classify_source(_src("lic", pmid="1000003"), recs["1000003"], None, lic, True)
    expect("classify: update is P2, erratum on licensing source is P1 — worst first",
           [f["severity"] for f in row["findings"]] == ["P1", "P2"])
    row = classify_source(_src("nolic", pmid="1000003"), recs["1000003"], None, lic, True)
    expect("classify: erratum on non-licensing source is P2", {f["severity"] for f in row["findings"]} == {"P2"})
    row = classify_source(_src("lic", pmid="1000003", status="corrected", superseded=["new-2024"]),
                          recs["1000003"], None, lic, True)
    expect("classify: erratum recorded as corrected and update recorded as supersededBy → clean",
           row["findings"] == [] and len(row["recordedSignals"]) == 2)
    row = classify_source(_src("lic", pmid="1000005"), recs.get("1000005"), None, lic, True)
    expect("classify: a Bookshelf PMID PubMed returned is clean, not pmid-unresolved", row["findings"] == [])
    row = classify_source(_src("lic", pmid="4040404"), None, None, lic, True)
    expect("classify: PMID PubMed does not know is a P1 finding",
           row["worst"] == "P1" and row["findings"][0]["kind"] == "pmid-unresolved")
    row = classify_source(_src("lic", doi="10.1/r"), None, cr, lic, False)
    expect("classify: crossref retraction alone fires P0 (no pmid asked, none unresolved)",
           row["worst"] == "P0" and all(f["kind"] != "pmid-unresolved" for f in row["findings"]))
    row = classify_source(_src("lic", doi="10.1/r"), None, [], lic, False)
    expect("classify: crossref with no updates is clean", row["findings"] == [])

    # --- the cited half: what is found, what the registry already covers -----------------
    expect("cited: markup and punctuation after a DOI are dropped, the DOI's own brackets kept",
           [clean_doi(d) for d in ("10.1016/S0140-6736(09)61828-6).", "10.1002/14651858.CD000088.pub3):",
                                   "10.3389/fmed.2024.1/full)", "10.1056/NEJMoa1](https://x", "10.1001/a.b**")]
           == ["10.1016/s0140-6736(09)61828-6", "10.1002/14651858.cd000088.pub3",
               "10.3389/fmed.2024.1", "10.1056/nejmoa1", "10.1001/a.b"])
    own = parse_pubmed_xml(
        "<S><PubmedArticle><MedlineCitation><PMID>7</PMID></MedlineCitation><PubmedData><ArticleIdList>"
        "<ArticleId IdType='doi'>10.9/OWN</ArticleId><ArticleId IdType='pmc'>PMC77</ArticleId></ArticleIdList><ReferenceList><Reference><ArticleIdList>"
        "<ArticleId IdType='doi'>10.9/cited</ArticleId></ArticleIdList></Reference></ReferenceList></PubmedData>"
        "</PubmedArticle></S>")
    expect("parse: a record's DOI and PMC id are its own, never one from its reference list",
           (own["7"]["doi"], own["7"]["pmc"]) == ("10.9/own", "pmc77"))

    def tree(root, files, extra=()):
        """A minimal checkout: pages, and the shipped_pages.json that names them."""
        for rel, body in files.items():
            (Path(root) / rel).write_text(body, encoding="utf-8")
        listing = Path(root) / shipped_pages.RELATIVE_PATH
        listing.parent.mkdir(parents=True, exist_ok=True)
        pages = [{"slug": "p", "sites": ["ms3"], "source": sorted(files)[0],
                  "extraSources": sorted(files)[1:] + list(extra)}]
        listing.write_text(json.dumps({"version": shipped_pages.VERSION, "pages": pages}), encoding="utf-8")

    pages = {
        "a.md": "1. Known. https://doi.org/10.9999/clean. PMID: 1000002\n"
                "2. Bad. [link](https://doi.org/10.9999/BAD).\n"
                "3. Two on a line: doi:10.9999/x, https://pubmed.ncbi.nlm.nih.gov/4031/ and PMID: 4032\n",
        "b.json": '{"note": "PMID: 4041", "also": "10.9999/known-by-doi", "and": "PMID 4051"}\n',
        "c.md": "Free at https://pmc.ncbi.nlm.nih.gov/articles/PMC4061/ and /PMC4062/ and /PMC1000002/\n",
    }
    reg_sources = [_src("s-clean", pmid="1000002", doi="10.9999/clean"), _src("s-doi", doi="10.9999/known-by-doi")]
    retraction = [{"kind": "retracted", "refType": "RetractionIn", "refSource": "J. 2020", "pmid": "9"}]
    control = {CONTROL_PMID: {"pubTypes": [], "corrections": retraction}}
    records = {**control, "4041": {"corrections": retraction, "doi": "10.9999/bad"},
               **{p: {"corrections": []} for p in ("4031", "4032", "4051")},
               "4061": {"corrections": retraction, "pmc": "pmc4061"}, "1000002": {"corrections": [], "pmc": "pmc1000002"}}
    answers = {CONTROL_DOI: [{"kind": "retracted"}], "10.9999/bad": [], "10.9999/x": None}

    def cited_run(root, records=records, answers=answers):
        return examine_cited(reg_sources, root=Path(root),
                             pubmed_search=lambda ids: ["4061", "1000002"] if "PMC4061" in ids else ["4041"],
                             pubmed_fetch=lambda pmids: {p: records[p] for p in pmids if p in records},
                             crossref_fetch_many=lambda dois: {d: answers.get(d) for d in dois})

    def raises(label, call):
        try:
            call()
            expect(label, False)
        except IntegrityError:
            expect(label, True)

    with tempfile.TemporaryDirectory() as td:
        tree(td, pages)
        found, pairs, files_read = cited_identifiers(Path(td))
        expect("cited: every shipped file is read, extraSources included",
               files_read == 3 and found[("pmid", "4041")] == {"b.json"})
        expect("cited: one DOI and one PMID on a line are one paper; a crowded line pairs nothing",
               pairs == {"10.9999/clean": "1000002"})
        todo, _ = cited_sources({k: v for k, v in found.items() if k[0] != "pmcid"}, pairs, reg_sources)
        expect("cited: identifiers the registry half asks about are left to it, the rest are all asked",
               [s["id"] for s in todo] == ["doi:10.9999/bad", "doi:10.9999/x", "pmid:4031", "pmid:4032", "pmid:4041", "pmid:4051"])
        rep = cited_run(td)
        bad = [r for r in rep["rows"] if r["findings"]]
        expect("cited: a retracted paper outside the registry is a P1, filed once, with every page that cites it",
               [(r["id"], r["pmid"], r["worst"], r["citedIn"]) for r in bad]
               == [("doi:10.9999/bad", "4041", "P1", ["a.md", "b.json"]), ("pmid:4061", "4061", "P1", ["c.md"])])
        expect("cited: a PMC link is its paper's PMID, left to the registry if it holds that; one PubMed cannot match is named",
               rep["pmcNotInPubmed"] == ["PMC4062"] and "NOT checked: PMC4062" in render_cited(rep))
        expect("cited: coverage is stated", (rep["filesRead"], rep["identifiersFound"], rep["identifiersInRegistry"],
                                             rep["sourcesDeclared"]) == (3, 10, 3, 6))
        expect("cited: a DOI Crossref does not know is listed", rep["doiNotInCrossref"] == ["doi:10.9999/x"])
        text = render_cited(rep)
        expect("render: the cited half names its coverage and its finding",
               text.startswith("cited papers: 3 shipped file(s) read") and "P1  doi:10.9999/bad" in text)
        raises("cited: PubMed not reporting the control retraction is undeterminable",
               lambda: cited_run(td, records={**records, CONTROL_PMID: {"corrections": []}}))
        raises("cited: Crossref not reporting the control retraction is undeterminable",
               lambda: cited_run(td, answers={**answers, CONTROL_DOI: []}))
        tree(td, pages, extra=["gone.md"])
        raises("cited: a shipped file that cannot be read is undeterminable", lambda: cited_identifiers(Path(td)))
        tree(td, {"a.md": "no references\n"})
        raises("cited: finding no identifier at all is undeterminable", lambda: cited_identifiers(Path(td)))
        (Path(td) / shipped_pages.RELATIVE_PATH).write_text("{}", encoding="utf-8")
        raises("cited: an unreadable shipped list is undeterminable", lambda: cited_identifiers(Path(td)))

    # --- the batched requests: an omitted DOI is asked for by itself ---------------------
    module = sys.modules[__name__]
    real_get, real_sleep = module._get, time.sleep
    asked: list[str] = []

    def stub_get(url, retries=0):
        url = urllib.parse.unquote_plus(url)
        asked.append(url)
        if "esearch" in url or "filter=" in url and "10.9/broken" in url:
            return 200, b'{"message": {}}'
        if "filter=" in url:
            return 200, json.dumps({"message": {"items": [
                {"DOI": "10.9/A", "updated-by": [{"type": "retraction", "DOI": "10.9/r"}]}]}}).encode()
        return (404, b"") if "nowhere" in url else (200, b'{"message": {}}')

    try:
        module._get, time.sleep = stub_get, lambda s: None
        many = fetch_crossref_many(["10.9/a", "10.9/alias", "10.9/nowhere", "10.9/with,comma"])
        expect("crossref batch: answered, alias, unknown and comma DOIs all come back",
               [(d, a and a[0]["kind"]) if a else (d, a) for d, a in many.items()]
               == [("10.9/a", "retracted"), ("10.9/alias", []), ("10.9/nowhere", None), ("10.9/with,comma", [])])
        expect("crossref batch: a comma never reaches the filter",
               "comma" not in next(u for u in asked if "filter=" in u))
        raises("crossref batch: an unexpected body is undeterminable", lambda: fetch_crossref_many(["10.9/broken"]))
        raises("pubmed search: an unexpected body is undeterminable", lambda: search_pubmed(["10.9/a"]))
    finally:
        module._get, time.sleep = real_get, real_sleep

    # --- end-to-end main() with stubbed collectors: NEVER INERT ------------------------
    def stub_pubmed(pmids):
        return {**parse_pubmed_xml(_RETRACTED_XML), **control}

    def stub_pubmed_fail(pmids):
        raise IntegrityError("simulated transport failure")

    def stub_crossref(doi):
        return None if doi == "10.9/unknown" else []

    def stub_crossref_many(dois):
        return {d: answers.get(d, []) for d in dois}

    registry = {"sources": [
        _src("s-clean", pmid="1000002", doi="10.9/clean"),
        _src("s-retracted", pmid="1000001"),
        _src("s-noid"),
        _src("s-doi-unknown", doi="10.9/unknown"),
    ]}
    annotations = {"annotations": [{"sourceId": "s-retracted", "claims": [{"claimId": "c"}]}]}

    this = sys.modules[__name__]
    real_pubmed, real_crossref = this.fetch_pubmed, this.fetch_crossref
    real_search, real_many = this.search_pubmed, this.fetch_crossref_many
    with tempfile.TemporaryDirectory() as td:
        reg = Path(td) / "reg.json"
        ann = Path(td) / "ann.json"
        reg.write_text(json.dumps(registry), encoding="utf-8")
        ann.write_text(json.dumps(annotations), encoding="utf-8")
        out = Path(td) / "report.json"
        tree(td, {"a.md": "Kept. PMID: 1000002\nPulled. PMID: 1000004\n"})
        base = ["--registry", str(reg), "--annotations", str(ann), "--root", td, "--json", "--out", str(out)]
        try:
            this.fetch_pubmed, this.fetch_crossref = stub_pubmed, stub_crossref
            this.search_pubmed, this.fetch_crossref_many = lambda dois: [], stub_crossref_many
            import io
            import contextlib
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                code = main(base)
            rep = json.loads(out.read_text(encoding="utf-8"))
            expect("e2e: retraction present → exit 1", code == 1)
            expect("e2e: coverage states declared 4, identified 3, pubmed 2, crossref 1",
                   (rep["sourcesDeclared"], rep["sourcesIdentified"], rep["pubmedExamined"], rep["crossrefExamined"]) == (4, 3, 2, 1))
            expect("e2e: identifier-less source is LISTED, not skipped silently", rep["unverifiableById"] == ["s-noid"])
            expect("e2e: unknown-to-crossref DOI is informational, not a finding",
                   rep["doiNotInCrossref"] == ["s-doi-unknown"] and rep["findingCounts"] == {"P0": 1, "P1": 1, "P2": 0})
            expect("e2e: stdout JSON matches the --out file", json.loads(buf.getvalue())["findingCounts"] == rep["findingCounts"])

            expect("e2e: by default the cited papers are examined too",
                   [(r["id"], r["worst"]) for r in rep["cited"]["rows"]] == [("pmid:1000004", "P1")])
            reg.write_text(json.dumps({"sources": registry["sources"][:1]}), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                both, alone = main(base), main(base + ["--registry-only"])
            expect("e2e: a cited retraction alone is exit 1; --registry-only does not look", (both, alone) == (1, 0))
            reg.write_text(json.dumps(registry), encoding="utf-8")

            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                code = main(base + ["--ids", "s-clean"])
            expect("e2e: --ids restricts to a clean source → exit 0", code == 0)
            with contextlib.redirect_stdout(io.StringIO()):
                code = main(base + ["--ids", "s-clean,no-such-id"])
            expect("e2e: unknown --ids is exit 2, not a silent narrowing", code == 2)

            this.fetch_pubmed = stub_pubmed_fail
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = main(base)
            expect("e2e: transport failure is exit 2, never a pass", code == 2)

            this.fetch_pubmed = stub_pubmed
            reg.write_text("{not json", encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = main(base)
            expect("e2e: unreadable registry is exit 2", code == 2)

            reg.write_text(json.dumps(registry), encoding="utf-8")
            ann.write_text("{not json", encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = main(base)
            expect("e2e: unreadable annotations is exit 2 (would demote every retraction)", code == 2)
        finally:
            this.fetch_pubmed, this.fetch_crossref = real_pubmed, real_crossref
            this.search_pubmed, this.fetch_crossref_many = real_search, real_many

    # --- render ---------------------------------------------------------------------------
    text = render(summarize([classify_source(_src("lic", pmid="1000001"), recs["1000001"], None, lic, True)],
                            1, 1, 1, 0, [], []))
    expect("render: coverage line comes first", text.splitlines()[0].startswith("source integrity: 1 source(s) declared"))
    expect("render: P0 row names the source and marks it as licensing", "P0  lic" in text and "[licenses claims]" in text)
    clean = render(summarize([], 2, 0, 0, 0, ["a", "b"], []))
    expect("render: clean verdict still lists the unverifiable ids", "unverifiable by id" in clean and "clean" in clean)

    failed = [label for label, ok in checks if not ok]
    for label, ok in checks:
        print(f"  {'ok  ' if ok else 'FAIL'}  {label}")
    print(f"\nself-test: {len(checks) - len(failed)}/{len(checks)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
