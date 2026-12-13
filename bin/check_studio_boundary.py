#!/usr/bin/env python3
"""Keep the private Practice Studio out of this public repository.

GATE (docs/agent-guide/safety-content.md; gate rule G-1/G-2). required: false until the owner
says otherwise — it runs in the pre-commit gate, in bin/verify.sh (so in the pre-push hook) and
as a ci.yml step.

REAL PROPERTY. No tracked file, no staged blob and no commit in the range being pushed carries
any of the following, by path or by content:

  private-host    a host name under the hosting domain the owner's private teaching sites
                  are served from (any subdomain: the rule names the domain, never a site)
  project-id      that platform's project identifier (its fixed prefix followed by hex)
  studio-media    one of the studio's 151 recordings and images, by IDENTITY: the first ten
                  hex digits of the file's SHA-256 together with its exact byte length, read
                  from the bytes or from a Git-LFS pointer's oid and size
  studio-media-name  a path or a reference that ends in one of the studio's 150 media file
                  names (folder/name.ext), compared as a salted hash
  voice-id        an ElevenLabs voice identifier: a 20-character identifier in a voice
                  context (a voice-id key, a voices/ or text-to-speech/ URL segment), or any
                  token whose hash is in VOICE_ID_SHA

Inputs: `git ls-files` and the working tree (default); the index (--staged); every commit from
the merge-base with --range's base to HEAD (--range). The range mode exists because a secret
added in one commit and deleted in the next is in public history and in neither tree.

WHY. The repository is public from the first draft pull request (decisions.json,
public-repo-no-per-person-records). The studio's recordings include a cloned faculty voice and
its portraits are unpublished; its address and project identifier are private. Nothing here
needs them: the Library takes the studio's teaching as text, one case at a time.

WHAT IT DOES NOT CHECK. Studio WORDING (text ported on purpose is content review's business);
the built sites (they are assembled from tracked files, which are checked); pull-request
titles, bodies and commit messages; a recording that was re-encoded, trimmed or re-recorded
after 2026-12-12 (its identity changes: the name rule is the second net, and the lists below
need a refresh after any re-recording); history older than --range's base (searched by hand on
2026-12-12: no hit for the host domain in any ref).

# proxy: studio-media-name compares names, not bytes, because a re-encoded copy has a new
# hash and the studio's own bytes are never on this machine to re-hash (expires 2027-06-30:
# refresh MEDIA_IDENTITY from the studio's then-current assets and re-decide).

NOTHING HERE NAMES THE STUDIO. The host and prefix patterns are assembled from pieces so this
file passes itself; media names are stored only as salted hashes; identity entries are hash
prefixes and byte counts. A finding never echoes the matched text: CI logs are public too.

KNOWN-MISS FIXTURES (--self-test builds each in a scratch repository and requires exit 1):
  KM-1 a host under the hosting domain in a markdown file      KM-2 a project identifier in JSON
  KM-3 a file whose hash prefix and size are listed            KM-4 the same file as an LFS pointer
  KM-5 a listed media name as a path, and as a reference       KM-6 a voice id beside a voice key
  KM-7 a host added in one commit and removed in the next (tree clean, --range must fail)
and requires exit 0 for a tree of look-alikes (other hosts, Library media, voice NAMES).

Exit 0 clean, 1 a finding, 2 could not check (git failed, or nothing was examined).

    python3 bin/check_studio_boundary.py                      # tracked tree
    python3 bin/check_studio_boundary.py --staged             # the index (pre-commit gate)
    python3 bin/check_studio_boundary.py --range origin/main  # every commit since the merge-base
    python3 bin/check_studio_boundary.py --self-test
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Assembled from pieces so that this file, and any diff that shows it, passes the rule.
_DOMAIN = "chat" + "gpt" + "." + "site"
_PROJECT_PREFIX = "app" + "g" + "prj" + "_"
HOST_RE = re.compile(r"(?<![A-Za-z0-9-])(?:[A-Za-z0-9-]+\.)+" + re.escape(_DOMAIN) + r"(?![A-Za-z0-9-])", re.I)
PROJECT_RE = re.compile(re.escape(_PROJECT_PREFIX) + r"[0-9a-f]{8,}", re.I)
VOICE_CONTEXT_RE = re.compile(
    r"(?:voice[_-]?ids?|voices/|text-to-speech/|speech-to-speech/)[^A-Za-z0-9]{0,12}"
    r"([A-Za-z0-9]{20})(?![A-Za-z0-9])",
    re.I,
)
TOKEN20_RE = re.compile(r"(?<![A-Za-z0-9])[A-Za-z0-9]{20}(?![A-Za-z0-9])")
MEDIA_REF_RE = re.compile(r"[A-Za-z0-9_-]+/[A-Za-z0-9_-]+\.(?:mp3|webp)(?![A-Za-z0-9])", re.I)

SALT = "clerkship-studio-boundary-v1"
MEDIA_EXTS = (".mp3", ".webp", ".m4a", ".wav", ".ogg", ".mp4", ".png", ".jpg", ".jpeg",
              ".svg", ".glb", ".gltf")
TEXT_EXTS = (".md", ".html", ".htm", ".js", ".mjs", ".cjs", ".json", ".py", ".txt", ".css",
             ".yml", ".yaml", ".toml", ".sh", ".csv", ".svg", ".xml", ".ts", ".webmanifest", "")
MAX_TEXT_BYTES = 8 * 1024 * 1024
LFS_HEADER = b"version https://git-lfs"
LFS_OID_RE = re.compile(rb"^oid sha256:([0-9a-f]{64})$", re.M)
LFS_SIZE_RE = re.compile(rb"^size (\d+)$", re.M)

# Voice identifiers the owner has asked to be refused wherever they appear, context or not, as
# salted hashes (salted()). Empty on 2026-12-12: none has been supplied.
VOICE_ID_SHA = frozenset(())

# First ten hex digits of SHA-256, a colon, the byte length. Measured in the owner's signed-in
# browser on 2026-12-12 (135 recordings, 16 images); no studio file was saved to do it.
MEDIA_IDENTITY = frozenset((
    "006ce9a543:99517", "028b58c67a:57408", "03022bbf1f:72089", "040813c948:78724", "073468ccc4:42100",
    "0735200186:53647", "0e3f004c80:76843", "0eab07b12b:170170", "114dc7473b:58923", "128809c762:35883",
    "1847c0c532:44870", "18c781f844:51139", "1b3616b10a:70261", "1c3ceb5762:60230", "1d5cf1683b:307",
    "1ec158e972:717052", "2058fec18b:73552", "2127c58be4:45026", "21abd08f54:64043", "223d46dafa:49885",
    "23844d6d0c:73709", "23e73389c1:58349", "27dc312ec4:77574", "29bed58717:66237", "2d3dbc7bb9:269898",
    "2df0b4cf98:62424", "2f234ca337:77574", "327e479837:220016", "32f23ad871:37033", "3378e26ab3:84157",
    "340d1eb0de:44870", "35ab6889c0:151004", "374c02e6ea:23867", "37de0ee069:60230", "417d0bf36f:83426",
    "41c21ffbec:108660", "4300daa2b2:88180", "43fe76e76e:57094", "44a5ebc36a:50146", "459c89125e:38809",
    "46d6a7376c:60752", "49553fe59d:70574", "4a7b4e28e0:62110", "4c940f348f:61170", "4d46c5e90e:42989",
    "4e2ed60cba:55214", "50cb848bb1:71357", "50faea8214:22613", "5398e391c5:34525", "55e363fd62:167606",
    "58aabc42cd:57094", "58d658081e:70432", "5a18657564:73709", "5b847dd805:67126", "5c5f8796df:76530",
    "602356294e:40795", "604824d8ee:58976", "61df2d4adc:97846", "62d5db27ce:66186", "632aeb12c3:84523",
    "659fad15f6:106310", "6638f20803:83060", "665b2e9c57:51139", "6802231f86:56468", "683c36c539:70260",
    "69ccde979e:164578", "6a90dcdee9:32226", "6adaf1be64:110854", "6d19a7156a:28569", "6de2655220:42048",
    "70fddc3905:30763", "71836f53b4:70626", "736b63b1ea:33585", "74385f7150:65245", "7564b583a6:98420",
    "7735ca3bed:59289", "78e817deeb:58976", "7f975651cd:95494", "8182e2d93b:49885", "846317b571:69007",
    "84f0cccdb1:136266", "886e9e005b:113206", "8904d08a15:103174", "8b321251a0:83060", "8ceaea8341:51766",
    "8f5ace8112:94084", "8f85eba590:166478", "94cc1c42e2:35883", "95d376a587:53647", "9aa140582f:110854",
    "9bc517801f:92569", "9d79eb428e:67126", "9f6ea4119c:57408", "a0495a3961:102548", "a0854aa180:37346",
    "a107667b99:73552", "a19f066e0c:197934", "a517ab350d:84367", "af9521ebf0:108660", "b1ca84902f:86352",
    "b421c0726e:67700", "b92c0501d9:134626", "b9a8e21522:42832", "ba61bf0dc1:150988", "bbfa152989:107563",
    "bd58f22784:66813", "bdbd6d2a15:97846", "be22fe871a:66186", "c3a04fc274:91472", "c6778fffda:85620",
    "c7ce4f9971:32644", "cc8c01ed0b:70626", "cf91e43e03:152192", "d0921b1602:72768", "d0ab3c8152:41734",
    "d111d65010:57094", "d296070d2e:62424", "d36fa7a265:166468", "d4cd75fd48:92934", "d5bdd69a04:49885",
    "d65a2cadcb:55528", "d6d739fab0:86248", "d79e9f2d2e:52340", "d7c5c32319:101712", "d899e8c08a:83426",
    "da33512f81:52706", "da7be7a8a9:60230", "dbd1f5824c:70992", "dbfceac681:64409", "dec331de78:52340",
    "df8e3549b9:84367", "e1e4cdb873:69947", "e32bce871d:48004", "e44c65154e:39227", "e785b82cc6:51766",
    "e79ee86ff3:68432", "e93a0329fb:88128", "e94f9b6026:77470", "e9fdf30be1:61483", "ede5eb2935:44294",
    "effaa75ca7:82329", "f0d3c4a2d0:105003", "f1d47589bc:35517", "f38c93392e:62424", "f3d2881c57:169846",
    "f3dd091b98:73709", "f438fe58d8:61170", "f572555332:95129", "fbed58ccd2:75014", "fd2ab7809f:100614",
    "ff5f054c9b:43563",
))

MEDIA_NAME_SHA = frozenset((
    "00b55ad383dadd90", "00c3a87c0acdac68", "011eb45f98979d52", "026603e99e91ead9", "0467e4682e2723c6",
    "061ea9fd607f6c17", "080ce88584b33ba3", "0a6111fe06965375", "0ad4c16ffbedf1c1", "0d598098b587f928",
    "0d957a1997bb25c8", "0e0ce60974ad6c82", "14d0b8bf450c470c", "15d9fe55f6621244", "19a27b20a0f85a6f",
    "19f28503f1c44775", "1bb79b9bd8525531", "1f9ab6ec50ce62a1", "212e32ac2abf4ba2", "246c0ea4fb55856c",
    "24d50f3b6cae5833", "2503189a6595649a", "257ab0b1854d0098", "2986943c94ccc1ab", "2b9c51e97a7eab16",
    "2c4c6891fe0064d2", "2cc6ae2f7f3b860d", "2d5bdbc06affd752", "2e9d6979341efc16", "338b24f70bb49238",
    "37b32634df777d33", "381e89b49048226f", "38ff2d6f92455535", "3af05ff2d0a86cf9", "3d1ba65bf6fd8e55",
    "3d3bd907d1ee329a", "3f6a2f29b40707b0", "3ff9373d9186c277", "4084a63156404aef", "42f5eef6f1463fb6",
    "4643280fdacf3db7", "47158188111ea665", "4727fccffc131e37", "4ac99374fc441896", "4c3a52d934430ab0",
    "4d695f829e5ab570", "4efd72f0f61703bf", "4f9e41f4d3375137", "50ace99f115d2c91", "5469bc53392c9760",
    "548e59e0a7f6aa6a", "54fbe0d1e55d2195", "551f5cf3d70fb970", "5732a5c7df5d4a1a", "5999bce4d6eedb9a",
    "5c5f83a35f79c1ed", "5c8f64190cac093a", "5dc729ebe6ca9aed", "5dc7a3b47f72f89e", "5e585ae98d1c941c",
    "5ef397db7f7c56a9", "621cb302d29ff6a1", "63e430b921a6027c", "65128daff32a89da", "670ccb364796878c",
    "67f2eb9f6fc11042", "6a07ff3e29d1d46c", "6a178c6e6cf4aec5", "708787c49be12378", "7207e8aa7954f92a",
    "76e5ce209ed53cc1", "77ec04335c400224", "7964f47b9981d729", "796a7f42726a483e", "7988a81e77059e93",
    "7db0f65fdb85f1cc", "8190560aef60c13e", "830bf03e86540373", "8a1d75535ede924b", "8bf9ace6ac9da4b6",
    "8f44a7a76a568653", "8f7a5a2382e0f8de", "9088070810e3fce1", "91b4155332d061b9", "922298399787215e",
    "92947f753867f138", "93a78c60e9a16a63", "93b1e32425520d73", "93fea58316982aca", "97f2f0d92bc26c62",
    "98b9863136ecb6df", "9a0930d3ce02eb90", "9cb24b5ec25b9e30", "9ce576a9a1c2005a", "9d1ebff68f8410ae",
    "9e483a72cdb86ffd", "a01bad4a7988c118", "a0da77e3294fe408", "a2d4b9504d16bc7e", "a4b9d3b209ec9267",
    "a69e8ae48dbff183", "aa4f31be67a477d3", "ab0faabfb7444578", "ad9888d1f1423aaa", "b3628a9703d864ff",
    "b38fdf5dfca2bb54", "ba93da93e0fb8f57", "bb207bafc22e6ddc", "bb643b56b97ad084", "bd2161bcf5221a8d",
    "bdd8f9b5273a4a5d", "be081a3706ba3a34", "bf93d05573cee15f", "bfc5e9e65819cfd6", "c05013776c1bf847",
    "c495298b1ee18ca2", "c5c6f5f95757386a", "c98740e63cc9a718", "c9fc1a21ace3d324", "ccac6ad7f2cb2cec",
    "cd08a8c050b5b3de", "d12e4a6f5f7f424a", "d1a46fa09fadb98e", "d2a21b350ea391a5", "d31e8ce157e68613",
    "d42362e6e986d013", "d514cccebbd8ce1f", "d5afb64588272e01", "d6ca21c660fce014", "da73ad654cf4e59a",
    "db4a4c9171a2d7c7", "dd2affe83276ba02", "dd6f0c2aa426f337", "dd788cd269e68ae8", "e33a851db3af3a31",
    "e3c5a4209f1d1e93", "e7635c17d80464ce", "e7ba10dc14ed9a79", "e82396a9d2d9827e", "ea02c92ffbf66592",
    "ec39561a904daac9", "ed11724425ac3236", "f13c1ec680e9f03a", "f2f99040da56345b", "f3c9392cd570e4bb",
    "f5b872b232006580", "f5d835e494dff028", "f651d074194a26d2", "f877e8a813338d16", "ff940ab9e06c45e8",
))


def salted(value: str) -> str:
    return hashlib.sha256((SALT + "|" + value.lower()).encode("utf-8")).hexdigest()[:16]


def looks_like_id(token: str) -> bool:
    """A 20-character identifier, not a 20-letter word or a 20-digit number."""
    return any(c.isdigit() for c in token) and any(c.isalpha() for c in token)


def media_name_listed(ref: str) -> bool:
    """True when the last two segments of a path or reference are a listed studio media name."""
    parts = ref.replace("\\", "/").split("/")
    return len(parts) >= 2 and salted("/".join(parts[-2:])) in MEDIA_NAME_SHA


def find_in_path(rel: str) -> list[str]:
    rules = []
    if HOST_RE.search(rel):
        rules.append("private-host")
    if PROJECT_RE.search(rel):
        rules.append("project-id")
    if media_name_listed(rel):
        rules.append("studio-media-name")
    return rules


def find_in_text(text: str) -> list[tuple[int, str]]:
    """(line number, rule) for every hit. The matched text is deliberately not returned."""
    hits = []
    for number, line in enumerate(text.splitlines(), 1):
        if HOST_RE.search(line):
            hits.append((number, "private-host"))
        if PROJECT_RE.search(line):
            hits.append((number, "project-id"))
        if any(media_name_listed(m.group(0)) for m in MEDIA_REF_RE.finditer(line)):
            hits.append((number, "studio-media-name"))
        if any(looks_like_id(m.group(1)) for m in VOICE_CONTEXT_RE.finditer(line)) or (
            VOICE_ID_SHA and any(salted(m.group(0)) in VOICE_ID_SHA for m in TOKEN20_RE.finditer(line))
        ):
            hits.append((number, "voice-id"))
    return hits


def find_in_bytes(data: bytes) -> list[str]:
    """Identity of a media file: from a Git-LFS pointer's oid and size, else from the bytes."""
    if data.startswith(LFS_HEADER):
        oid, size = LFS_OID_RE.search(data), LFS_SIZE_RE.search(data)
        if not (oid and size):
            return []
        key = "%s:%d" % (oid.group(1).decode()[:10], int(size.group(1)))
    else:
        key = "%s:%d" % (hashlib.sha256(data).hexdigest()[:10], len(data))
    return ["studio-media"] if key in MEDIA_IDENTITY else []


