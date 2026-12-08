import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile, mkdtemp, rm, lstat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseStrictJSON } from './editorial/json.mjs';
import { validateEditorialRecord } from './editorial/record-schema.mjs';
import { validateNationalSnapshots, validateBody, safeRead, json, sha256 } from './validate-national-snapshots.mjs';
import { renderBody } from './editorial/render.mjs';
import { renderEditorialV2 } from './editorial/render-v2.mjs';
import { validateLegacyBody } from './editorial/legacy-body.mjs';

const COLLECTIONS = ['articles', 'news', 'events'];
export const LEGACY_SOURCES = Object.freeze([{ slug: 'karnataka', repository: 'breakthrough-india/cms-karnataka' }, { slug: 'kerala', repository: 'breakthrough-india/cms-kerala' }]);
const git = (root, args, maxBuffer = 24 * 1048576) => execFileSync('git', ['-C', root, ...args], { maxBuffer, windowsHide: true, timeout: 30000 });
const encode = (metadata, body = '') => `${JSON.stringify(metadata, null, 2)}\n\n${body}`;
export function parseContent(bytes, canonical = false) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const { value, end } = parseStrictJSON(text, true);
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Invalid front matter.');
  if (canonical && text.slice(end, end + 2) !== '\n\n') throw new Error('Pilot records require canonical front matter.');
  return { metadata: value, body: text.slice(end).replace(/^\r?\n\r?\n/, '') };
}
async function writeOnce(root, relative, bytes, seen) {
  if (!/^[A-Za-z0-9._/-]+$/.test(relative) || relative.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Unsafe build path.');
  const key = relative.toLowerCase();
  if (seen.has(key)) throw new Error(`Content collision: ${relative}`);
  seen.add(key); const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, bytes, { flag: 'wx' });
}
async function copyMain(root, destination, seen, relative = 'content') {
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = `${relative}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error('Symlink in main content.');
    if (entry.isDirectory()) await copyMain(root, destination, seen, name);
    else if (entry.isFile()) await writeOnce(destination, name, await safeRead(root, name, 100 * 1048576), seen);
    else throw new Error('Unsupported main content entry.');
  }
}
export function pinnedEntries(root, expectedCommit) {
  const commit = git(root, ['rev-parse', 'HEAD']).toString().trim();
  if (!/^[a-f0-9]{40}$/.test(commit) || expectedCommit && commit !== expectedCommit) throw new Error('Missing or changed pinned state revision.');
  const raw = git(root, ['ls-tree', '-r', '-l', '-z', '--full-tree', commit, '--', ...COLLECTIONS.map(c => `content/${c}`)]).toString();
  let total = 0;
  const entries = raw.split('\0').filter(Boolean).map(line => {
    const m = line.match(/^(\d+) (\w+) ([a-f0-9]{40})\s+(\d+)\t(.+)$/);
    if (!m || m[1] !== '100644' || m[2] !== 'blob' || !/^content\/(articles|news|events)\/[A-Za-z0-9._/-]+$/.test(m[5]) || m[5].split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Unsafe state Git entry.');
    const size = Number(m[4]); total += size;
    if (size > (m[5].endsWith('.md') ? 262144 : 20 * 1048576) || total > 128 * 1048576) throw new Error('State input exceeds build size limits.');
    if (!m[5].endsWith('.md') && !/^content\/(articles|news|events)\/[a-z0-9]+(?:-[a-z0-9]+)*\/[A-Za-z0-9._/-]+\.(png|jpe?g|webp|pdf)$/i.test(m[5])) throw new Error('Unsupported state bundle resource.');
    return { sha: m[3], path: m[5] };
  });
  if (entries.length > 5000) throw new Error('State tree exceeds 5000 files.');
  return { commit, entries };
}
export async function publicAssetReader(asset, base = process.env.CMS_SNAPSHOT_ASSET_BASE_URL) {
  let origin; try { origin = new URL(base); } catch { throw new Error('Configure CMS_SNAPSHOT_ASSET_BASE_URL before asset-backed approvals.'); }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.port || origin.pathname !== '/' || origin.search || origin.hash || !/^pub-[a-f0-9]+\.r2\.dev$/.test(origin.hostname)) throw new Error('Snapshot asset base must be an operator-configured public R2 development origin.');
  const response = await fetch(new URL(asset.key, origin), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok || !response.body) throw new Error('Captured asset unavailable; retaining prior public release is required.');
  const reader = response.body.getReader(); const chunks = []; let bytes = 0;
  try {
    while (true) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > (asset.bytes ?? 5 * 1048576)) throw new Error('Captured asset overflow.'); chunks.push(next.value); }
    return Buffer.concat(chunks, bytes);
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export async function publicStateImageReader(state, asset, reader = publicAssetReader) {
  const match = /^images\/([a-f0-9]{64})\.png$/.exec(asset.path);
  if (!match || asset.kind !== 'image') throw new Error('Invalid state image reference.');
  const bytes = await reader({ key: `editorial-pilot/state-assets/${state}/${match[1]}.png` });
  if (bytes.length < 57 || bytes.length > 5 * 1048576 || sha256(bytes) !== match[1]
    || !Buffer.from(bytes).subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Published state image hash or signature mismatch.');
  return bytes;
}
const legacyFields = ['title', 'slug', 'date', 'lastmod', 'draft', 'description', 'author', 'categories', 'tags', 'image', 'image_caption', 'priority', 'toc', 'event_date', 'event_end_date', 'event_location', 'registration_enabled'];
async function importSource(source, directory, output, seen, urls, stateAssetReader) {
  const remote = git(directory, ['remote', 'get-url', 'origin']).toString().trim().replace(/^https:\/\/github\.com\//, '').replace(/^git@github\.com:/, '').replace(/\.git$/, '');
  if (remote.toLowerCase() !== source.repository.toLowerCase()) throw new Error('State checkout does not match the reviewed repository.');
  const pinned = pinnedEntries(directory, source.commit); const legacy = LEGACY_SOURCES.some(s => s.slug === source.slug);
  const temp = await mkdtemp(path.join(os.tmpdir(), 'cms-pinned-'));
  try {
    for (const entry of pinned.entries) {
      if (/\/\_index\.md$/.test(entry.path)) continue; // Main owns collection section pages.
      const bytes = git(directory, ['show', `${pinned.commit}:${entry.path}`]);
      // Hugo assembles shortcode syntax even during front-matter conversion.
      // Reject it before handing any legacy document to that parser.
      if (legacy && entry.path.endsWith('.md')) validateLegacyBody(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const target = path.join(temp, entry.path); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, bytes, { flag: 'wx' });
    }
    if (legacy) {
      // Reuse Hugo's established YAML/TOML parser rather than adding another runtime dependency.
      await mkdir(path.join(temp, 'content'), { recursive: true });
      await writeFile(path.join(temp, 'hugo.toml'), "baseURL = 'https://convert.invalid/'\n");
      execFileSync('hugo', ['convert', 'toJSON', '--source', temp, '--output', path.join(temp, 'converted'), '--noBuildLock'], { windowsHide: true, stdio: 'pipe' });
    }
    for (const entry of pinned.entries) {
      if (/\/_index\.md$/.test(entry.path)) continue;
      let relative = entry.path;
      if (relative.endsWith('.md')) {
        if (!/^content\/(articles|news|events)\/[a-z0-9]+(?:-[a-z0-9]+)*\/index\.md$/.test(relative)) throw new Error('Unsupported state content layout.');
        const { metadata: m, body } = parseContent(await readFile(path.join(temp, legacy ? 'converted' : '', relative)), !legacy);
        const collection = relative.split('/')[1], id = relative.split('/')[2];
        let metadata;
        if (legacy) {
          validateLegacyBody(body);
          metadata = Object.fromEntries(legacyFields.filter(k => Object.hasOwn(m, k)).map(k => [k, m[k]]));
          if (m.url !== undefined || m.aliases !== undefined || m.cascade !== undefined || m.type !== undefined || m.layout !== undefined || m.build !== undefined || m._build !== undefined) throw new Error('State content cannot control build routing.');
          if (metadata.slug !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(metadata.slug)) throw new Error('Unsafe state slug.');
        } else {
          const { schema_version, ...fields } = m; const record = { ...fields, body };
          if (schema_version !== 1 || !validateEditorialRecord(record, { state: source.slug, collection, id }).ok) throw new Error('Invalid pilot source record.');
          validateBody(record);
          const imageLinks = new Map();
          const v2ImageLinks = new Map();
          for (const asset of record.assets) {
            const assetPath = `content/${collection}/${id}/${asset.path}`;
            if (/^images\/[a-f0-9]{64}\.png$/.test(asset.path) && asset.kind === 'image') {
              const hash = asset.path.slice(7, -4);
              imageLinks.set(asset.path, `__EDITORIAL_STATE__/${hash}.png`);
              if (!record.draft) {
                if (pinned.entries.some(e => e.path === assetPath)) throw new Error('Published state image must not be stored in Git.');
                const bytes = await stateAssetReader(source.slug, asset);
                if (!(bytes instanceof Uint8Array) || bytes.length < 57 || bytes.length > 5 * 1048576 || sha256(bytes) !== hash
                  || !Buffer.from(bytes).subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Published state image hash or signature mismatch.');
                const target = `static/editorial-state-assets/${hash}.png`;
                if (!seen.has(target.toLowerCase())) await writeOnce(output, target, bytes, seen);
                v2ImageLinks.set(asset.path, `__EDITORIAL_STATE__/${hash}.png`);
              }
              continue;
            }
            if (!pinned.entries.some(e => e.path === assetPath)) {
              throw new Error('Missing pilot bundle asset.');
            }
            if (asset.kind === 'image') imageLinks.set(asset.path, asset.path);
          }
          const editorialHtml = record.markdown_version === 2
            ? (record.draft ? '' : renderEditorialV2(record, v2ImageLinks))
            : renderBody(body, imageLinks);
          metadata = { title: record.title, description: record.description, date: record.date, lastmod: record.lastmod, draft: record.draft, languages: record.languages, type: 'approved-states', editorial_html: editorialHtml };
          if (record.event) Object.assign(metadata, { event_date: record.event.startsAt, event_end_date: record.event.endsAt, event_location: record.event.location });
          metadata.url = `/states/${source.slug}/${collection}/${id}/`;
          relative = `content/${collection}/state-${source.slug}-${id}/index.md`;
        }
        const url = metadata.url || `/${collection}/${metadata.slug || id}/`;
        if (urls.has(url.toLowerCase())) throw new Error(`State URL collision: ${url}`); urls.add(url.toLowerCase());
        Object.assign(metadata, { states: [source.slug], editorial_source: 'state', editorial_source_commit: pinned.commit });
        await writeOnce(output, relative, encode(metadata, legacy ? body : ''), seen);
      } else {
        if (!legacy) relative = relative.replace(/^content\/(articles|news|events)\/([^/]+)\//, `content/$1/state-${source.slug}-$2/`);
        await writeOnce(output, relative, await readFile(path.join(temp, entry.path)), seen);
      }
    }
    return { state: source.slug, repository: source.repository, commit: pinned.commit };
  } finally { await rm(temp, { recursive: true, force: true }); }
}
async function mainURLs(output, siteRoot) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'cms-main-'));
  try {
    // Content is already checked for links and special files by copyMain.
    const config = path.join(temp, 'hugo.json');
    await writeFile(config, JSON.stringify({ baseURL: 'https://convert.invalid/', module: { mounts: [{ source: path.join(output, 'content').split(path.sep).join('/'), target: 'content' }, { source: path.join(siteRoot, 'layouts').split(path.sep).join('/'), target: 'layouts' }] } }));
    execFileSync('hugo', ['convert', 'toJSON', '--source', temp, '--config', config, '--output', path.join(temp, 'converted'), '--noBuildLock'], { windowsHide: true, stdio: 'pipe' });
    const urls = new Set();
    async function walk(relative = 'content') {
      for (const entry of await readdir(path.join(temp, 'converted', relative), { withFileTypes: true })) {
        const name = `${relative}/${entry.name}`;
        if (entry.isDirectory()) await walk(name);
        else if (entry.name.endsWith('.md')) {
          const { metadata: m } = parseContent(await readFile(path.join(temp, 'converted', name)));
          const parts = name.split('/').slice(1); let url = m.url;
          if (!url) {
            if (entry.name === 'index.md' || entry.name === '_index.md') parts.pop(); else parts[parts.length - 1] = entry.name.slice(0, -3);
            if (m.slug && parts.length) parts[parts.length - 1] = m.slug;
            url = `/${parts.join('/')}/`;
          }
          for (const value of [url, ...(m.aliases || [])]) {
            const key = String(value).toLowerCase();
            if (urls.has(key)) throw new Error(`Main URL collision: ${value}`); urls.add(key);
          }
        }
      }
    }
    await walk(); return urls;
  } finally { await rm(temp, { recursive: true, force: true }); }
}
export async function resolveStateInputs({ siteRoot, stateDirectories = {}, output, assetReader = publicAssetReader, stateAssetReader = (state, asset) => publicStateImageReader(state, asset), now = new Date() }) {
  siteRoot = path.resolve(siteRoot); output = path.resolve(output);
  if (output === siteRoot || !output.startsWith(siteRoot + path.sep)) throw new Error('Build output must be a new directory inside the site.');
  const validated = await validateNationalSnapshots(siteRoot, { assetReader, now });
  await mkdir(output); // Refuse reuse: stale/withdrawn pages must not survive a rebuild.
  const seen = new Set(); await copyMain(siteRoot, output, seen); const urls = await mainURLs(output, siteRoot);
  const sources = [...LEGACY_SOURCES, ...validated.registry.chapters.filter(c => c.enabled)]; const inputs = [];
  if (new Set(sources.map(s => s.slug)).size !== sources.length || new Set(sources.map(s => s.repository.toLowerCase())).size !== sources.length) throw new Error('Duplicate reviewed source.');
  for (const source of sources) {
    const directory = stateDirectories[source.slug]; if (!directory) throw new Error(`Missing pinned state input: ${source.slug}`);
    inputs.push(await importSource(source, directory, output, seen, urls, stateAssetReader));
  }
  for (const chapter of validated.registry.chapters.filter(c => c.enabled)) {
    const name = `content/states/${chapter.slug}/_index.md`;
    if (!seen.has(name.toLowerCase())) await writeOnce(output, name, encode({ title: chapter.name }), seen);
  }
  // One verified static copy per hash, shared by every approved destination.
  // Reserve the namespace so existing static content can never silently mask captures.
  try { await lstat(path.join(siteRoot, 'static/editorial-assets')); throw new Error('Reserved editorial asset namespace already exists.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { await lstat(path.join(siteRoot, 'static/editorial-state-assets')); throw new Error('Reserved editorial state asset namespace already exists.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(path.join(output, 'static'), { recursive: true });
  for (const { snapshot: s, approval: a, assets } of validated.approved) {
    const relative = `content/${a.collection}/approved-${a.state}-${a.id}`;
    const url = `/approved-states/${a.state}/${a.collection}/${a.id}/`;
    if (urls.has(url.toLowerCase())) throw new Error(`Approved URL collision: ${url}`); urls.add(url.toLowerCase());
    const links = new Map(s.capturedAssets.map(asset => [asset.path, `__EDITORIAL_CAPTURE__/${asset.sha256}.${asset.extension}`]));
    for (const asset of s.capturedAssets) {
      const file = `static/editorial-assets/${asset.sha256}.${asset.extension}`;
      if (!seen.has(file)) await writeOnce(output, file, assets.get(asset.path), seen);
    }
    const r = s.record;
    const metadata = { title: r.title, description: r.description, date: r.date, lastmod: a.approvedAt, draft: false, type: 'approved-states', url, editorial_approved: true, editorial_key: `${a.state}/${a.collection}/${a.id}`, editorial_hash: a.snapshotSha256, editorial_placements: a.placements, editorial_state: a.state, editorial_text: r.body, editorial_html: r.markdown_version === 2 ? renderEditorialV2(r, links) : renderBody(r.body, links), editorial_documents: s.capturedAssets.filter(v => v.mediaType === 'application/pdf').map(v => ({ label: v.id, file: `editorial-assets/${v.sha256}.${v.extension}` })) };
    if (r.event) Object.assign(metadata, { event_date: r.event.startsAt, event_end_date: r.event.endsAt, event_location: r.event.location });
    await writeOnce(output, `${relative}/index.md`, encode(metadata), seen);
  }
  const lock = { schema_version: 1, sources: inputs, registrySha256: sha256(await safeRead(siteRoot, 'data/chapters.json')), nationalManifestSha256: validated.manifestSha256, approvals: validated.approved.map(v => ({ key: `${v.approval.state}/${v.approval.collection}/${v.approval.id}`, snapshotSha256: v.approval.snapshotSha256 })) };
  await writeFile(path.join(output, 'inputs.lock.json'), JSON.stringify(lock, null, 2));
  const mounts = [{ source: path.join(output, 'content'), target: 'content' }, { source: path.join(siteRoot, 'static'), target: 'static' }, { source: path.join(output, 'static'), target: 'static' }].map(m => ({ ...m, source: m.source.split(path.sep).join('/') }));
  await writeFile(path.join(output, 'hugo.json'), JSON.stringify({ module: { mounts } }));
  return lock;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const siteRoot = process.cwd(); const stateRoot = path.resolve(process.argv[2] || 'state-repos');
    const registry = json(await safeRead(siteRoot, 'data/chapters.json'));
    const states = [...LEGACY_SOURCES, ...registry.chapters.filter(c => c.enabled)];
    const lock = await resolveStateInputs({ siteRoot, output: path.resolve(process.argv[3] || '.editorial-build'), stateDirectories: Object.fromEntries(states.map(s => [s.slug, path.join(stateRoot, `state-${s.slug}`)])) });
    console.log(`Pinned ${lock.sources.length} state inputs and ${lock.approvals.length} national snapshots.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
