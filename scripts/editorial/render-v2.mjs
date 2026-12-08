import { parseEditorialV2 } from './markdown-v2.js';

const esc = value => String(value).replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const localImage = (path, captured) => {
  const hash = /^images\/([a-f0-9]{64})\.png$/u.exec(path)?.[1];
  const url = captured.get(path);
  if (!hash || typeof url !== 'string' || !new RegExp(`^(?:editorial-(?:state-)?assets|__EDITORIAL_STATE__|__EDITORIAL_CAPTURE__)/${hash}\\.png$`, 'u').test(url)) throw new Error('V2 image lacks a verified local capture.');
  return url;
};

export function renderEditorialV2(record, captured = new Map()) {
  if (!(captured instanceof Map)) throw new Error('Invalid capture map.');
  const tree = parseEditorialV2(record.body, record.assets);
  const imageAsset = path => {
    const asset = record.assets.find(a => a.kind === 'image' && a.path === path);
    if (!asset) throw new Error('Missing image asset.');
    if (asset.caption !== undefined && (typeof asset.caption !== 'string' || [...asset.caption].length > 240 || /[\r\n<>\u0000-\u001f\u007f]/u.test(asset.caption))) throw new Error('Invalid image caption.');
    return asset;
  };
  const inline = children => children.map(node => {
    if (node.type === 'text') return esc(node.value);
    if (node.type === 'strong') return `<strong>${inline(node.children)}</strong>`;
    if (node.type === 'emphasis') return `<em>${inline(node.children)}</em>`;
    if (node.type === 'link') return `<a href="${esc(node.url)}" rel="noopener noreferrer">${inline(node.children)}</a>`;
    throw new Error('Unsupported v2 inline node.');
  }).join('');
  const block = node => {
    if (node.type === 'paragraph') {
      if (node.children[0].type !== 'image') return `<p>${inline(node.children)}</p>`;
      const image = node.children[0], asset = imageAsset(image.url);
      const caption = asset.caption ? `<figcaption>${esc(asset.caption)}</figcaption>` : '';
      return `<figure><img src="${esc(localImage(image.url, captured))}" alt="${esc(image.alt)}" loading="lazy" decoding="async">${caption}</figure>`;
    }
    if (node.type === 'heading') { const level = node.depth + 2; return `<h${level}>${inline(node.children)}</h${level}>`; }
    if (node.type === 'blockquote') return `<blockquote>${block(node.children[0])}</blockquote>`;
    if (node.type === 'list') return `<${node.ordered ? 'ol' : 'ul'}>${node.children.map(item => `<li>${block(item.children[0])}</li>`).join('')}</${node.ordered ? 'ol' : 'ul'}>`;
    if (node.type === 'table') {
      const cells = (row, tag) => `<tr>${row.children.map(cell => `<${tag}>${esc(cell.children[0]?.value ?? '')}</${tag}>`).join('')}</tr>`;
      return `<table><thead>${cells(node.children[0], 'th')}</thead><tbody>${node.children.slice(1).map(row => cells(row, 'td')).join('')}</tbody></table>`;
    }
    throw new Error('Unsupported v2 block node.');
  };
  return tree.children.map(block).join('\n');
}
