// What landed on main, and when (2026-12-29). Shared by the two change views of attest.mjs.
//
// Main takes merge commits, so a page's file history names the steps INSIDE a pull request, most
// of them without its number, each dated when it was written and not when main got it. A
// reviewer needs the opposite: one entry per pull request, dated when it landed. Only GitHub
// knows which merged pull request brought a commit, so it is asked. A commit it names none for
// keeps an entry of its own; a question it does not answer leaves the page unchecked, never clean.
//
// Read-only. A module of its own because attest.mjs is held at its line count.

import { commitSummary } from '../../../change-history.mjs';

export const HISTORY_PAGE = 100;
// How long before a signing day a change that landed after it may have been written. The
// longest wait on main between September and December 2026 was 34 days (#1272). A change whose
// every step on a page is older than this would not be found.
const WRITTEN_AHEAD_DAYS = 60;
const MAX_LOOKUPS = 300;
const LOOKUP_CONCURRENCY = 10;
const VERSION_PAGE = 50;
const MAX_NOMINATED = 5;

// Keyed by fetch implementation, like attest.mjs's diff cache. A merged pull request never
// changes which commits it brought, nor a commit what it changed, so an answer cannot go
// stale; "none" and failures are not kept, and are asked again.
const ANSWERS = new WeakMap();

function answersFor(repository) {
  let answers = ANSWERS.get(repository.cacheIdentity);
  if (!answers) {
    answers = { pulls: new Map(), parents: new Map(), parts: new Map() };
    if (repository.cacheIdentity) ANSWERS.set(repository.cacheIdentity, answers);
  }
  return answers;
}

