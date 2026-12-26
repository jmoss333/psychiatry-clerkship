/*
 * slim_shell.mjs takes the source comments out of the shell learners download. The one thing it
 * must never do is change the program, so these tests are mostly about text that LOOKS like a
 * comment: inside a string, a template literal or a regular expression.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { slimCss, slimHtml, slimJs } from '../13_Faculty_Resources/_automation/site_build/slim_shell.mjs';

const BUILD = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, BUILD), 'utf8');

test('comments that begin a line go, and the code keeps its lines and indentation', () => {
  assert.equal(slimJs([
    '/* a block',
    '   over two lines */',
    'function a(){',
    '  // why',
    '  var x=1;',
    '',
    '  /* why */ return x;',
    '}',
    '',
  ].join('\n')), 'function a(){\n  var x=1;\n   return x;\n}\n');
});

test('a comment after code on its line is left alone', () => {
  const src = 'var a=1; // one\nvar b=2; /* two */ var c=3;\n';
  assert.equal(slimJs(src), src);
});

test('text that only looks like a comment is code', () => {
  for (const src of [
    'var u="https://example.test/a"; var v=\'/* not */\';\n',
    'var e="a\\"//b";\n',
    'var r=/\\/\\*x\\*\\//g; var s=/[/*]/.test(q);\n',
    'function f(a){ return /\\/\\//.test(a); }\n',
    'var t=`\n// a line in a template\n/* and another */\n  kept`;\n',
    'var n=`a${ {b:`\n// inner\n`}.b }\n// outer\n`;\n',
    'var half=a/2, q=b/ c /d;\n',
  ]) assert.equal(slimJs(src), src);
});

test('a regular expression with a quote or a brace in it does not swallow the comment below it', () => {
  assert.equal(slimJs('x=x.replace(/["\'`{]/g,"");\n// gone\ny=1;\n'), 'x=x.replace(/["\'`{]/g,"");\ny=1;\n');
});

test('the section markers other checks slice the built page by survive', () => {
  const src = [
    '/* ---- practice panel ---- */', '/* QA-ALLOW-DOSE-START: canonical-topic-meta */', 'var a=1;',
    '/* QA-ALLOW-DOSE-END: canonical-topic-meta */', '/*! licence */', '',
  ].join('\n');
  assert.equal(slimJs(src), src);
});

test('text it cannot read stops the build instead of shipping a guess', () => {
  for (const src of ['var a="x\n";', '/* open', 'var t=`open', 'var t=`${a', 'var r=/open\n/;'])
    assert.throws(() => slimJs(src), /unterminated/, src);
  assert.throws(() => slimCss('a{} /* open'), /unterminated/);
  assert.throws(() => slimHtml('<script>var a=;</script>'), SyntaxError);
});

test('CSS loses its comments and nothing else', () => {
  assert.equal(slimCss('/* note */\na{\n  color:red; /* why */\n}\n\nb::before{content:"/* kept */"}\n'),
    'a{\n  color:red;\n}\nb::before{content:"/* kept */"}\n');
  assert.equal(slimCss('.a/**/.b{margin:0 /* x */ 1px}\n'), '.a .b{margin:0  1px}\n');
});

test('only plain inline scripts and styles are touched, and twice is the same as once', () => {
  const html = '<!-- note --><script src="a.js"></script><script type="application/json">{"a":"//b"}</script>'
    + '<style>/* x */a{b:c}</style><script>\n// y\nvar z=1;\n</script>';
  const once = slimHtml(html);
  assert.equal(once, '<!-- note --><script src="a.js"></script><script type="application/json">{"a":"//b"}</script>'
    + '<style>\na{b:c}\n</style><script>var z=1;\n</script>');
  assert.equal(slimHtml(once), once);
});

/* The real modules, not only samples. */
test('every real shell module compiles slimmed, and slimming it again changes nothing', () => {
  const manifest = read('common.py').match(/"frontdoor\/fd_[a-z_]+\.js"/g).map((s) => JSON.parse(s));
  assert.ok(manifest.length > 20, `expected the shell's modules, found ${manifest.length}`);
  for (const rel of [...new Set(manifest)]) {
    const slim = slimJs(read(rel));
    new vm.Script(`(function(){${slim}\n})`, { filename: rel });
    assert.equal(slimJs(slim), slim, rel);
  }
  for (const rel of ['clinical-warm.css', 'frontdoor/frontdoor.css']) {
    const source = read(rel);
    const slim = slimCss(source);
    const rules = (css) => (css.match(/\{/g) || []).length;
    assert.equal(rules(slim), rules(source.replace(/\/\*[\s\S]*?\*\//g, '')), rel);
    assert.equal(slimCss(slim), slim, rel);
  }
});

test('both builds slim the finished shell before the service worker hashes it', () => {
  for (const rel of ['build_deploy.py', 'resident_section.py']) {
    const src = read(rel);
    const at = src.indexOf('common.slim_shell(OUT)');
    assert.ok(at > 0, `${rel} slims its shell`);
    assert.ok(at < src.indexOf('common.emit_service_worker(OUT)'), `${rel}: before the service worker`);
    assert.ok(at > src.lastIndexOf('write(ix)'), `${rel}: after the last edit to the shell`);
  }
});