def scan_blob(rel: str, data: bytes) -> list[str]:
    """Every finding for one file, as printable lines. Never echoes the matched text."""
    out = ["%s: [%s] in the path" % (rel, rule) for rule in find_in_path(rel)]
    suffix = Path(rel).suffix.lower()
    if suffix in MEDIA_EXTS or data.startswith(LFS_HEADER):
        out += ["%s: [%s]" % (rel, rule) for rule in find_in_bytes(data)]
    if suffix in TEXT_EXTS and len(data) <= MAX_TEXT_BYTES and b"\0" not in data[:8192]:
        text = data.decode("utf-8", "replace")
        out += ["%s:%d: [%s]" % (rel, line, rule) for line, rule in find_in_text(text)]
    return out


# ─── git ─────────────────────────────────────────────────────────────────────────────────────

def clean_env() -> dict:
    """A fixture must never inherit the calling repository (the 2026-09-24 core.bare incident):
    inside a hook GIT_DIR outranks cwd. Keep GIT_INDEX_FILE: `git commit -a` stages into a
    temporary index and --staged has to read that one."""
    env = dict(os.environ)
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_PREFIX", "GIT_COMMON_DIR",
                "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
        env.pop(key, None)
    return env


class GitError(Exception):
    pass


def git(root: Path, *args: str, env: dict | None = None) -> bytes:
    proc = subprocess.run(["git", *args], cwd=root, capture_output=True, timeout=300,
                          env=env if env is not None else os.environ.copy())
    if proc.returncode != 0:
        raise GitError("git %s: %s" % (" ".join(args), proc.stderr.decode("utf-8", "replace").strip()))
    return proc.stdout


