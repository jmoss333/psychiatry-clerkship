"""How We Know says how many claims the evidence ledger holds and how they divide. Faculty sign the
page's words; the ledger keeps growing under them. So the page marks each figure
(data-ledger="claims") and each slice of its bar (data-ledger-share="mixed"), and the build fills the
marks in from evidence_annotations.json. Nothing else on the page changes, so no signature reopens.
bin/build_how_we_know.py writes the page with the same fill()."""
import re

_FIGURE = re.compile(r'(\bdata-ledger="(\w+)"[^>]*>)[^<]*')
_SHARE = re.compile(r'(\bdata-ledger-share="(\w+)" style="width:)[\d.]+')
DIRECTIONS = ("mixed", "positive", "descriptive", "negative")


class CountsError(ValueError):
    """The page does not mark exactly the figures the ledger gives."""


def figures(ledger):
    claims = [claim for source in ledger["annotations"] for claim in source.get("claims", [])]
    split = dict.fromkeys(DIRECTIONS, 0)
    for claim in claims:
        split[claim["direction"]] += 1
    return {"sources": len(ledger["annotations"]), "claims": len(claims), **split,
            "maxAgeDays": ledger["policy"]["maxAgeDays"],
            "backlog": len(ledger["policy"]["orphanBacklog"]), "updated": ledger["updated"]}


def fill(page, ledger):
    """The page with the ledger's figures of today; a page that marks none is returned as it is."""
    marked, slices = ({name for _, name in marks.findall(page)} for marks in (_FIGURE, _SHARE))
    if not marked | slices:
        return page
    now = figures(ledger)
    wrong = (marked ^ now.keys()) | (slices ^ set(DIRECTIONS))
    if wrong:
        raise CountsError("How We Know and the ledger disagree on which figures the page shows: "
                          + ", ".join(sorted(wrong)))
    page = _FIGURE.sub(lambda mark: mark[1] + str(now[mark[2]]), page)
    return _SHARE.sub(lambda mark: "%s%.2f" % (mark[1], 100 * now[mark[2]] / max(now["claims"], 1)), page)
