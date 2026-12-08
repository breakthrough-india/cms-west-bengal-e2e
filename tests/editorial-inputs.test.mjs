import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, put, commit } from './editorial-fixtures.mjs';
import { validateNationalSnapshots, sha256, stableJSON, validateBody } from '../scripts/validate-national-snapshots.mjs';
import { resolveStateInputs, pinnedEntries, parseContent } from '../scripts/resolve-state-inputs.mjs';

test('resolver pins source commits, retains state routes and excludes disabled pilot fetches', async () => {
  const f = await fixture({ enabled: false }); delete f.sources['west-bengal'];
  const lock = await f.resolve(); assert.equal(lock.sources.length, 2); assert.equal(lock.approvals.length, 0);
  assert.match(lock.sources[0].commit, /^[a-f0-9]{40}$/);
  const source = await readFile(path.join(f.root, '.editorial-build/content/news/legacy-story/index.md'), 'utf8');
  assert.match(source, /"states": \[\s*"karnataka"/); assert.doesNotMatch(source, /featureinhomepage/);
  assert.throws(() => pinnedEntries(f.sources.karnataka, 'c'.repeat(40)), /changed pinned/);
  await assert.rejects(f.resolve(), /EEXIST/);
});

test('missing source, file collisions and state routing overrides fail the build', async () => {
  const f = await fixture();
  await assert.rejects(resolveStateInputs({ siteRoot: f.root, output: path.join(f.root, '.editorial-build-missing'), stateDirectories: {}, assetReader: f.assetReader }), /Missing pinned/);
  await put(f.root, 'content/news/legacy-story/index.md', '{"title":"Main owns this path"}');
  await assert.rejects(f.resolve(), /collision/);
  const g = await fixture();
  await put(g.sources.karnataka, 'content/news/legacy-story/index.md', '---\ntitle: State\nurl: /articles/main-story/\n---\n\nHijack'); commit(g.sources.karnataka);
  await assert.rejects(g.resolve(), /cannot control build routing/);
});

test('snapshot validation rejects missing files, hash changes, unsafe mappings, corrupt bytes and draft/future records', async () => {
  const f = await fixture();
  const entry = Object.values(f.manifest.items)[0], snapshot = f.snapshots[0];
  await put(f.root, entry.snapshotPath, stableJSON({ ...snapshot, record: { ...snapshot.record, title: 'Changed' } }));
  await assert.rejects(validateNationalSnapshots(f.root, { assetReader: f.assetReader }), /hash mismatch/);
  for (const change of [s => { s.record.draft = true; }, s => { s.record.date = '2099-01-01T00:00:00Z'; }, s => { s.capturedAssets[0].key = '../private'; }, s => { s.record.body = '<script>bad</script>'; }]) {
    const s = structuredClone(snapshot); change(s); const hash = sha256(stableJSON(s)); entry.approval.snapshotSha256 = hash; entry.snapshotPath = `data/approved-state-snapshots/west-bengal/articles/science-item/${hash}.json`;
    await put(f.root, entry.snapshotPath, stableJSON(s)); await put(f.root, 'data/national-approvals.json', JSON.stringify(f.manifest));
    await assert.rejects(validateNationalSnapshots(f.root, { assetReader: f.assetReader }));
  }
  const g = await fixture();
  await assert.rejects(validateNationalSnapshots(g.root, { assetReader: async () => Buffer.from('bad') }), /checksum/);
  await assert.rejects(validateNationalSnapshots(g.root), /verified capture storage/);
  const missing = Object.values(g.manifest.items)[0]; missing.snapshotPath = missing.snapshotPath.replace(missing.approval.snapshotSha256, 'e'.repeat(64)); missing.approval.snapshotSha256 = 'e'.repeat(64);
  await put(g.root, 'data/national-approvals.json', JSON.stringify(g.manifest));
  await assert.rejects(validateNationalSnapshots(g.root, { assetReader: g.assetReader }), /ENOENT/);
  for (const body of ['[x](javascript:alert(1))', '![x](https://outside.test/image.png)', '{{< embed >}}']) assert.throws(() => validateBody({ body, assets: [] }));
});

test('state inputs reject special Git modes and non-Markdown page injection through resource files', async () => {
  const f = await fixture({ enabled: false }); const source = f.sources.karnataka;
  await put(source, 'content/news/rogue.html', '<h1>Unreviewed injected page</h1>'); commit(source);
  assert.throws(() => pinnedEntries(source), /Unsupported state bundle resource/);
  execFileSync('git', ['-C', source, 'rm', '-q', 'content/news/rogue.html']); commit(source);
  const blob = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD:README.md']).toString().trim();
  execFileSync('git', ['-C', source, 'update-index', '--add', '--cacheinfo', `120000,${blob},content/news/linked`]);
  execFileSync('git', ['-C', source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Unsafe fixture']);
  assert.throws(() => pinnedEntries(source), /Unsafe state Git entry/);
});

test('published state image bytes come from verified R2 input and never from the Git tree', async () => {
  const f = await fixture();
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/h0sAAAAASUVORK5CYII=', 'base64');
  const hash = sha256(bytes), asset = { id: 'image-' + hash.slice(0, 20), path: `images/${hash}.png`, kind: 'image' };
  const source = f.sources['west-bengal'], name = 'content/articles/science-item/index.md';
  const original = await readFile(path.join(source, name), 'utf8');
  const metadata = JSON.parse(original.split('\n\n')[0]); metadata.assets = [asset];
  await put(source, name, `${JSON.stringify(metadata)}\n\nLatest B edited text\n![Science diagram](${asset.path})`); commit(source);
  let reads = 0;
  const options = { siteRoot: f.root, stateDirectories: f.sources, output: path.join(f.root, '.editorial-build-state-image'),
    assetReader: f.assetReader, stateAssetReader: async (state, requested) => { reads++; assert.equal(state, 'west-bengal'); assert.deepEqual(requested, asset); return bytes; } };
  await resolveStateInputs(options);
  assert.equal(reads, 1);
  assert.deepEqual(await readFile(path.join(options.output, `static/editorial-state-assets/${hash}.png`)), bytes);
  await f.build('.editorial-build-state-image');
  const html = await f.read('states/west-bengal/articles/science-item/index.html', '.editorial-build-state-image');
  assert.match(html, new RegExp(`editorial-state-assets/${hash}\\.png`));
  assert.doesNotMatch(html, /__EDITORIAL_STATE__/);
  await assert.rejects(resolveStateInputs({ ...options, output: path.join(f.root, '.editorial-build-bad-image'), stateAssetReader: async () => Buffer.from('bad') }), /hash or signature mismatch/);
});

test('explicit v2 state and exact national snapshot render with the same safe blocks', async () => {
  const f = await fixture({ assets: false });
  const name = 'content/articles/science-item/index.md';
  const source = f.sources['west-bengal'];
  const previous = parseContent(await readFile(path.join(source, name)));
  const stateBody = '# State heading\n\nA **state** paragraph.\n';
  await put(source, name, `${JSON.stringify({ ...previous.metadata, markdown_version: 2 })}\n\n${stateBody}`); commit(source);
  const snapshot = f.snapshots[0], key = 'west-bengal/articles/science-item';
  const nationalBody = '# National heading\n\nA *reviewed* paragraph.\n';
  snapshot.record = { ...snapshot.record, markdown_version: 2, body: nationalBody };
  const hash = sha256(stableJSON(snapshot));
  f.manifest.items[key].approval.snapshotSha256 = hash;
  f.manifest.items[key].snapshotPath = `data/approved-state-snapshots/${key}/${hash}.json`;
  await put(f.root, f.manifest.items[key].snapshotPath, stableJSON(snapshot));
  await put(f.root, 'data/national-approvals.json', JSON.stringify(f.manifest));
  await f.resolve('.editorial-build-v2-gate');
  const state = parseContent(await readFile(path.join(f.root, '.editorial-build-v2-gate/content/articles/state-west-bengal-science-item/index.md')));
  const national = parseContent(await readFile(path.join(f.root, '.editorial-build-v2-gate/content/articles/approved-west-bengal-science-item/index.md')));
  assert.match(state.metadata.editorial_html, /<h3>State heading<\/h3>\n<p>A <strong>state<\/strong> paragraph.<\/p>/u);
  assert.match(national.metadata.editorial_html, /<h3>National heading<\/h3>\n<p>A <em>reviewed<\/em> paragraph.<\/p>/u);
  assert.notEqual(state.metadata.editorial_html, national.metadata.editorial_html);
  await f.build('.editorial-build-v2-gate');
  assert.match(await f.read('states/west-bengal/articles/science-item/index.html', '.editorial-build-v2-gate'), /State heading/u);
  assert.match(await f.read('approved-states/west-bengal/articles/science-item/index.html', '.editorial-build-v2-gate'), /National heading/u);
  snapshot.record.body = '# Changed after approval\n';
  await put(f.root, f.manifest.items[key].snapshotPath, stableJSON(snapshot));
  await assert.rejects(validateNationalSnapshots(f.root, { assetReader: f.assetReader }), /hash mismatch/u);
});

test('v2 state image and caption reach the built page only after hash-verified capture', async () => {
  const f = await fixture({ assets: false });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/h0sAAAAASUVORK5CYII=', 'base64');
  const hash = sha256(bytes), asset = { id: 'image-diagram', path: `images/${hash}.png`, kind: 'image', caption: 'A plain caption' };
  const source = f.sources['west-bengal'], name = 'content/articles/science-item/index.md';
  const previous = parseContent(await readFile(path.join(source, name)));
  await put(source, name, `${JSON.stringify({ ...previous.metadata, markdown_version: 2, assets: [asset] })}\n\n# Diagram\n\n![Science diagram](${asset.path})\n`); commit(source);
  const output = path.join(f.root, '.editorial-build-v2-image');
  await resolveStateInputs({ siteRoot: f.root, stateDirectories: f.sources, output, assetReader: f.assetReader,
    stateAssetReader: async (_state, requested) => { assert.deepEqual(requested, asset); return bytes; } });
  assert.deepEqual(await readFile(path.join(output, `static/editorial-state-assets/${hash}.png`)), bytes);
  await f.build('.editorial-build-v2-image');
  const html = await f.read('states/west-bengal/articles/science-item/index.html', '.editorial-build-v2-image');
  assert.match(html, new RegExp(`editorial-state-assets/${hash}\\.png`, 'u'));
  assert.match(html, /<figcaption>A plain caption<\/figcaption>/u);
  assert.doesNotMatch(html, /__EDITORIAL_STATE__/u);
  await assert.rejects(resolveStateInputs({ siteRoot: f.root, stateDirectories: f.sources, output: path.join(f.root, '.editorial-build-v2-image-bad'), assetReader: f.assetReader,
    stateAssetReader: async () => Buffer.from('bad') }), /hash or signature mismatch/u);
});

test('legacy import fails closed on script tags and Hugo directives and retains safe state routes', async () => {
  const f = await fixture({ enabled: false });
  const name = 'content/news/legacy-story/index.md';
  const metadata = '---\ntitle: Legacy state story\ndate: 2026-01-01T00:00:00Z\n---\n\n';
  for (const [index, body] of ['<script src="https://cdn.jsdelivr.net/npm/untrusted/index.js"></script>', '{{< img src="https://untrusted.invalid" >}}'].entries()) {
    await put(f.sources.karnataka, name, metadata + body); commit(f.sources.karnataka);
    await assert.rejects(f.resolve(`.editorial-build-unsafe-${index}`), /Unsupported legacy state markup/);
  }
  await put(f.sources.karnataka, name, metadata + '**Ordinary Markdown** and [reference](https://example.org).'); commit(f.sources.karnataka);
  await f.resolve('.editorial-build-safe'); await f.build('.editorial-build-safe');
  const html = await f.read('news/legacy-story/index.html', '.editorial-build-safe');
  assert.match(html, /<strong>Ordinary Markdown<\/strong>/);
  assert.doesNotMatch(html, /untrusted\/index\.js/);
});
