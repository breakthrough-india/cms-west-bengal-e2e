// Versioned editorial-v1 contract copy; reconcile with cms-backend when changing.
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const COLLECTIONS = ['articles', 'news', 'events'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const closed = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const text = (value, min, max) => typeof value === 'string' && [...value].length >= min && [...value].length <= max;
const identifier = (value, max = 80) => text(value, 3, max) && ID.test(value);
const utc = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().replace('.000Z', 'Z') === value;

function validateRegistry(value) {
  if (!closed(value, ['schema_version', 'mainRepository', 'chapters']) || value.schema_version !== 1
    || !REPOSITORY.test(value.mainRepository || '') || !Array.isArray(value.chapters) || value.chapters.length > 100) {
    throw new Error('Invalid editorial registry.');
  }
  const seenStates = new Set(); const seenRepos = new Set([value.mainRepository.toLowerCase()]);
  const chapters = value.chapters.map(chapter => {
    let origin;
    try { origin = new URL(chapter?.editorOrigin); } catch { /* rejected below */ }
    if (!closed(chapter, ['slug', 'name', 'repository', 'enabled', 'collections', 'editorOrigin'])
      || !identifier(chapter.slug, 60) || !text(chapter.name, 1, 100)
      || !REPOSITORY.test(chapter.repository || '') || chapter.repository.includes('..')
      || (chapter.enabled !== undefined && typeof chapter.enabled !== 'boolean')
      || !Array.isArray(chapter.collections) || chapter.collections.length !== 3
      || COLLECTIONS.some(key => !chapter.collections.includes(key))
      || !origin || origin.protocol !== 'https:' || origin.origin !== chapter.editorOrigin
      || seenStates.has(chapter.slug) || seenRepos.has(chapter.repository.toLowerCase())) {
      throw new Error('Invalid or duplicate editorial chapter.');
    }
    seenStates.add(chapter.slug); seenRepos.add(chapter.repository.toLowerCase());
    return Object.freeze({ ...chapter, enabled: chapter.enabled ?? false, collections: Object.freeze([...chapter.collections]) });
  });
  if (value.mainRepository.includes('..')) throw new Error('Invalid main repository.');
  return Object.freeze({ schema_version: 1, mainRepository: value.mainRepository, chapters: Object.freeze(chapters) });
}

function validateEditorialRecord(value, route) {
  const errors = {};
  if (!closed(value, ['id', 'state', 'collection', 'title', 'description', 'body', 'draft', 'date', 'lastmod', 'languages', 'assets', 'event', 'markdown_version'])) {
    return { ok: false, errors: { record: 'Expected a closed content object.' } };
  }
  if (!identifier(value.id)) errors.id = 'Use 3–80 lowercase letters, digits and single hyphens.';
  if (!identifier(value.state, 60)) errors.state = 'Invalid state.';
  if (!COLLECTIONS.includes(value.collection)) errors.collection = 'Invalid collection.';
  if (value.markdown_version !== undefined && (value.markdown_version !== 2 || value.collection !== 'articles')) errors.markdown_version = 'Only articles may use Markdown version 2.';
  for (const [field, min, max] of [['title', 1, 160], ['description', 0, 320], ['body', 0, 200000]]) {
    if (!text(value[field], min, max)) errors[field] = `Expected ${min}–${max} characters.`;
  }
  if (typeof value.draft !== 'boolean') errors.draft = 'Expected boolean.';
  for (const field of ['date', 'lastmod']) if (!utc(value[field])) errors[field] = 'Expected valid UTC timestamp in seconds.';
  if (!Array.isArray(value.languages) || value.languages.length < 1 || value.languages.length > 8
    || value.languages.some(language => typeof language !== 'string' || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language))
    || new Set(value.languages.map(language => String(language).toLowerCase())).size !== value.languages.length) errors.languages = 'Expected 1–8 unique language tags.';
  const assets = value.assets;
  if (!Array.isArray(assets) || assets.length > 100) errors.assets = 'Expected up to 100 assets.';
  else {
    const seenIds = new Set(); const seenPaths = new Set();
    for (const asset of assets) {
      if (!closed(asset, value.markdown_version === 2 ? ['id', 'path', 'kind', 'caption'] : ['id', 'path', 'kind']) || !identifier(asset.id)
        || !text(asset.path, 1, 200) || !/^[A-Za-z0-9._/-]+$/.test(asset.path)
        || asset.path.startsWith('/') || asset.path.split('/').some(part => !part || part === '.' || part === '..')
        || !['image', 'pdf'].includes(asset.kind) || seenIds.has(asset.id) || seenPaths.has(asset.path)
        || asset.caption !== undefined && (value.markdown_version !== 2 || asset.kind !== 'image' || !text(asset.caption, 1, 240) || /[\r\n<>\u0000-\u001f\u007f]/u.test(asset.caption))) {
        errors.assets = 'Invalid, duplicate or unsafe asset reference.'; break;
      }
      seenIds.add(asset.id); seenPaths.add(asset.path);
    }
  }
  if (value.collection === 'events') {
    const e = value.event;
    if (!closed(e, ['startsAt', 'endsAt', 'location', 'registrationEnabled']) || !utc(e.startsAt)
      || (e.endsAt !== undefined && (!utc(e.endsAt) || e.endsAt < e.startsAt))
      || !text(e.location, 0, 240) || typeof e.registrationEnabled !== 'boolean') errors.event = 'Invalid event details.';
  } else if (value.event !== undefined) errors.event = 'Event details are event-only.';
  if (route && ['id', 'state', 'collection'].some(key => route[key] !== value[key])) errors.record = 'Content identity must match the route.';
  try { if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 262144) errors.record = 'Content exceeds 256 KiB.'; }
  catch { errors.record = 'Content must be serializable.'; }
  // Markup parsing and signature verification are separate publication gates, not structural validation.
  return { ok: Object.keys(errors).length === 0, errors };
}

export { validateRegistry, validateEditorialRecord };
