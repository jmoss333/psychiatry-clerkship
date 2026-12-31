#!/usr/bin/env python3
"""Produce offline, conservative governance metadata for built tools."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from jsonschema import Draft7Validator


AUTOMATION_DIRECTORY = Path(__file__).resolve().parent
ROOT = AUTOMATION_DIRECTORY.parents[1]
if str(AUTOMATION_DIRECTORY) not in sys.path:
    sys.path.insert(0, str(AUTOMATION_DIRECTORY))

from surface_governance import SurfaceGovernanceError, load_effective_ledger

# site_build/ is a sibling directory, not a package -- same sys.path convention
# validate_attestation_consistency.py uses to reach the single source.
SITE_BUILD_DIRECTORY = AUTOMATION_DIRECTORY / "site_build"
if str(SITE_BUILD_DIRECTORY) not in sys.path:
    sys.path.insert(0, str(SITE_BUILD_DIRECTORY))

from shipped_pages import ShippedPagesError, load_shipped_pages  # noqa: E402


CONTRACT_DIRECTORY = AUTOMATION_DIRECTORY / "contracts" / "clerkshipos-schema-0.2.0"
SCHEMA_PATH = CONTRACT_DIRECTORY / "governance-envelope-v1.schema.json"
MANIFEST_PATH = CONTRACT_DIRECTORY / "manifest.json"
EXPECTED_SCHEMA_SHA256 = "9def8f3edfaa11c549a0bd258eaff048754775675b71e96bf1ffccf15e41f36e"
EXPECTED_CONTRACT_DESCRIPTOR = {
    "name": "GovernanceEnvelopeV1",
    "package": "@clerkshipos/schema",
    "version": "0.2.0",
    "repository": "https://github.com/jmoss333/clerkshipos.git",
    "revision": "f4c29921b0dae325632d1f9d948d651235d9b213",
    "artifactPath": "packages/schema/artifacts/contracts/governance-envelope-v1.schema.json",
    "sha256": EXPECTED_SCHEMA_SHA256,
}
REVIEWED_RELATIVE = Path("13_Faculty_Resources/reviewed.json")

# ms3 was 23 until 2026-09-25, when the MS3-only orientation-video tool was retired.
# 2026-09-30: +1 on both sites for pharmacy.html (the Psychiatric Pharmacy).
# 2026-10-27: +1 on both sites for maine-law-navigator.html (the Maine Law Navigator).
# 2026-10-27: +1 on both sites for family-meeting-sim.html (the Family Conversation Simulator).
# 26/30 as of 2026-11-05: +scale-chooser.html (Which Scale?) on both sites.
# 27/31 as of 2026-11-10: +how-we-know.html (How We Know, learner edition) on both sites.
EXPECTED_TOOL_COUNTS = {"ms3": 27, "resident": 31}
ALLOWED_AUDIENCES = frozenset({"trainee", "ms3", "resident", "faculty"})


class GovernanceError(ValueError):
    """Raised when an offline governance input fails closed."""


@dataclass(frozen=True)
class MetadataMarker:
    """One recognized HTML governance metadata marker."""

    kind: str
    fields: dict[str, str]
    audiences: tuple[str, ...]


MARKER_PATTERN = re.compile(
    rb"<!--\s*\[(CLERKSHIP-META v1|RC-META)\]\s*(.*?)-->", re.DOTALL
)
MARKER_START_PATTERN = re.compile(rb"<!--\s*\[(?:CLERKSHIP-META v1|RC-META)\]")
FIELD_PATTERN = re.compile(rb'([A-Za-z][A-Za-z0-9_-]*)="([^"\r\n]*)"')
WHITESPACE_PATTERN = re.compile(rb"\s*")


def parse_audience_list(value: str, relative_path: str) -> tuple[str, ...]:
    """Return the unique, trimmed declared audiences or fail without echoing values."""
    audiences = tuple(part.strip() for part in value.split(","))
    if (
        not audiences
        or any(not audience or audience not in ALLOWED_AUDIENCES for audience in audiences)
        or len(set(audiences)) != len(audiences)
    ):
        raise GovernanceError(f"{relative_path}: invalid audience field")
    return audiences


def parse_metadata_marker(source: bytes, relative_path: str) -> MetadataMarker:
    """Parse one preferred or temporary legacy metadata marker from source bytes."""
    matches = list(MARKER_PATTERN.finditer(source))
    if len(list(MARKER_START_PATTERN.finditer(source))) != len(matches):
        raise GovernanceError(f"{relative_path}: malformed metadata marker")
    if not matches:
        raise GovernanceError(f"{relative_path}: metadata marker missing")
    marker_types = {match.group(1) for match in matches}
    if len(marker_types) > 1:
        raise GovernanceError(f"{relative_path}: conflicting metadata markers")
    if len(matches) != 1:
        raise GovernanceError(f"{relative_path}: multiple metadata markers")
    match = matches[0]
    body = match.group(2)
    cursor = 0
    fields = {}
    while cursor < len(body):
        whitespace_end = WHITESPACE_PATTERN.match(body, cursor).end()
        if whitespace_end == len(body):
            break
        if cursor and whitespace_end == cursor:
            raise GovernanceError(f"{relative_path}: malformed metadata")
        field = FIELD_PATTERN.match(body, whitespace_end)
        if field is None:
            raise GovernanceError(f"{relative_path}: malformed metadata")
        key = field.group(1).decode("ascii")
        if key in fields:
            raise GovernanceError(f"{relative_path}: duplicate {key} field")
        try:
            fields[key] = field.group(2).decode("utf-8")
        except UnicodeDecodeError as error:
            raise GovernanceError(f"{relative_path}: malformed metadata") from error
        cursor = field.end()
    for required_field in ("tool", "audience"):
        if not fields.get(required_field):
            raise GovernanceError(f"{relative_path}: missing required {required_field} field")
    audiences = parse_audience_list(fields["audience"], relative_path)
    kind = "preferred" if match.group(1) == b"CLERKSHIP-META v1" else "legacy"
    return MetadataMarker(kind=kind, fields=fields, audiences=audiences)


def load_vendored_contract() -> tuple[dict, dict]:
    """Return the byte-pinned Draft-07 schema and its pinned descriptor."""
    try:
        raw_schema = SCHEMA_PATH.read_bytes()
    except OSError as error:
        raise GovernanceError("governance-envelope-v1.schema.json: unreadable") from error
    if hashlib.sha256(raw_schema).hexdigest() != EXPECTED_SCHEMA_SHA256:
        raise GovernanceError(f"{SCHEMA_PATH.name}: SHA-256 mismatch")
    try:
        schema = json.loads(raw_schema)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise GovernanceError("governance-envelope-v1.schema.json: unreadable") from error
    try:
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise GovernanceError("manifest.json: unreadable") from error
    descriptor = manifest.get("contract")
    if descriptor != EXPECTED_CONTRACT_DESCRIPTOR:
        raise GovernanceError("manifest.json: invalid contract descriptor")
    try:
        Draft7Validator.check_schema(schema)
    except Exception as error:
        raise GovernanceError("governance-envelope-v1.schema.json: invalid Draft-07 schema") from error
    return schema, descriptor


def json_pointer(path) -> str:
    """Format a jsonschema path without exposing the invalid value."""
    return "/" + "/".join(
        str(part).replace("~", "~0").replace("/", "~1") for part in path
    )


def _conservative_field(
    marker: MetadataMarker,
    relative_path: str,
    field: str,
    default: object,
    allowed: set[object],
) -> object:
    if field not in marker.fields:
        return default
    value: object = marker.fields[field].strip().lower()
    if field == "clinicalClaim":
        if value == "true":
            value = True
        elif value == "false":
            value = False
    if value not in allowed:
        raise GovernanceError(f"{relative_path}: invalid {field} field")
    return value


def validate_envelope(envelope: dict, relative_path: str) -> None:
    """Validate one normalized envelope using only the verified local schema."""
    schema, _descriptor = load_vendored_contract()
    errors = sorted(
        Draft7Validator(schema).iter_errors(envelope),
        key=lambda error: (json_pointer(error.absolute_path), error.message),
    )
    if errors:
        raise GovernanceError(
            f"{relative_path}: schema validation failed at {json_pointer(errors[0].absolute_path)}"
        )


def normalize_tool(
    source: bytes,
    relative_path: str,
    built_slug: str,
    marker: MetadataMarker,
    *,
    revision: str,
    ledger_entry: dict,
) -> dict:
    """Normalize one tool source into a conservative GovernanceEnvelopeV1 item.

    reviewStatus, attestationStatus, safetySeverity, and reviewCategory come
    from the canonical ledger record alone. The source marker's own status/
    attestation/category/severity claims are never authoritative here — they
    remain inputs to the attestation-consistency validator, not this envelope.
    """
    if not isinstance(ledger_entry, dict):
        raise GovernanceError(f"{relative_path}: missing canonical ledger record")
    ledger_status = ledger_entry.get("status")
    risk = ledger_entry.get("risk")
    if ledger_status not in {"pending", "reviewed"} or not isinstance(risk, dict):
        raise GovernanceError(f"{relative_path}: invalid canonical ledger record")
    authorship_kind = marker.fields.get("authorship", "").strip().lower()
    if authorship_kind not in {
        "human-authored",
        "ai-assisted",
        "ai-drafted",
        "mixed",
    }:
        authorship_kind = "unknown"
    contributor_ids = ["provenance-unrecorded"]
    slug = Path(built_slug).name
    if slug != built_slug or not slug.endswith(".html"):
        raise GovernanceError(f"{relative_path}: invalid built slug")
    clinical_claim_values = (
        {True, False} if marker.audiences == ("faculty",) else {True}
    )
    envelope = {
        "schemaVersion": 1,
        "id": f"tools/{slug[:-len('.html')]}",
        "type": "tool",
        "profile": "clerkship-curriculum",
        "audiences": list(marker.audiences),
        "source": {
            "repository": "jmoss333/psychiatry-clerkship",
            "path": relative_path,
            "revision": revision,
            "sha256": hashlib.sha256(source).hexdigest(),
        },
        "lifecycle": _conservative_field(
            marker, relative_path, "lifecycle", "active", {"active"}
        ),
        "reviewStatus": "reviewed" if ledger_status == "reviewed" else "needs-review",
        "authorship": {"kind": authorship_kind, "contributorIds": contributor_ids},
        "attestationStatus": (
            "faculty-attested"
            if ledger_status == "reviewed"
            else "needs-attestation"
        ),
        "safetySeverity": risk.get("level"),
        "reviewCategory": risk.get("kind"),
        "clinicalClaim": _conservative_field(
            marker, relative_path, "clinicalClaim", True, clinical_claim_values
        ),
        "patientDataPolicy": _conservative_field(
            marker,
            relative_path,
            "patientDataPolicy",
            "synthetic-only",
            {"none", "synthetic-only"},
        ),
    }
    validate_envelope(envelope, relative_path)
    return envelope


def _safe_source_path(root: Path, relative_path: object) -> tuple[str, Path]:
    if not isinstance(relative_path, str):
        raise GovernanceError("shipped_pages.json: invalid source path")
    path = PurePosixPath(relative_path)
    if (
        not relative_path
        or path.is_absolute()
        or "\\" in relative_path
        or any(part in {"", ".", ".."} for part in path.parts)
    ):
        raise GovernanceError("shipped_pages.json: invalid source path")
    candidate = root.joinpath(*path.parts)
    cursor = root
    for part in path.parts:
        cursor /= part
        if cursor.is_symlink():
            raise GovernanceError(f"{relative_path}: symbolic links are not allowed")
    try:
        resolved = candidate.resolve()
        resolved.relative_to(root)
    except (OSError, RuntimeError, ValueError) as error:
        raise GovernanceError(f"{relative_path}: path escapes repository root") from error
    if not resolved.is_file():
        raise GovernanceError(f"{relative_path}: missing source")
    return relative_path, resolved


# The derived listing calls the resident deploy "res"; this module's CLI, its
# documents and its expected counts have always called it "resident", so the two
# names are mapped here rather than renamed anywhere a caller can see.
SHIPPED_SITE_KEYS = {"ms3": "ms3", "resident": "res"}


def _tool_entries(root: Path, site: str) -> list[tuple[str, str]]:
    """Every (tracked source path, built slug) the named site ships as a tool.

    ADR-002: read from the one derived listing, site_build/shipped_pages.json,
    which build_and_check.sh verifies against the real build output on every
    build. Until 2026-09 this module assembled its own answer -- the shared
    "tools" list from site_manifest.json plus a per-site `SITE_EXTRAS` literal
    of the pages that ship outside it, a private universe, correct only for as
    long as nobody adds a producer its author did not know about. That literal
    outlived its last reader and was deleted 2026-09-05. Ordered by slug now
    rather than by the order the
    manifest happened to list them in; every caller sorts (items by id, legacy
    paths by path) before anything is emitted.
    """
    shipped_site = SHIPPED_SITE_KEYS.get(site)
    if shipped_site is None:
        raise GovernanceError("site: unsupported value")
    try:
        document = load_shipped_pages(root)
    except ShippedPagesError as error:
        raise GovernanceError(str(error)) from error
    entries = []
    for page in document["pages"]:
        if page.get("kind") != "tool" or shipped_site not in page["sites"]:
            continue
        built_slug = page["slug"]
        if Path(built_slug).name != built_slug:
            raise GovernanceError("shipped_pages.json: invalid built slug")
        entries.append((page.get("source"), built_slug))
    slugs = [slug for _source, slug in entries]
    if len(set(slugs)) != len(slugs):
        raise GovernanceError("shipped_pages.json: duplicate built slug")
    return entries


def current_revision(root: Path) -> str:
    """Return the checked-out full revision without contacting a remote."""
    completed = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=root,
        check=False,
        capture_output=True,
        text=True,
    )
    revision = completed.stdout.strip()
    if completed.returncode or re.fullmatch(r"[0-9a-f]{40}", revision) is None:
        raise GovernanceError("repository: unable to determine revision")
    return revision


def canonical_json_bytes(document: dict) -> bytes:
    """Serialize generated governance output with stable formatting and no timestamps."""
    return (json.dumps(document, indent=2, sort_keys=True) + "\n").encode("utf-8")


def expected_tool_count(root: Path, site: str) -> int:
    """Keep the fixed baseline and count only explicitly admitted optional tools."""
    if site not in EXPECTED_TOOL_COUNTS:
        raise GovernanceError("site: unsupported value")
    try:
        pages = load_shipped_pages(root)["pages"]
    except (ShippedPagesError, KeyError, TypeError) as error:
        raise GovernanceError("shipped_pages.json: cannot determine tool count") from error
    if not isinstance(pages, list):
        raise GovernanceError("shipped_pages.json: invalid pages")
    if any(not isinstance(page, dict) for page in pages):
        raise GovernanceError("shipped_pages.json: invalid page")
    additions = [page for page in pages if page.get("slug") == "prepare-for-tomorrow.html"]
    if len(additions) > 1:
        raise GovernanceError("shipped_pages.json: duplicate preparation tool")
    if additions:
        page = additions[0]
        if (page.get("kind") != "tool" or page.get("sites") != ["ms3"] or
                page.get("source") != "14_Tracks/MS3/Student_Ready_Pack/09_prepare_for_tomorrow/prepare-for-tomorrow.html"):
            raise GovernanceError("shipped_pages.json: invalid preparation tool registration")
    # A separate content change may register this exact new two-edition tool.
    labs = [page for page in pages if page.get("slug") == "family-listening-lab.html"]
    if len(labs) > 1:
        raise GovernanceError("shipped_pages.json: duplicate family listening lab")
    if labs and (
        labs[0].get("kind") != "tool"
        or labs[0].get("sites") != ["ms3", "res"]
        or labs[0].get("source") != "08_Cases_and_Simulation/family-listening-lab.html"
    ):
        raise GovernanceError("shipped_pages.json: invalid family listening lab registration")
    maps = [page for page in pages if page.get("slug") == "family-turn-map.html"]
    if len(maps) > 1:
        raise GovernanceError("shipped_pages.json: duplicate family turn map")
    if maps and (
        maps[0].get("kind") != "tool"
        or maps[0].get("sites") != ["ms3", "res"]
        or maps[0].get("source") != "08_Cases_and_Simulation/family-turn-map.html"
    ):
        raise GovernanceError("shipped_pages.json: invalid family turn map registration")
    chairs = [page for page in pages if page.get("slug") == "three-chairs.html"]
    if len(chairs) > 1:
        raise GovernanceError("shipped_pages.json: duplicate Three Chairs")
    if chairs and (
        chairs[0].get("kind") != "tool"
        or chairs[0].get("sites") != ["ms3", "res"]
        or chairs[0].get("source") != "08_Cases_and_Simulation/three-chairs.html"
    ):
        raise GovernanceError("shipped_pages.json: invalid Three Chairs registration")
    rehearsals = [page for page in pages if page.get("slug") == "deescalation-rehearsal.html"]
    if len(rehearsals) > 1:
        raise GovernanceError("shipped_pages.json: duplicate De-escalation Rehearsal")
    if rehearsals and (
        rehearsals[0].get("kind") != "tool"
        or rehearsals[0].get("sites") != ["ms3", "res"]
        or rehearsals[0].get("source") != "08_Cases_and_Simulation/deescalation-rehearsal.html"
    ):
        raise GovernanceError("shipped_pages.json: invalid De-escalation Rehearsal registration")
    pacing = [page for page in pages if page.get("slug") == "pacing-case.html"]
    if len(pacing) > 1:
        raise GovernanceError("shipped_pages.json: duplicate pacing case")
    if pacing and (
        pacing[0].get("kind") != "tool"
        or pacing[0].get("sites") != ["ms3", "res"]
        or pacing[0].get("source") != "08_Cases_and_Simulation/pacing-case.html"
    ):
        raise GovernanceError("shipped_pages.json: invalid pacing case registration")
    return (EXPECTED_TOOL_COUNTS[site] + int(site == "ms3" and bool(additions))
            + int(bool(labs)) + int(bool(maps)) + int(bool(chairs)) + int(bool(rehearsals))
            + int(bool(pacing)))


def validate_expected_tool_count(site: str, item_count: int, *, root: Path = ROOT) -> None:
    """Require the independently declared production inventory size."""
    expected_count = expected_tool_count(root, site)
    if item_count != expected_count:
        raise GovernanceError(
            f"tool-governance.json: {site} item count must equal {expected_count}"
        )


def build_governance_document(
    root: Path,
    site: str,
    *,
    revision: str | None = None,
    enforce_expected_count: bool = False,
) -> tuple[dict, list[str]]:
    """Build one site inventory entirely from local tracked inputs."""
    root = Path(root).resolve()
    _schema, descriptor = load_vendored_contract()
    try:
        # The EFFECTIVE ledger: a tool whose own source has changed since its review is
        # emitted needs-review/needs-attestation, because reviewStatus and
        # attestationStatus below come from the ledger record alone and a drifted record
        # is no longer a statement about this file.
        ledger, _hash_report = load_effective_ledger(root)
    except SurfaceGovernanceError as error:
        raise GovernanceError(str(error)) from error
    revision = revision or current_revision(root)
    items = []
    legacy_paths = []
    for source_relative, built_slug in _tool_entries(root, site):
        relative_path, source_path = _safe_source_path(root, source_relative)
        try:
            source = source_path.read_bytes()
        except OSError as error:
            raise GovernanceError(f"{relative_path}: unreadable source") from error
        marker = parse_metadata_marker(source, relative_path)
        if marker.kind == "legacy":
            legacy_paths.append(relative_path)
        ledger_entry = ledger.get(built_slug)
        if ledger_entry is None:
            raise GovernanceError(f"{built_slug}: missing canonical ledger record")
        items.append(
            normalize_tool(
                source,
                relative_path,
                built_slug,
                marker,
                revision=revision,
                ledger_entry=ledger_entry,
            )
        )
    items.sort(key=lambda item: item["id"])
    ids = [item["id"] for item in items]
    if len(set(ids)) != len(ids):
        raise GovernanceError("tool-governance.json: duplicate item id")
    if enforce_expected_count:
        validate_expected_tool_count(site, len(items), root=root)
    warnings = []
    if legacy_paths:
        warnings.append("legacy metadata warning: " + ", ".join(sorted(legacy_paths)))
    return {"schemaVersion": 1, "contract": descriptor, "items": items}, warnings


def validate_repository(
    root: Path, *, revision: str | None = None, enforce_expected_count: bool = True
) -> tuple[list[str], dict[str, dict]]:
    """Validate both current source inventories and return their generated documents."""
    root = Path(root).resolve()
    resolved_revision = revision or current_revision(root)
    documents = {}
    legacy_paths = set()
    for site in ("ms3", "resident"):
        document, warnings = build_governance_document(
            root,
            site,
            revision=resolved_revision,
            enforce_expected_count=enforce_expected_count,
        )
        documents[site] = document
        for warning in warnings:
            legacy_paths.update(warning.removeprefix("legacy metadata warning: ").split(", "))
    diagnostics = []
    if legacy_paths:
        diagnostics.append("legacy metadata warning: " + ", ".join(sorted(legacy_paths)))
    return diagnostics, documents


def validate_built_tool_inventory(
    document: dict, tools_directory: Path, *, site: str | None = None, root: Path = ROOT
) -> None:
    """Require the final built HTML tool set to exactly match governance item IDs."""
    items = document.get("items") if isinstance(document, dict) else None
    if not isinstance(items, list):
        raise GovernanceError("tool-governance.json: invalid items field")
    expected = set()
    for item in items:
        item_id = item.get("id") if isinstance(item, dict) else None
        if not isinstance(item_id, str) or not item_id.startswith("tools/"):
            raise GovernanceError("tool-governance.json: invalid item id")
        slug = item_id.removeprefix("tools/")
        if not slug or "/" in slug or "\\" in slug:
            raise GovernanceError("tool-governance.json: invalid item id")
        expected.add(f"{slug}.html")
    if len(expected) != len(items):
        raise GovernanceError("tool-governance.json: invalid item ids")
    if site is not None:
        validate_expected_tool_count(site, len(items), root=root)
    tools_directory = Path(tools_directory)
    try:
        html_names = [
            entry.name
            for entry in tools_directory.iterdir()
            if entry.is_file() and entry.suffix.lower() == ".html"
        ]
    except OSError as error:
        raise GovernanceError("tool-governance.json: built tools directory unreadable") from error
    if any(not name.endswith(".html") for name in html_names):
        raise GovernanceError("tool-governance.json: noncanonical HTML filename")
    actual = set(html_names)
    if actual != expected:
        missing = ", ".join(sorted(expected - actual))
        extra = ", ".join(sorted(actual - expected))
        detail = []
        if missing:
            detail.append(f"missing: {missing}")
        if extra:
            detail.append(f"extra: {extra}")
        raise GovernanceError(
            "tool-governance.json: built tool inventory mismatch (" + "; ".join(detail) + ")"
        )


def write_atomic_json(output_path: Path, document: dict) -> None:
    """Write a fully validated generated document with one atomic replacement."""
    if set(document) != {"schemaVersion", "contract", "items"}:
        raise GovernanceError("tool-governance.json: invalid document fields")
    if document["schemaVersion"] != 1:
        raise GovernanceError("tool-governance.json: invalid schemaVersion")
    if document["contract"] != EXPECTED_CONTRACT_DESCRIPTOR:
        raise GovernanceError("tool-governance.json: invalid contract descriptor")
    if not isinstance(document["items"], list):
        raise GovernanceError("tool-governance.json: invalid items field")
    item_ids = []
    for item in document["items"]:
        if not isinstance(item, dict):
            raise GovernanceError("tool-governance.json: invalid item")
        validate_envelope(item, "tool-governance.json")
        item_ids.append(item["id"])
    if len(set(item_ids)) != len(item_ids) or item_ids != sorted(item_ids):
        raise GovernanceError("tool-governance.json: invalid item ids")
    try:
        payload = canonical_json_bytes(document)
    except (TypeError, ValueError) as error:
        raise GovernanceError("tool-governance.json: unable to serialize output") from error
    output_path = Path(output_path)
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=output_path.parent, prefix=f".{output_path.name}.", delete=False
        ) as handle:
            temporary_path = Path(handle.name)
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_path, output_path)
    except OSError as error:
        try:
            temporary_path.unlink(missing_ok=True)
        except UnboundLocalError:
            pass
        raise GovernanceError("tool-governance.json: unable to write output") from error


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=AUTOMATION_DIRECTORY.parents[1])
    parser.add_argument("--site", choices=("ms3", "resident"))
    parser.add_argument("--revision", help="injected 40-character source revision")
    parser.add_argument("--output", type=Path, help="explicit output path for one site document")
    args = parser.parse_args()
    if args.revision and re.fullmatch(r"[0-9a-f]{40}", args.revision) is None:
        print("tool governance INVALID — repository: invalid revision")
        return 2
    if args.output and args.site is None:
        print("tool governance INVALID — --output requires --site")
        return 2
    try:
        production_root = args.root.resolve() == AUTOMATION_DIRECTORY.parents[1]
        if args.site:
            document, diagnostics = build_governance_document(
                args.root,
                args.site,
                revision=args.revision,
                enforce_expected_count=production_root,
            )
            documents = {args.site: document}
        else:
            diagnostics, documents = validate_repository(
                args.root,
                revision=args.revision,
                enforce_expected_count=production_root,
            )
        for diagnostic in diagnostics:
            print(diagnostic)
        if args.output:
            write_atomic_json(args.output, documents[args.site])
        summary = ", ".join(
            f"{site}: {len(documents[site]['items'])} item(s)" for site in sorted(documents)
        )
        print(f"tool governance OK — {summary}")
        return 0
    except GovernanceError as error:
        print(f"tool governance INVALID — {error}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
