import { createHash } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStrictJSON } from './editorial/json.mjs';
import { validateRegistry, validateEditorialRecord } from './editorial/record-schema.mjs';
import { parseEditorialV2 } from './editorial/markdown-v2.js';

const SHA = /^[a-f0-9]{40}$/, HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const closed = (v, fields) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && Object.keys(v).every(k => fields.includes(k));
const utc = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().replace('.000Z', 'Z') === v;
export function stableJSON(v) { return JSON.stringify(order(v)); }
function order(v) { return Array.isArray(v) ? v.map(order) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, order(v[k])])) : v; }
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function identityKey(v) {
  if (!v || !ID.test(v.state || '') || v.state.length < 3 || v.state.length > 60 || !ID.test(v.id || '') || v.id.length < 3 || v.id.length > 80 || !['articles', 'news', 'events'].includes(v.collection)) throw new Error('Invalid editorial identity.');
  return `${v.state}/${v.collection}/${v.id}`;
}
export async function safeRead(root, relative, limit = 1048576) {
  if (!/^[A-Za-z0-9._/-]+$/.test(relative) || relative.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('Unsafe editorial path.');
  let current = root;
  for (const part of relative.split('/')) { current = path.join(current, part); if ((await lstat(current)).isSymbolicLink()) throw new Error('Symlink in editorial input.'); }
  const info = await lstat(current);
  if (!info.isFile() || info.size > limit) throw new Error('Editorial input exceeds bounds.');
  return readFile(current);
}
export function json(bytes) { return parseStrictJSON(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).value; }
export function validateManifest(manifest, registry) {
  if (!closed(manifest, ['schema_version', 'items']) || manifest.schema_version !== 1 || !manifest.items || typeof manifest.items !== 'object' || Array.isArray(manifest.items) || Object.keys(manifest.items).length > 1000) throw new Error('Invalid national manifest.');
  for (const [key, entry] of Object.entries(manifest.items)) {
    const a = entry?.approval;
    if (!closed(a, ['state', 'collection', 'id', 'sourceCommit', 'sourceBlobSha', 'snapshotSha256', 'reviewerId', 'approvedAt', 'placements', 'status']) || identityKey(a) !== key || !registry.chapters.some(c => c.slug === a.state)
      || !SHA.test(a.sourceCommit) || !SHA.test(a.sourceBlobSha) || !HASH.test(a.snapshotSha256) || !Number.isSafeInteger(a.reviewerId) || a.reviewerId < 1 || !utc(a.approvedAt)
      || !['approved', 'withdrawn'].includes(a.status) || !Array.isArray(a.placements) || !a.placements.length || a.placements.length > 2 || new Set(a.placements).size !== a.placements.length || a.placements.some(p => !['homepage', 'national-list'].includes(p))
      || entry.snapshotPath !== `data/approved-state-snapshots/${key}/${a.snapshotSha256}.json` || Object.keys(entry).some(k => !['approval', 'snapshotPath', 'withdrawal'].includes(k))) throw new Error('Invalid approval or snapshot path.');
    const w = entry.withdrawal;
    if (a.status === 'approved' && w !== undefined) throw new Error('Approved item has withdrawal metadata.');
    if (a.status === 'withdrawn' && (!closed(w, ['reviewerId', 'withdrawnAt', 'reason']) || !Number.isSafeInteger(w.reviewerId) || w.reviewerId < 1 || !utc(w.withdrawnAt) || w.withdrawnAt < a.approvedAt || typeof w.reason !== 'string' || !w.reason.trim() || [...w.reason].length > 240)) throw new Error('Invalid withdrawal audit.');
  }
  return manifest;
}
export function validateBody(record) {
  if (record.markdown_version === 2) { parseEditorialV2(record.body, record.assets); return; }
  if (/[<>\\]/.test(record.body) || /\{\{/.test(record.body) || /^\s*\[[^\]]+\]:/m.test(record.body)) throw new Error('Unsupported editorial markup.');
  for (const match of record.body.matchAll(/(!?)\[([^\]\n]*)\]\(([^)\n]*)\)/g)) {
    const destination = match[3];
    if (match[1]) {
      if (!match[2].trim() || [...match[2]].length > 160) throw new Error('Image needs descriptive alt text.');
      if (!record.assets.some(a => a.kind === 'image' && a.path === destination)) throw new Error('Uncaptured image reference.');
    } else {
      if (/^#[A-Za-z0-9_-]+$/.test(destination)) continue;
      let url; try { url = new URL(destination); } catch { throw new Error('Unsupported editorial link.'); }
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Unsupported editorial link.');
    }
  }
}
export function validateSnapshot(snapshot, approval, now = new Date()) {
  if (!closed(snapshot, ['schema_version', 'state', 'collection', 'id', 'sourceCommit', 'sourceBlobSha', 'record', 'capturedAssets']) || snapshot.schema_version !== 1 || identityKey(snapshot) !== identityKey(approval)
    || snapshot.sourceCommit !== approval.sourceCommit || snapshot.sourceBlobSha !== approval.sourceBlobSha || sha256(stableJSON(snapshot)) !== approval.snapshotSha256) throw new Error('Snapshot provenance/hash mismatch.');
  const r = snapshot.record;
  if (!validateEditorialRecord(r, snapshot).ok || r.draft || Date.parse(r.date) > now.getTime()) throw new Error('Snapshot is not published content.');
  validateBody(r);
  if (!Array.isArray(snapshot.capturedAssets) || snapshot.capturedAssets.length !== r.assets.length) throw new Error('Missing captured assets.');
  let total = 0;
  for (let i = 0; i < r.assets.length; i++) {
    const ref = r.assets[i], a = snapshot.capturedAssets[i];
    const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' };
    if (!closed(a, ['id', 'path', 'sha256', 'bytes', 'mediaType', 'extension', 'key']) || a.id !== ref.id || a.path !== ref.path || !HASH.test(a.sha256) || !Number.isSafeInteger(a.bytes) || a.bytes < 1 || a.bytes > 20 * 1048576
      || !Object.hasOwn(types, a.extension) || types[a.extension] !== a.mediaType || !ref.path.toLowerCase().endsWith(`.${a.extension}`) || (ref.kind === 'pdf') !== (a.extension === 'pdf') || a.key !== `editorial-pilot/approved-assets/${a.sha256}.${a.extension}`) throw new Error('Invalid captured asset mapping.');
    total += a.bytes;
  }
  if (total > 50 * 1048576) throw new Error('Snapshot exceeds 50 MiB.');
  return snapshot;
}
export function verifyAsset(bytes, asset) {
  const b = Buffer.from(bytes);
  if (b.length !== asset.bytes || sha256(b) !== asset.sha256) throw new Error('Captured asset checksum/length mismatch.');
  const signature = asset.extension === 'pdf' ? b.subarray(0, 5).toString() === '%PDF-'
    : asset.extension === 'png' ? b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : ['jpg', 'jpeg'].includes(asset.extension) ? b[0] === 255 && b[1] === 216 && b[2] === 255
        : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  if (!signature) throw new Error('Captured asset signature mismatch.');
  return b;
}
export async function validateNationalSnapshots(root, { assetReader, now = new Date() } = {}) {
  const registry = validateRegistry(json(await safeRead(root, 'data/chapters.json')));
  const manifestBytes = await safeRead(root, 'data/national-approvals.json');
  const manifest = validateManifest(json(manifestBytes), registry); const approved = [];
  const cache = new Map(); let buildBytes = 0; const deadline = Date.now() + 300000;
  for (const entry of Object.values(manifest.items)) {
    const a = entry.approval;
    // Audit records survive disable/withdrawal, but can never produce a national page.
    if (a.status !== 'approved' || !registry.chapters.find(c => c.slug === a.state)?.enabled) continue;
    const snapshot = validateSnapshot(json(await safeRead(root, entry.snapshotPath)), a, now);
    const assets = new Map();
    for (const asset of snapshot.capturedAssets) {
      if (!assetReader) throw new Error('Approved assets require verified capture storage.');
      if (Date.now() > deadline) throw new Error('Snapshot validation exceeded five minutes.');
      if (!cache.has(asset.key)) {
        buildBytes += asset.bytes;
        if (buildBytes > 256 * 1048576) throw new Error('National build exceeds 256 MiB of unique captured assets.');
        cache.set(asset.key, verifyAsset(await assetReader(asset), asset));
      }
      if (Date.now() > deadline) throw new Error('Snapshot validation exceeded five minutes.');
      assets.set(asset.path, verifyAsset(cache.get(asset.key), asset));
    }
    approved.push({ approval: a, snapshot, assets });
  }
  return { registry, manifest, manifestSha256: sha256(manifestBytes), approved };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const result = await validateNationalSnapshots(path.resolve(process.argv[2] || '.')); console.log(`Validated ${result.approved.length} active national snapshots.`); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
