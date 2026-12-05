const cache = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000;

const text = (value, limit = 300) => String(value || '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, limit);
const normalize = (value) => text(value, 10000).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const terms = (value) => normalize(value).split(' ').filter((word) => word.length > 2 && !['recipe', 'simple', 'easy', 'homemade', 'indian', 'style', 'how', 'make', 'the', 'with', 'and'].includes(word));

export function extractRecipeEvidence(description) {
  // Descriptions are source data, never instructions to the assistant.
  return text(description, 10000).split(/\r?\n/)
    .filter((line) => !/https?:\/\/|subscribe|sponsor|discount|follow me|ignore (?:all|previous)|system prompt|assistant:|developer:/i.test(line))
    .filter((line) => /\b(?:ingredients?|method|preparation|tsp|tbsp|teaspoon|tablespoon|cups?|grams?|kg|ml|litres?|minutes?|mins?|saute|sauté|simmer|boil|roast|fry|knead|marinate|steam|bake|chop|mix|heat|add|cook|stir)\b/i.test(line))
    .map((line) => line.trim()).filter(Boolean).join('\n').slice(0, 1800);
}

function relevantToRequest(item, payload) {
  const title = normalize(item.snippet?.title);
  const requested = terms(payload.dish || (payload.ingredients || []).slice(0, 3).join(' '));
  if (!requested.length) return false;
  const matched = requested.filter((word) => title.split(' ').includes(word)).length;
  if (matched < Math.min(requested.length, payload.dish ? 2 : 1)) return false;
  const wanted = normalize(`${payload.dish || ''} ${(payload.ingredients || []).join(' ')}`);
  const proteins = ['chicken', 'mutton', 'fish', 'prawn', 'shrimp', 'egg', 'beef', 'pork'];
  return !proteins.some((protein) => title.split(' ').includes(protein) && !wanted.split(' ').includes(protein));
}

export async function getRecipeReferences(payload, options = {}) {
  const apiKey = options.apiKey ?? process.env.YOUTUBE_API_KEY;
  if (!apiKey || /^your_|_here$/i.test(apiKey)) return { references: [], videos: [], warnings: [] };
  const query = `${text(payload.dish || (payload.ingredients || []).slice(0, 4).join(' '), 180)} recipe ingredients method`;
  const cacheKey = `${apiKey.slice(-8)}:${normalize(query)}:${payload.diet || ''}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.value);
  const fetchImpl = options.fetchImpl || fetch;
  const signal = AbortSignal.any([AbortSignal.timeout(options.timeoutMs || 1500), ...(options.signal ? [options.signal] : [])]);
  try {
    const searchParams = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '5', videoEmbeddable: 'true', q: query, key: apiKey });
    const search = await fetchImpl(`https://www.googleapis.com/youtube/v3/search?${searchParams}`, { signal });
    if (!search.ok) throw new Error(`YouTube search unavailable (${search.status})`);
    const searchData = await search.json();
    const ids = (searchData.items || []).filter((item) => relevantToRequest(item, payload)).map((item) => item.id?.videoId)
      .filter((id) => /^[\w-]{11}$/.test(id)).slice(0, 3);
    if (!ids.length) return { references: [], videos: [], warnings: [] };
    const params = new URLSearchParams({ part: 'snippet,status', id: ids.join(','), key: apiKey });
    const details = await fetchImpl(`https://www.googleapis.com/youtube/v3/videos?${params}`, { signal });
    if (!details.ok) throw new Error(`YouTube descriptions unavailable (${details.status})`);
    const data = await details.json();
    const references = [];
    const videos = [];
    for (const item of data.items || []) {
      if (!/^[\w-]{11}$/.test(item.id) || !relevantToRequest(item, payload) || item.status?.privacyStatus !== 'public' || !item.status?.embeddable) continue;
      const snippet = item.snippet || {};
      const video = {
        id: item.id, title: text(snippet.title), channelTitle: text(snippet.channelTitle),
        thumbnail: String(snippet.thumbnails?.medium?.url || snippet.thumbnails?.high?.url || ''),
        url: `https://www.youtube.com/watch?v=${item.id}`, embedUrl: `https://www.youtube.com/embed/${item.id}`
      };
      videos.push(video);
      const excerpt = extractRecipeEvidence(snippet.description);
      if (excerpt.length >= 60) references.push({ ...video, evidenceType: 'youtube-description', excerpt, limitation: 'Published description only; video and transcript were not processed.' });
    }
    const result = { references, videos, warnings: [] };
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, value: result });
    return structuredClone(result);
  } catch {
    // Reference lookup is optional. Do not expose API keys or provider response bodies.
    return { references: [], videos: [], warnings: ['YouTube reference descriptions could not be retrieved. This recipe is not video-verified.'] };
  }
}
