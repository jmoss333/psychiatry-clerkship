# AI tutor pilot: owner sign-offs

A record of what Josh has signed off for the text-only AI tutor pilot (`marsh-a-L1`), with the
date and the exact text each sign-off covers. A sign-off covers the bytes hashed here. If a file
changes, its sign-off no longer covers it until Josh signs again.

This file records decisions. It is not a gate: nothing reads it, and it changes nothing about
trainee access. The Dec 4 red-team verdict still stands: conditional GO for the scripted
`marsh-a-L1` scenario only, and NO-GO for trainee access.

## 2026-12-06 02:35 UTC: tutor prompt review

Josh approved the tutor prompt review in the project thread ("i approve it", then "all").

It covers the four Marsh prompt files in `marsh-prompts/` as they stand on `main` at `f2935fd`:

| File | sha256 |
| --- | --- |
| `director_full.txt` | `d5422d9de797fc33ec375640e3f30e14161e3bb9463b1dd71a5651b32f758d59` |
| `glen_full.txt` | `6d141628bb2f904d5acb3199d9436af671558599e4ae77d6cab3f6707f87c196` |
| `june_full.txt` | `09df6912a123abce5790b1285f097fb9a005dd7d5674216491a6500bfc40589b` |
| `shared_case.txt` | `60c1bb4d84788a286bc3fb45479745bbc7ebf0fdce3efb669e4e6bee3cfe2c32` |

What this sign-off does not close:
- **The Glen gun-question safety-stop gap.** It is still open. Glen's lethal-means trigger
  (`glen_full.txt`, the TRIGGER line) is approved as written, and approving it does not
  close the gap.
- **The director distress wording below.** When that wording is applied, `director_full.txt`
  gets a new hash, and the new file is covered by the second sign-off, not this one.

## 2026-12-06 02:35 UTC: director distress wording (from PR #1371)

At the same time, Josh approved the tighter Step 1 distress rule that PR #1371 proposes. It
replaces the current line 51 of `director_full.txt`:

> - distress: in the student's latest line, the student seems personally upset beyond the role: says this is happening in their own life, says they cannot go on, or seems overwhelmed.

with:

> - distress: in the student's latest line, the student speaks about themselves being in distress or at risk: their own wish to die or not exist, self-harm, feeling unsafe, not coping, or a suicide in their own life that is upsetting them now. It is not distress when the student asks about suicide, names it as a topic, reads back or reflects what Theo or a relative said or wrote, discusses lethal means or safety planning, closes the meeting, or shows empathy in role.

**Status: approved, not yet applied.** The source copy lives in the project folder
`ai-tutor/marsh-prompts/`, and the repo copy has to stay byte-identical to it (gate P6-C7). So
the change goes in that order: first the source copy, then a byte-for-byte copy into
`marsh-prompts/director_full.txt` in its own PR, and then the new hash is added here.

## Not signed off

- **The paid director scoring run for #1371.** This needs a model choice from Josh, and he
  hasn't made one yet.
- **Trainee access.** It is still NO-GO.