def names(raw: bytes) -> list[str]:
    return [p for p in raw.decode("utf-8", "surrogateescape").split("\0") if p]


def scan_tree(root: Path) -> tuple[int, list[str]]:
    findings, examined = [], 0
    for rel in names(git(root, "ls-files", "-z")):
        path = root / rel
        if path.is_symlink() or not path.is_file():
            continue  # a deleted-but-tracked file is `git status`'s business; a symlink has no bytes of its own
        examined += 1
        findings += scan_blob(rel, path.read_bytes())
    return examined, findings


def scan_staged(root: Path) -> tuple[int, list[str]]:
    findings, examined = [], 0
    for rel in names(git(root, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")):
        examined += 1
        findings += scan_blob(rel, git(root, "show", ":" + rel))
    return examined, findings


def scan_range(root: Path, base: str) -> tuple[int, list[str]]:
    merge_base = git(root, "merge-base", base, "HEAD").decode().strip()
    commits = git(root, "rev-list", "--reverse", merge_base + "..HEAD").decode().split()
    findings, examined, seen = [], 0, set()
    for commit in commits:
        raw = git(root, "diff-tree", "--no-commit-id", "--name-only", "--diff-filter=ACMR",
                  "-r", "-m", "-z", "--root", commit)
        for rel in names(raw):
            blob = git(root, "rev-parse", "%s:%s" % (commit, rel)).decode().strip()
            if (blob, rel) in seen:
                continue
            seen.add((blob, rel))
            examined += 1
            for line in scan_blob(rel, git(root, "cat-file", "blob", blob)):
                findings.append("%s %s" % (commit[:10], line))
    return examined, findings


# ─── self-test ───────────────────────────────────────────────────────────────────────────────

def self_test() -> int:
    env = clean_env()
    env.pop("GIT_INDEX_FILE", None)
    env.update(GIT_AUTHOR_NAME="fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
               GIT_COMMITTER_NAME="fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull)
    failures = []

    def expect(label, got, want):
        if got != want:
            failures.append("%s: expected %s, got %s" % (label, want, got))

    def run(root, mode, base=None):
        if mode == "tree":
            _, found = scan_tree(root)
        elif mode == "staged":
            _, found = scan_staged(root)
        else:
            _, found = scan_range(root, base)
        return found

    def g(root, *args):
        return git(root, *args, env=env)

    host = "practice-rooms.example-owner." + _DOMAIN
    project = _PROJECT_PREFIX + "0123456789abcdef0123456789abcdef"
    voice = "Ab3dEf6hIj9kLm2nOp5q"
    payload = b"studio-boundary known-miss fixture, not a recording\n"
    identity = "%s:%d" % (hashlib.sha256(payload).hexdigest()[:10], len(payload))
    pointer = ("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n"
               % (hashlib.sha256(payload).hexdigest(), len(payload))).encode()
    listed_name = "wardroom/fixture-line.mp3"
    seeds = {
        "KM-1 private-host": ("notes/plan.md", ("See https://%s/index.html for the lesson.\n" % host).encode(), "private-host"),
        "KM-2 project-id": ("data/shell.json", ('{"projectId":"%s"}\n' % project).encode(), "project-id"),
        "KM-3 studio-media bytes": ("audio/renamed.mp3", payload, "studio-media"),
        "KM-4 studio-media LFS pointer": ("audio/pointer.m4a", pointer, "studio-media"),
        "KM-5a studio-media-name path": ("site/" + listed_name, b"not the same bytes\n", "studio-media-name"),
        "KM-5b studio-media-name reference": ("page.html", ('<audio src="%s"></audio>\n' % listed_name).encode(), "studio-media-name"),
        "KM-6 voice-id": ("config/voices.json", ('{"voice_id": "%s"}\n' % voice).encode(), "voice-id"),
    }
    lookalikes = {
        "docs/hosts.md": b"Preview at https://une-ms3-psychiatry.netlify.app and https://chatgpt.com/ only.\n",
        "tools/voices.json": b'{"voice": "narrator-warm", "voiceName": "calm clinician", "id": "case-ray-01"}\n',
        "03_Core/illustrations/mara-kitchen.webp": b"a library illustration, different bytes\n",
        "03_Core/audio/opening.mp3": b"a library recording, different bytes\n",
        "notes/words.md": b"Electroencephalographic and 12345678901234567890 are not identifiers.\n",
    }

    global MEDIA_IDENTITY, MEDIA_NAME_SHA
    saved = (MEDIA_IDENTITY, MEDIA_NAME_SHA)
    MEDIA_IDENTITY = MEDIA_IDENTITY | {identity}
    MEDIA_NAME_SHA = MEDIA_NAME_SHA | {salted(listed_name)}
    try:
        with tempfile.TemporaryDirectory(prefix="studio-boundary-") as tmp:
            root = Path(tmp)
            g(root, "init", "-q", "-b", "main")

            def write(rel, data):
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                (root / rel).write_bytes(data)

            for rel, data in lookalikes.items():
                write(rel, data)
            g(root, "add", "-A")
            expect("look-alikes, staged", run(root, "staged"), [])
            g(root, "commit", "-q", "-m", "look-alikes")
            base = g(root, "rev-parse", "HEAD").decode().strip()
            expect("look-alikes, tree", run(root, "tree"), [])

            for label, (rel, data, rule) in seeds.items():
                write(rel, data)
                g(root, "add", "-A")
                staged = run(root, "staged")
                if not any("[%s]" % rule in line and line.startswith(rel) for line in staged):
                    failures.append("%s: --staged did not report [%s] on %s (got %s)" % (label, rule, rel, staged))
                tree = run(root, "tree")
                if not any("[%s]" % rule in line and line.startswith(rel) for line in tree):
                    failures.append("%s: the tree scan did not report [%s] on %s (got %s)" % (label, rule, rel, tree))
                for line in staged + tree:
                    if host in line or project in line or voice in line:
                        failures.append("%s: a finding echoed the matched text" % label)
                g(root, "rm", "-q", "-f", "--cached", rel)
                (root / rel).unlink()
                expect("%s removed, staged" % label, run(root, "staged"), [])
                expect("%s removed, tree" % label, run(root, "tree"), [])

            # KM-7: added in one commit, removed in the next. Both trees are clean; history is not.
            rel, data, rule = seeds["KM-1 private-host"]
            write(rel, data)
            g(root, "add", "-A")
            g(root, "commit", "-q", "-m", "scratch: seed")
            g(root, "rm", "-q", rel)
            g(root, "commit", "-q", "-m", "scratch: remove the seed")
            expect("KM-7 tree after removal", run(root, "tree"), [])
            ranged = run(root, "range", base)
            if not any("[%s]" % rule in line for line in ranged):
                failures.append("KM-7: --range did not report the host that was added and then removed (got %s)" % ranged)
    finally:
        MEDIA_IDENTITY, MEDIA_NAME_SHA = saved

    if failures:
        print("check_studio_boundary --self-test: FAIL")
        for line in failures:
            print("  " + line)
        return 1
    print("check_studio_boundary --self-test: OK — %d known-miss fixtures fail as expected in every mode they apply to; look-alikes pass" % (len(seeds) + 1))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--staged", action="store_true", help="scan the index (pre-commit)")
    mode.add_argument("--range", metavar="BASE", help="scan every commit from merge-base(BASE, HEAD) to HEAD")
    mode.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    try:
        top = Path(git(Path.cwd(), "rev-parse", "--show-toplevel").decode().strip())
        if args.staged:
            what, (examined, findings) = "staged file(s)", scan_staged(top)
        elif args.range:
            what, (examined, findings) = "blob(s) in commits since %s" % args.range, scan_range(top, args.range)
        else:
            what, (examined, findings) = "tracked file(s)", scan_tree(top)
    except (GitError, OSError, subprocess.TimeoutExpired) as exc:
        print("check_studio_boundary: COULD NOT CHECK — %s" % exc)
        return 2
    for line in findings:
        print("STUDIO-BOUNDARY " + line)
    if findings:
        print("check_studio_boundary: FAIL — %d finding(s) in %d %s. The private Practice Studio's "
              "address, identifiers, recordings and images never enter this public repository; port "
              "teaching as text only. Remove the item (and rewrite the commit if it was committed)."
              % (len(findings), examined, what))
        return 1
    if examined == 0 and not (args.staged or args.range):
        print("check_studio_boundary: COULD NOT CHECK — no tracked file was examined")
        return 2
    print("check_studio_boundary: OK — 0 findings in %d %s" % (examined, what))
    return 0


if __name__ == "__main__":
    sys.exit(main())