export async function mapLimit(values, limit, fn) {
  const results = new Array(values.length);
  let next = 0;
  async function worker() {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await fn(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

/**
 * sha → the merged pull request that brought it, or null when GitHub names none. A question
 * that went unanswered is absent. At most `limit` new questions a load; answers held cost none.
 */
export async function pullRequestsFor(repository, summaries, limit = MAX_LOOKUPS) {
  const { pulls } = answersFor(repository);
  const wanted = [...new Set(summaries.map(summary => summary.sha))].filter(Boolean);
  const found = new Map(wanted.filter(sha => pulls.has(sha)).map(sha => [sha, pulls.get(sha)]));
  await mapLimit(wanted.filter(sha => !found.has(sha)).slice(0, limit), LOOKUP_CONCURRENCY, async (sha) => {
    try {
      const pull = await repository.pullRequestForCommit(sha);
      if (pull) pulls.set(sha, pull);
      found.set(sha, pull);
    } catch {
      /* unanswered: absent */
    }
  });
  return found;
}

/** A commit's parents; the first is main as it was just before. Throws when unanswered. */
async function parentsOf(repository, sha) {
  const { parents } = answersFor(repository);
  if (!parents.has(sha)) parents.set(sha, (await repository.gitCommit(sha)).parents.map(parent => parent.sha));
  return parents.get(sha);
}

/** The summary under its pull request's name, address and landing date. */
export function namedByPull(summary, pull) {
  return {
    ...summary,
    pr: pull.number,
    title: pull.title || summary.title,
    url: pull.url || summary.url,
    date: pull.mergedAt || summary.date,
  };
}

/**
 * sha → the change a reviewer is shown for that commit; `placed` when its date is the day it
 * landed. All of a pull request's commits become the one commit it landed as, when that
 * commit shows the whole pull request: a squash, or a merge commit, whose first parent is main
 * as it was just before. A rebased pull request has no such commit (its last one shows only the
 * last step), so there each commit stays itself. Unanswered commits are absent.
 */
export async function landedChanges(repository, summaries) {
  const pulls = await pullRequestsFor(repository, summaries);
  const { parents } = answersFor(repository);
  const landings = new Set([...pulls].filter(([sha, pull]) => pull?.mergeCommitSha && pull.mergeCommitSha !== sha)
    .map(([, pull]) => pull.mergeCommitSha));
  await mapLimit([...landings], LOOKUP_CONCURRENCY, sha => parentsOf(repository, sha).catch(() => null));
  const landed = new Map();
  for (const summary of summaries) {
    const pull = pulls.get(summary.sha);
    const landing = pull?.mergeCommitSha;
    if (pull === null) {
      landed.set(summary.sha, { ...summary, placed: false });
    } else if (pull && (landing === summary.sha || parents.get(landing)?.length > 1)) {
      landed.set(summary.sha, { ...namedByPull(summary, pull), sha: landing, placed: true });
    } else if (pull && (!landing || parents.has(landing))) {
      landed.set(summary.sha, { ...summary, pr: null, date: pull.mergedAt, placed: true });
    }
  }
  return landed;
}

/** Where a page's file histories start, so that a change written before `at` is seen too. */
export function historyStart(at) {
  const start = new Date(`${at}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - WRITTEN_AHEAD_DAYS);
  return start.toISOString().replace('.000Z', 'Z');
}

/**
 * What landed on or after the day `at`, each change once. Null when that is not known: a
 * commit went unanswered, or was written before that day and GitHub cannot say when it landed.
 */
export function changesSince(landed, summaries, at) {
  const dayStart = `${at}T00:00:00Z`;
  const changes = new Map();
  for (const summary of summaries) {
    const change = landed.get(summary.sha);
    if (!change || (!change.placed && change.date < dayStart)) return null;
    if (change.date >= dayStart) changes.set(change.sha, change);
  }
  return [...changes.values()];
}

/**
 * Of `changes` to a file every page has a part in, those that changed this page's part:
 * `textOf(doc, slug)` just before each and just after. One that GitHub does not show stays, and
 * all stay when none accounts for the difference: an entry too many costs a look, a missing
 * one hides a change. `docs` holds the versions read on this load.
 */
export async function changesToPart(repository, path, changes, slug, textOf, docs) {
  const { parts } = answersFor(repository);
  const read = (ref) => {
    const key = `${path}@${ref}`;
    if (!docs.has(key)) docs.set(key, repository.read(path, { ref }).then(file => file.json));
    return docs.get(key);
  };
  const touched = await mapLimit(changes, LOOKUP_CONCURRENCY, async ({ sha }) => {
    const key = `${path}@${sha} ${slug}`;
    try {
      if (!parts.has(key)) {
        const [before] = await parentsOf(repository, sha);
        const [then, now] = await Promise.all([before ? read(before) : {}, read(sha)]);
        parts.set(key, textOf(then, slug) !== textOf(now, slug));
      }
      return parts.get(key);
    } catch {
      return true;
    }
  });
  const own = changes.filter((change, index) => touched[index]);
  return own.length ? own : changes;
}

/**
 * The version of main the day `at` began with. GitHub lists commits by the day they were
 * written, so the newest can be a step of a pull request still open that day, whose files main
 * did not have yet. The newest commit that is itself a landing is what main had. A number
 * in a title only nominates it: a squash into another branch carries one too.
 */
export async function versionBefore(repository, branch, at) {
  const { pulls } = answersFor(repository);
  const commits = await repository.listCommits({ sha: branch, until: `${at}T00:00:00Z`, perPage: VERSION_PAGE });
  for (const { sha } of commits.map(commitSummary).filter(summary => summary.pr).slice(0, MAX_NOMINATED)) {
    const pull = pulls.get(sha) || await repository.pullRequestForCommit(sha);
    if (pull) pulls.set(sha, pull);
    if (pull?.mergeCommitSha === sha) return sha;
  }
  return typeof commits[0]?.sha === 'string' ? commits[0].sha : null;
}

/** day → versionBefore(day), asked once per distinct day. One GitHub did not answer for is absent. */
export async function versionsByDay(repository, branch, days) {
  const versions = new Map();
  await mapLimit([...new Set(days)], 4, async (at) => {
    try {
      versions.set(at, await versionBefore(repository, branch, at));
    } catch {
      /* absent: that day's pages are reported unchecked */
    }
  });
  return versions;
}
