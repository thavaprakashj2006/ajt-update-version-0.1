// Helpers for YouTube: parse links, fetch video metadata, search. Playback always uses the official embed player.
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

const fail = (status, message) => Object.assign(new Error(message), { status });

// Accepts watch / youtu.be / embed / shorts / live URLs or a bare 11-char video ID.
export function parseYouTubeId(input) {
  const raw = String(input || '').trim();
  if (ID_RE.test(raw)) return raw;
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(embed|shorts|live|v)\/([^/?#]+)/);
      if (m) id = m[2];
    }
  }
  return id && ID_RE.test(id) ? id : null;
}

// ISO 8601 (PT1H2M3S) -> seconds
export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
  if (!m) return 0;
  const [d, h, mi, s] = m.slice(1).map(x => Number(x) || 0);
  return d * 86400 + h * 3600 + mi * 60 + s;
}

// search.list returns HTML entities in titles (&amp; &#39; ...)
export function decodeEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

async function ytGet(endpoint, params) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw fail(500, 'YOUTUBE_API_KEY is not set on the server');
  const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
  url.search = new URLSearchParams({ ...params, key }).toString();

  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(8000) }); }
  catch { throw fail(502, 'Could not reach the YouTube API'); }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = data?.error?.errors?.[0]?.reason;
    if (reason === 'quotaExceeded') throw fail(429, 'YouTube API daily quota reached. Try again later');
    throw fail(502, `YouTube API error: ${data?.error?.message || res.status}`);
  }
  return data;
}

const CATEGORY = { 1: 'Film & Animation', 2: 'Autos & Vehicles', 10: 'Music', 15: 'Pets & Animals', 17: 'Sports', 19: 'Travel & Events', 20: 'Gaming', 22: 'People & Blogs', 23: 'Comedy', 24: 'Entertainment', 25: 'News & Politics', 26: 'Howto & Style', 27: 'Education', 28: 'Science & Technology' };

const bestThumb = t => ((t || {}).maxres || (t || {}).standard || (t || {}).high || (t || {}).medium || (t || {}).default || {}).url || '';

export async function fetchYouTubeVideo(id) {
  const data = await ytGet('videos', { part: 'snippet,contentDetails,status', id });
  const v = data.items?.[0];
  if (!v) throw fail(404, 'Video not found, or it is private');
  if (v.status?.embeddable === false) throw fail(400, 'The owner has disabled embedding for this video');
  return {
    title: v.snippet?.title || '',
    channel: v.snippet?.channelTitle || '',
    description: (v.snippet?.description || '').slice(0, 2000),
    thumbnailUrl: bestThumb(v.snippet?.thumbnails),
    durationSec: parseDuration(v.contentDetails?.duration),
    category: CATEGORY[v.snippet?.categoryId] || ''
  };
}

