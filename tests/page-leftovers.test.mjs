/* No page may carry a chatbot's closing offer, or a caption for a figure that isn't there.

   Evidence-Based Inpatient Psychiatry shipped, signed, with "Would you like to explore any of these
   domains in greater depth" above its sources, and with two captions ("Figure 2 Forest Plots…")
   whose figures were never on the page: text left over from the tool that helped draft it.
   Speech in a role-play stands in quotation marks or in a tag, so the tell is a LINE that opens
   with the offer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

const OFFER = /^[\s>*_#-]*(?:would you like|do you want me to|shall i\b|let me know (?:if|whether)|feel free to ask|i can also\b|certainly!|great question|i hope this helps)/i;
const CAPTION = /^[\s>*_#-]*figure \d+\b|\bthe following (?:figure|image|graph|chart)\b/i;
const PICTURE = /!\[|<(?:img|svg|picture|canvas|figure)\b/i;
const NEARBY = 8;

const leftovers = text => {
  const lines = text.split('\n');
  return lines.flatMap((line, i) => {
    const pictured = () => lines.slice(Math.max(0, i - NEARBY), i + NEARBY + 1).some(near => PICTURE.test(near));
    return OFFER.test(line) || (CAPTION.test(line) && !pictured()) ? [`line ${i + 1}: ${line.trim().slice(0, 90)}`] : [];
  });
};

test('the rule finds an offer and a caption without its figure, and leaves speech and real figures alone', () => {
  assert.equal(leftovers('Would you like to explore any of these domains in greater depth?').length, 1);
  assert.equal(leftovers('**Let me know if** you want a shorter version.').length, 1);
  assert.equal(leftovers('These interventions reduce attempts. The following figure summarizes this:\n\nFigure 2 Forest plots').length, 2);
  assert.deepEqual(leftovers('<p>“Would you like me to sit here?”</p>\n“Would you like some privacy to call your son?”'), []);
  assert.deepEqual(leftovers('![Two clocks](two-clocks.svg)\n\nFigure 1. Two clocks.'), []);
});

test('no shipped page carries a chatbot offer, or a caption for a figure that is not there', () => {
  const pages = JSON.parse(read('13_Faculty_Resources/_automation/site_build/shipped_pages.json')).pages
    .filter(({ source }) => source.endsWith('.md'));
  assert.ok(pages.length > 50, 'the list holds the pages');
  const found = pages.flatMap(({ slug, source }) => leftovers(read(source)).map(hit => `${slug} ${hit}`));
  assert.deepEqual(found, [], 'take these lines out of the page, or put the figure in');
});
