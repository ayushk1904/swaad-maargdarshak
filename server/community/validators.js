const POST_KINDS = new Set(['image', 'video', 'reel']);
const MEDIA_TYPES = new Set(['image', 'video']);
const DIFFICULTIES = new Set(['Easy', 'Medium', 'Hard', 'Expert']);
const SEARCH_TYPES = new Set(['all', 'users', 'recipes', 'tags', 'ingredients']);

export function normalizePostPayload(body = {}) {
  const kind = clean(body.kind || 'image').toLowerCase();
  if (!POST_KINDS.has(kind)) throw validationError('Choose image, video, or reel for the post type.');

  const caption = truncate(clean(body.caption), 2200);
  const recipeTitle = truncate(clean(body.recipeTitle), 140);
  const tags = normalizeTags(body.tags);
  const media = normalizeMedia(body.media, kind);
  const recipe = normalizeRecipe(body.recipe || {});

  if (!caption && !recipeTitle) {
    throw validationError('Add a caption or recipe title before posting.');
  }

  return {
    kind,
    caption,
    recipeTitle,
    tags,
    media,
    recipe
  };
}

export function normalizeProfilePayload(body = {}) {
  const username = normalizeUsername(body.username);
  const bio = truncate(clean(body.bio), 180);
  const avatarUrl = truncate(clean(body.avatarUrl), 900);

  return {
    ...(username ? { username } : {}),
    bio,
    avatarUrl
  };
}

export function normalizeCommentPayload(body = {}) {
  const text = truncate(clean(body.text), 1200);
  const parentId = clean(body.parentId);

  if (text.length < 1) throw validationError('Comment cannot be empty.');

  return {
    text,
    parentId: parentId || null
  };
}

export function normalizeSearchParams(url) {
  const q = truncate(clean(url.searchParams.get('q')), 80);
  const type = clean(url.searchParams.get('type') || 'all').toLowerCase();

  if (!SEARCH_TYPES.has(type)) throw validationError('Search type is not supported.');

  return { q, type };
}

export function parsePagination(url, defaultLimit = 8, maxLimit = 24) {
  const rawLimit = Number(url.searchParams.get('limit')) || defaultLimit;
  const limit = Math.min(maxLimit, Math.max(1, rawLimit));
  const cursor = Math.max(0, Number(url.searchParams.get('cursor')) || 0);

  return { limit, cursor };
}

export function validateUserTarget(currentUserId, targetUserId) {
  if (!targetUserId) throw validationError('User id is required.');
  if (targetUserId === currentUserId) throw validationError('You cannot follow yourself.');
}

export function validationError(message) {
  const error = new Error(message);
  error.status = 400;
  error.publicMessage = message;
  return error;
}

function normalizeMedia(media = {}, kind) {
  const type = clean(media.type || (kind === 'image' ? 'image' : 'video')).toLowerCase();
  if (!MEDIA_TYPES.has(type)) throw validationError('Media type must be image or video.');
  if (kind === 'image' && type !== 'image') throw validationError('Image posts need image media.');
  if (kind === 'reel' && type !== 'video') throw validationError('Reels need video media.');

  const url = truncate(clean(media.url), 1800);
  const dataUrl = truncate(clean(media.dataUrl), 7_000_000);
  const thumbnailUrl = truncate(clean(media.thumbnailUrl), 1800);
  const altText = truncate(clean(media.altText), 160);
  const durationSeconds = clamp(Number(media.durationSeconds) || 0, 0, 7200);

  if (!url && !dataUrl) {
    throw validationError('Add a media URL or upload a media file.');
  }

  if (url && !/^https?:\/\//i.test(url) && !url.startsWith('/')) {
    throw validationError('Media URL must be an http, https, or local URL.');
  }

  return {
    type,
    url,
    dataUrl,
    thumbnailUrl,
    altText,
    durationSeconds
  };
}

function normalizeRecipe(recipe = {}) {
  const ingredients = Array.isArray(recipe.ingredients)
    ? recipe.ingredients.map((item) => truncate(clean(item), 90)).filter(Boolean).slice(0, 40)
    : String(recipe.ingredients || '')
      .split(/\r?\n|,/)
      .map((item) => truncate(clean(item), 90))
      .filter(Boolean)
      .slice(0, 40);

  const cookingTimeMinutes = clamp(Number(recipe.cookingTimeMinutes) || 0, 0, 720);
  const difficulty = clean(recipe.difficulty || '');

  return {
    name: truncate(clean(recipe.name), 140),
    ingredients,
    cookingTimeMinutes,
    difficulty: DIFFICULTIES.has(difficulty) ? difficulty : '',
    notes: truncate(clean(recipe.notes), 1200)
  };
}

function normalizeTags(value) {
  const tags = Array.isArray(value)
    ? value
    : String(value || '').split(',');

  return [...new Set(
    tags
      .map((tag) => clean(tag).toLowerCase().replace(/^#/, ''))
      .map((tag) => tag.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''))
      .filter((tag) => tag.length >= 2)
      .slice(0, 12)
  )];
}

function normalizeUsername(value) {
  const username = clean(value)
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/[^a-z0-9._-]+/g, '')
    .slice(0, 32);

  if (!username) return '';
  if (username.length < 3) throw validationError('Username must be at least 3 characters.');
  return username;
}

function clean(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function truncate(value, max) {
  return String(value || '').slice(0, max);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
