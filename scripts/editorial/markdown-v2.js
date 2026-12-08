import { fromMarkdown } from 'mdast-util-from-markdown';
import { toMarkdown } from 'mdast-util-to-markdown';
import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

const IMAGE = /^images\/[a-f0-9]{64}\.png$/;
const ANCHOR = /^#[A-Za-z0-9_-]+$/;
const control = /[\u0000-\u001f\u007f]/u;
const reject = () => { throw new Error('Unsupported editorial Markdown v2.'); };

function plain(node, max = 160) {
  if (!node || node.type !== 'text' || typeof node.value !== 'string' || !node.value || [...node.value].length > max || control.test(node.value)) reject();
  return { type: 'text', value: node.value };
}

function destination(value) {
  if (typeof value !== 'string' || !value || /[\s\u0000-\u001f\u007f<>\\"'()]/u.test(value)) reject();
  if (ANCHOR.test(value)) return value;
  if (!value.startsWith('https://')) reject();
  let url;
  try { url = new URL(value); } catch { reject(); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) reject();
  return value;
}

function inline(node) {
  if (node.type === 'text') return plain(node, 262144);
  if (node.type === 'strong' || node.type === 'emphasis') {
    if (!Array.isArray(node.children) || node.children.length !== 1) reject();
    return { type: node.type, children: [plain(node.children[0], 262144)] };
  }
  if (node.type === 'link') {
    if (node.title !== null || !Array.isArray(node.children) || node.children.length !== 1) reject();
    return { type: 'link', title: null, url: destination(node.url), children: [plain(node.children[0])] };
  }
  reject();
}

function inlines(children) {
  if (!Array.isArray(children) || !children.length) reject();
  return children.map(inline);
}

function paragraph(node, images, assets) {
  if (!Array.isArray(node.children) || !node.children.length) reject();
  if (node.children.length === 1 && node.children[0].type === 'image') {
    const image = node.children[0];
    if (image.title !== null || typeof image.alt !== 'string' || !image.alt.trim() || [...image.alt].length > 160 || control.test(image.alt) || /[<>]/u.test(image.alt) || !IMAGE.test(image.url)) reject();
    if (images.has(image.url) || assets.filter(asset => asset?.kind === 'image' && asset.path === image.url).length !== 1) reject();
    images.add(image.url);
    return { type: 'paragraph', children: [{ type: 'image', title: null, url: image.url, alt: image.alt }] };
  }
  return { type: 'paragraph', children: inlines(node.children) };
}

function block(node, images, assets) {
  if (node.type === 'paragraph') return paragraph(node, images, assets);
  if (node.type === 'heading') {
    if (![1, 2, 3].includes(node.depth)) reject();
    return { type: 'heading', depth: node.depth, children: inlines(node.children) };
  }
  if (node.type === 'blockquote') {
    if (!Array.isArray(node.children) || node.children.length !== 1 || node.children[0].type !== 'paragraph') reject();
    const content = paragraph(node.children[0], images, assets);
    if (content.children[0].type === 'image') reject();
    return { type: 'blockquote', children: [content] };
  }
  if (node.type === 'list') {
    if (node.spread || !Array.isArray(node.children) || !node.children.length || node.ordered && node.start !== 1) reject();
    return { type: 'list', ordered: Boolean(node.ordered), start: node.ordered ? 1 : null, spread: false,
      children: node.children.map(item => {
        if (item.type !== 'listItem' || item.spread || item.checked !== null || item.children?.length !== 1 || item.children[0].type !== 'paragraph') reject();
        const content = paragraph(item.children[0], images, assets);
        if (content.children[0].type === 'image') reject();
        return { type: 'listItem', spread: false, checked: null, children: [content] };
      }) };
  }
  if (node.type === 'table') {
    const rows = node.children;
    const columns = rows?.[0]?.children?.length;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 51 || !Number.isInteger(columns) || columns < 1 || columns > 8 || node.align?.some(x => x !== null)) reject();
    return { type: 'table', align: Array(columns).fill(null), children: rows.map(row => {
      if (row.type !== 'tableRow' || row.children?.length !== columns) reject();
      return { type: 'tableRow', children: row.children.map(cell => {
        if (cell.type !== 'tableCell' || cell.children?.length > 1) reject();
        const value = cell.children.length ? plain(cell.children[0], 262144).value : '';
        if (/[|\r\n<>]/u.test(value)) reject();
        return { type: 'tableCell', children: value ? [{ type: 'text', value }] : [] };
      }) };
    }) };
  }
  reject();
}

function tableMarkdown(node) {
  const row = cells => `| ${cells.map(cell => cell.children[0]?.value ?? '').join(' | ')} |`;
  const head = row(node.children[0].children);
  const divider = `| ${Array(node.align.length).fill('---').join(' | ')} |`;
  return [head, divider, ...node.children.slice(1).map(r => row(r.children))].join('\n');
}

export function serializeEditorialV2(tree, assets = []) {
  if (tree?.type !== 'root' || !Array.isArray(tree.children) || !Array.isArray(assets)) reject();
  const images = new Set();
  const children = tree.children.map(node => block(node, images, assets));
  for (const asset of assets) if (asset?.kind === 'image' && !images.has(asset.path)) reject();
  if (!children.length) return '';
  const source = children.map(node => node.type === 'table' ? tableMarkdown(node)
    : toMarkdown({ type: 'root', children: [node] }, { extensions: [gfmToMarkdown()], bullet: '-', listItemIndent: 'one' }).replace(/\n$/u, '')).join('\n\n') + '\n';
  if (new TextEncoder().encode(source).length > 262144) reject();
  return source;
}

export function parseEditorialV2(source, assets = []) {
  if (typeof source !== 'string' || !Array.isArray(assets) || new TextEncoder().encode(source).length > 262144 || /\r|\u0000|\{\{/u.test(source)) reject();
  const parsed = fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const images = new Set();
  const tree = { type: 'root', children: parsed.children.map(node => block(node, images, assets)) };
  for (const asset of assets) if (asset?.kind === 'image' && !images.has(asset.path)) reject();
  if (serializeEditorialV2(tree, assets) !== source) reject();
  return tree;
}