// search.list costs 100 quota units per call (default quota 10,000/day), so results are cached for 10 minutes.
const cache = new Map();
const TTL = 10 * 60 * 1000;
// Public visitors can search, so cap uncached searches per day (YouTube quota resets at midnight Pacific time).
let budget = { day: '', n: 0 };
const dayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const searchLimit = () => Number(process.env.YOUTUBE_SEARCH_DAILY_LIMIT) || 80;
function spend() {
  const day = dayKey();
  if (budget.day !== day) budget = { day, n: 0 };
  if (budget.n >= searchLimit()) throw fail(429, 'YouTube search limit reached for today. Browse trending, or try again tomorrow');
  budget.n++;
}
// One search call returns up to 50 results for the same 100 quota units, so we fetch 50 and let the client reveal them gradually.
export async function searchYouTube(q, pageToken = '') {
  const cacheKey = `${q.toLowerCase()}|${pageToken}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.t < TTL) return hit.items;
  spend();
  const data = await ytGet('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', safeSearch: 'moderate', maxResults: '50', q, ...(pageToken ? { pageToken } : {}) });
  const items = (data.items || []).filter(i => ID_RE.test(i.id?.videoId || '')).map(i => ({
    youtubeId: i.id.videoId,
    title: decodeEntities(i.snippet?.title),
    channel: decodeEntities(i.snippet?.channelTitle),
    thumbnailUrl: bestThumb(i.snippet?.thumbnails)
  }));
  const result = { items, nextPageToken: data.nextPageToken || null };
  cache.set(cacheKey, { t: Date.now(), items: result });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return result;
}

// ---- Trending (videos.list costs only 1 quota unit) and single-video metadata, both cached ----
const trendCache = new Map();
export async function trendingYouTube(type = 'music') {
  const key = type === 'music' ? 'music' : 'all';
  const hit = trendCache.get(key);
  if (hit && Date.now() - hit.t < 30 * 60 * 1000) return hit.items;
  const params = { part: 'snippet,contentDetails,status', chart: 'mostPopular', regionCode: process.env.YOUTUBE_REGION || 'IN', maxResults: '24' };
  if (key === 'music') params.videoCategoryId = '10';
  const data = await ytGet('videos', params);
  const items = (data.items || []).filter(v => ID_RE.test(v.id || '') && v.status?.embeddable !== false).map(v => ({
    youtubeId: v.id, title: v.snippet?.title || '', channel: v.snippet?.channelTitle || '',
    thumbnailUrl: bestThumb(v.snippet?.thumbnails), durationSec: parseDuration(v.contentDetails?.duration)
  }));
  trendCache.set(key, { t: Date.now(), items });
  return items;
}

const metaCache = new Map();
export async function youTubeMeta(id) {
  const hit = metaCache.get(id);
  if (hit && Date.now() - hit.t < 60 * 60 * 1000) return hit.v;
  const v = { youtubeId: id, ...(await fetchYouTubeVideo(id)) };
  metaCache.set(id, { t: Date.now(), v });
  if (metaCache.size > 500) metaCache.delete(metaCache.keys().next().value);
  return v;
}

// ---- Tamil songs (Tamil Nadu feed) ----
// YouTube's API has no state-level trending, so "Tamil Nadu trending" = Tamil-language music, India region,
// most viewed in the last 30 days. Cached for 6 hours and shared by every visitor, so it costs only a few calls a day.
const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/;
export const looksTamil = v => TAMIL_SCRIPT.test(v.title || '') || /tamil|thamil/i.test(`${v.title || ''} ${v.channel || ''}`) || String(v.language || '').toLowerCase().startsWith('ta');

let tamilCache = { t: 0, v: null }, tamilInflight = null;
export function tamilSongs() {
  if (tamilCache.v && Date.now() - tamilCache.t < 6 * 3600e3) return Promise.resolve(tamilCache.v);
  if (tamilInflight) return tamilInflight;
  tamilInflight = (async () => {
    try {
      const base = { part: 'snippet', type: 'video', videoEmbeddable: 'true', videoCategoryId: '10', regionCode: process.env.YOUTUBE_REGION || 'IN', relevanceLanguage: 'ta', order: 'viewCount', maxResults: '50', safeSearch: 'moderate' };
      const search = async extra => { spend(); const d = await ytGet('search', { ...base, ...extra }); return (d.items || []).map(i => i.id?.videoId).filter(id => ID_RE.test(id || '')); };
      const since = new Date(Date.now() - 30 * 864e5).toISOString();
      const recentIds = await search({ q: 'tamil songs', publishedAfter: since });
      const popularIds = await search({ q: 'tamil hit songs' });
      const ids = [...new Set([...recentIds, ...popularIds])];
      const details = new Map();                                   // videos.list: 1 quota unit per 50 ids
      for (let i = 0; i < ids.length; i += 50) {
        const d = await ytGet('videos', { part: 'snippet,contentDetails,status', id: ids.slice(i, i + 50).join(',') });
        for (const v of d.items || []) details.set(v.id, v);
      }
      const build = id => {
        const v = details.get(id);
        if (!v || v.status?.embeddable === false) return null;
        const durationSec = parseDuration(v.contentDetails?.duration);
        if (durationSec < 90 || durationSec > 780) return null;     // real songs only: 1.5 to 13 minutes
        const item = { youtubeId: id, title: decodeEntities(v.snippet?.title), channel: decodeEntities(v.snippet?.channelTitle), thumbnailUrl: bestThumb(v.snippet?.thumbnails), durationSec };
        return looksTamil({ ...item, language: v.snippet?.defaultAudioLanguage || v.snippet?.defaultLanguage }) ? item : null;
      };
      const trending = recentIds.map(build).filter(Boolean);
      const seen = new Set(trending.map(x => x.youtubeId));
      const popular = popularIds.filter(id => !seen.has(id)).map(build).filter(Boolean);
      tamilCache = { t: Date.now(), v: { trending, popular } };
      return tamilCache.v;
    } catch (e) {
      if (tamilCache.v) return tamilCache.v;                       // quota/network problem: keep serving the last good list
      throw e;
    } finally { tamilInflight = null; }
  })();
  return tamilInflight;
}

// ---- Search suggestions (autocomplete) ----
// Uses Google's public suggest endpoint (unofficial, no API key, no quota). If it is unavailable we fall back to built-in Tamil ideas.
export const SEED_QUERIES = ['tamil songs', 'tamil love songs', 'tamil melody songs', 'tamil hit songs', 'tamil kuthu songs', 'tamil new songs', 'tamil old songs', 'tamil devotional songs', 'tamil whatsapp status songs', 'anirudh songs', 'ar rahman tamil hits', 'ilaiyaraaja songs', 'yuvan shankar raja songs', 'sid sriram tamil songs'];
const sugCache = new Map();
export async function suggestQueries(q) {
  const key = q.toLowerCase();
  const hit = sugCache.get(key);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.list;
  let list = [];
  try {
    const res = await fetch(`https://suggestqueries.google.com/complete/search?${new URLSearchParams({ client: 'firefox', ds: 'yt', hl: 'ta', q })}`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) { const data = await res.json(); if (Array.isArray(data?.[1])) list = data[1].filter(x => typeof x === 'string'); }
  } catch { /* fall back below */ }
  if (!list.length) list = SEED_QUERIES.filter(x => x.includes(key));
  list = list.slice(0, 8);
  sugCache.set(key, { t: Date.now(), list });
  if (sugCache.size > 500) sugCache.delete(sugCache.keys().next().value);
  return list;
}

