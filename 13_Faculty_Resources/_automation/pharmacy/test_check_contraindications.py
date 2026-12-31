#!/usr/bin/env python3
"""Tests for check_contraindications.py: what it must catch, on synthetic records only."""

import copy
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_contraindications as cc  # noqa: E402
import check_label_drift as drift  # noqa: E402

LABEL = ("Examplol is contraindicated in patients: taking pimozide [see Drug Interactions (7)]. "
         "with known hypersensitivity to examplol.")
XML = """<document xmlns="urn:hl7-org:v3"><setId root="s-1"/><versionNumber value="3"/>
<effectiveTime value="20260101"/><component><structuredBody><component><section>
<code code="34070-3" displayName="CONTRAINDICATIONS SECTION"/><title>4 CONTRAINDICATIONS</title>
<text>%s</text></section></component></structuredBody></component></document>"""


def section_hash(text):
    return drift.digest(drift.parse_spl((XML % text).encode())["sections"]["4"]["text"])


def world():
    pharmacy = {"records": [
        {"id": "examplol", "contraindications": ["Use with pimozide."],
         "provenance": {"labelReceipt": "examplol", "fieldClasses": {"contraindications": "L"}}},
        {"id": "plainol", "contraindications": [cc.NONE_LISTED],
         "provenance": {"labelReceipt": "plainol", "fieldClasses": {"contraindications": "L"}}},
        {"id": "otcol", "contraindications": [cc.NO_SECTION],
         "provenance": {"labelReceipt": "otcol", "fieldClasses": {"contraindications": "L"}}}]}
    pins = {"agents": {
        "examplol": {"setId": "s-1", "sections": {"4": section_hash(LABEL), "5": "bb"}, "codes": {}},
        "plainol": {"setId": "s-2", "sections": {"CONTRAINDICATIONS SECTION": "cc"},
                    "codes": {"CONTRAINDICATIONS SECTION": "34070-3"}},
        "otcol": {"setId": "s-3", "sections": {"WARNINGS SECTION": "dd"},
                  "codes": {"WARNINGS SECTION": "34071-1"}}}}
    statements = {"agents": {
        "examplol": {"sections": {"4": section_hash(LABEL)}, "lines": ["Use with pimozide."], "statements": [
            {"quote": "Examplol is contraindicated in patients: taking pimozide", "card": ["pimozide"]},
            {"quote": "with known hypersensitivity to examplol", "notOnCard": cc.HYPERSENSITIVITY}]},
        "plainol": {"sections": {"CONTRAINDICATIONS SECTION": "cc"}, "statements": [
            {"quote": "hypersensitivity", "notOnCard": cc.HYPERSENSITIVITY}]},
        "otcol": {"sections": {}, "statements": []}}}
    return pharmacy, pins, statements


def found(change):
    data = copy.deepcopy(world())
    change(*data)
    return [line.split()[0].rstrip(":") for line in cc.check(*data)[0]]


def case_clean():
    assert cc.check(*world())[0] == []


def case_nothing_yet_is_clean():
    pharmacy, pins, _ = world()
    for record in pharmacy["records"]:
        del record["contraindications"]
    assert cc.check(pharmacy, pins, {"agents": {}})[0] == []


def case_all_or_nothing():
    assert found(lambda p, i, s: p["records"][0].pop("contraindications")) == ["C1"]
    assert found(lambda p, i, s: s["agents"].pop("examplol")) == ["C1"]


def case_removing_every_list_is_not_an_off_switch():
    def drop(p, i, s):
        for record in p["records"]:
            del record["contraindications"]
    assert found(drop) == ["C1"]


def case_card_leaves_out_a_statement():
    # The haloperidol and sertraline gap of 2026-12-31: the label says it, the card does not.
    def drop(p, i, s):
        p["records"][0]["contraindications"] = ["Use with other drugs."]
    assert found(drop) == ["C3", "C5", "C5"]


def case_label_moved():
    assert found(lambda p, i, s: i["agents"]["examplol"]["sections"].update({"4": "zz"})) == ["C2"]
    assert found(lambda p, i, s: i["agents"]["otcol"]["sections"].update({"4": "zz"})) == ["C2", "C4", "C5"]


def case_statement_needs_exactly_one_answer():
    assert found(lambda p, i, s: s["agents"]["examplol"]["statements"][1].pop("notOnCard")) == ["C4"]
    assert found(lambda p, i, s: s["agents"]["examplol"]["statements"][0].update(notOnCard="x")) == ["C4"]


def case_card_claims_more_than_the_label():
    assert found(lambda p, i, s: p["records"][0]["contraindications"].append("Red hair.")) == ["C5", "C5"]
    assert found(lambda p, i, s: p["records"][1].update(contraindications=["Red hair."])) == ["C5"]


def case_a_phrase_cannot_vouch_for_words_beside_it():
    def add(p, i, s):
        p["records"][0]["contraindications"] = ["Use with pimozide or in people with red hair."]
    assert found(add) == ["C5"]
    assert found(lambda p, i, s: s["agents"]["examplol"].pop("lines")) == ["C5"]


def case_none_listed_must_be_true():
    def omit(reason):
        def change(p, i, s):
            p["records"][0]["contraindications"] = [cc.NONE_LISTED]
            first = s["agents"]["examplol"]["statements"][0]
            del first["card"]
            first["notOnCard"] = reason
        return change
    assert found(omit("Covered in interaction traps.")) == ["C5"]
    assert found(omit(cc.HYPERSENSITIVITY)) == ["C7"]


def case_not_a_label_fact():
    assert found(lambda p, i, s: p["records"][0]["provenance"]["fieldClasses"].clear()) == ["C6"]


def case_live_reads_every_sentence():
    pharmacy, pins, statements = world()
    fetch = lambda url: (XML % LABEL).encode()  # noqa: E731
    only = ("examplol",)
    assert cc.check_live(pharmacy, pins, statements, only, fetch) == []
    missing = copy.deepcopy(statements)
    missing["agents"]["examplol"]["statements"].pop(1)
    assert [f[:2] for f in cc.check_live(pharmacy, pins, missing, only, fetch)] == ["L2"]
    reworded = copy.deepcopy(statements)
    reworded["agents"]["examplol"]["statements"][0]["quote"] = "taking pimozide daily"
    assert "L1" in [f[:2] for f in cc.check_live(pharmacy, pins, reworded, only, fetch)]
    try:
        cc.check_live(pharmacy, pins, statements, only, lambda url: None)
    except drift.CouldNotCheck:
        pass
    else:
        raise AssertionError("a label that cannot be read must not pass")


def case_live_never_reads_another_revision():
    # Every statement is still in the new text, so only the hash can tell the two apart.
    pharmacy, pins, statements = world()
    fetch = lambda url: (XML % (LABEL + " Pregnancy.")).encode()  # noqa: E731
    assert [f[:2] for f in cc.check_live(pharmacy, pins, statements, ("examplol",), fetch)] == ["L3"]


def case_live_short_statements_count():
    pharmacy, pins, statements = world()
    text = LABEL + " Pregnancy. Coma."
    pins["agents"]["examplol"]["sections"]["4"] = section_hash(text)
    fetch = lambda url: (XML % text).encode()  # noqa: E731
    lines = cc.check_live(pharmacy, pins, statements, ("examplol",), fetch)
    assert [f[:2] for f in lines] == ["L2", "L2"] and "pregnancy" in lines[0] and "coma" in lines[1]


if __name__ == "__main__":
    for name, case in sorted(globals().items()):
        if name.startswith("case_"):
            case()
    print("test_check_contraindications.py: OK")
