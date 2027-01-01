// A `node --test` reporter for bin/expiring_tests.py: one JSON line per test, then {"end":true}.
// The last line is what proves the run finished; a run cut short never prints it.
export default async function* outcomes(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    yield JSON.stringify({
      file: data.file, line: data.line, name: data.name, ok: type === 'test:pass',
      // A parent that only relays a failed child is not a failure of its own.
      counts: data.skip === undefined && data.todo === undefined
        && data.details?.error?.failureType !== 'subtestsFailed',
    }) + '\n';
  }
  yield '{"end":true}\n';
}