// ---- Shorts: short (<= 60 s) embeddable videos. search.list = 100 quota units + videos.list = 1, cached 30 minutes, counted in the daily search budget ----
const shortsCache = new Map();
export async function shortsYouTube(q = 'tamil shorts', pageToken = '') {
  const key = `${q.toLowerCase()}|${pageToken}`;
  const hit = shortsCache.get(key);
  if (hit && Date.now() - hit.t < 30 * 60 * 1000) return hit.v;
  spend();
  const d = await ytGet('search', { part: 'snippet', type: 'video', videoEmbeddable: 'true', videoDuration: 'short', safeSearch: 'moderate', regionCode: process.env.YOUTUBE_REGION || 'IN', relevanceLanguage: 'ta', maxResults: '50', q: `${q} #shorts`, ...(pageToken ? { pageToken } : {}) });
  const ids = (d.items || []).map(i => i.id?.videoId).filter(id => ID_RE.test(id || ''));
  const items = [];
  if (ids.length) {
    const det = await ytGet('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') });
    for (const v of det.items || []) {
      const durationSec = parseDuration(v.contentDetails?.duration);
      if (!durationSec || durationSec > 60 || v.status?.embeddable === false) continue;
      items.push({ youtubeId: v.id, title: decodeEntities(v.snippet?.title), channel: decodeEntities(v.snippet?.channelTitle), thumbnailUrl: bestThumb(v.snippet?.thumbnails), durationSec });
    }
  }
  const v = { items, nextPageToken: d.nextPageToken || null };
  shortsCache.set(key, { t: Date.now(), v });
  if (shortsCache.size > 100) shortsCache.delete(shortsCache.keys().next().value);
  return v;
}
