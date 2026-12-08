import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseEditorialV2 } from '../scripts/editorial/markdown-v2.js';
import { renderEditorialV2 } from '../scripts/editorial/render-v2.mjs';

const bytes = await readFile(new URL('../scripts/editorial/editorial-v2-corpus.json', import.meta.url));
const corpus = JSON.parse(bytes.toString('utf8'));
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const imageHash = 'a'.repeat(64);

test('sandbox copies the exact backend v2 parser and authoritative corpus', async () => {
  assert.equal(sha(bytes), '5fcd0afa1f819a78b78175be0862e8c09564ca8e0e2c4e9b254bec2d743a339d');
  assert.equal(sha(await readFile(new URL('../scripts/editorial/markdown-v2.js', import.meta.url))), 'e5565958f862201daeb0ac79e7ddd6e9f43cea171d2d5ac3cb361d92cdedc92e');
});

test('sandbox v2 renderer admits the shared corpus and rejects every unsafe case', () => {
  for (const fixture of corpus.cases) {
    const captured = new Map(fixture.assets.filter(a => a.kind === 'image').map(a => [a.path, `editorial-state-assets/${imageHash}.png`]));
    const record = { body: fixture.source, assets: fixture.assets };
    if (!fixture.accept) { assert.throws(() => renderEditorialV2(record, captured), fixture.id); continue; }
    assert.deepEqual(parseEditorialV2(fixture.source, fixture.assets).children.map(node => node.type), fixture.blocks, fixture.id);
    const html = renderEditorialV2(record, captured);
    assert.doesNotMatch(html, /<script|javascript:|\{\{/iu, fixture.id);
    if (fixture.id === 'headings') assert.match(html, /<h3>First<\/h3>\n<h4>Second<\/h4>\n<h5>Third<\/h5>/u);
    if (fixture.id === 'lists-quote') assert.match(html, /<ul>.*<ol>.*<blockquote>/su);
    if (fixture.id === 'table') assert.match(html, /<table><thead>.*<tbody>/su);
    if (fixture.id === 'image') assert.match(html, new RegExp(`src="editorial-state-assets/${imageHash}\\.png"`, 'u'));
  }
});

test('v2 image capture and caption are state or national local bytes only', () => {
  const path = `images/${imageHash}.png`;
  const record = { body: `![Diagram](${path})\n`, assets: [{ kind: 'image', path, caption: 'A < unsafe caption' }] };
  assert.throws(() => renderEditorialV2(record, new Map([[path, `editorial-state-assets/${imageHash}.png`]])));
  record.assets[0].caption = 'A plain caption';
  for (const prefix of ['editorial-state-assets', 'editorial-assets']) {
    const html = renderEditorialV2(record, new Map([[path, `${prefix}/${imageHash}.png`]]));
    assert.match(html, /<figcaption>A plain caption<\/figcaption>/u);
  }
  for (const url of ['https://outside.test/a.png', '../private/a.png', `editorial-state-assets/${'b'.repeat(64)}.png`]) assert.throws(() => renderEditorialV2(record, new Map([[path, url]])));
});
