// Simple, explainable recommender (content-based + popularity + freshness). No ML service needed.
// Works on objects returned by mapMedia(): { _id, type, title, artist, album, genre, category, plays, createdAt }.
const STOP = new Set(['the','and','feat','official','video','audio','lyrics','lyric','song','full','from','with','live','remix','music','new','latest','this','that','you','your']);
const norm = s => String(s || '').trim().toLowerCase();
export const tokens = s => String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length > 2 && !STOP.has(t));

// Features of one item, each with a strength: same artist matters most, title words least.
export function features(m) {
  const f = new Map();
  const add = (k, v, w) => { if (v) f.set(`${k}:${v}`, w); };
  add('artist', norm(m.artist), 3);
  add('genre', norm(m.genre), 2);
  add('category', norm(m.category), 2);
  add('album', norm(m.album), 1.5);
  add('type', m.type, 0.5);
  for (const t of new Set(tokens(m.title))) add('t', t, 0.6);
  return f;
}

// Taste profile = weighted counts of features from what the user liked / played / watched on YouTube.
export function buildProfile({ liked = [], history = [], watched = [] }) {
  const p = new Map();
  const bump = (m, w) => { for (const [k, fw] of features(m)) p.set(k, (p.get(k) || 0) + w * (fw / 3)); };
  liked.forEach((m, i) => bump(m, 3 * Math.pow(0.98, i)));            // likes count 3x
  history.forEach((m, i) => bump(m, Math.pow(0.98, i)));              // recent plays count more
  watched.forEach((w, i) => bump({ artist: w.channel, title: w.title, type: 'video' }, 0.8 * Math.pow(0.98, i)));
  return p;
}

const affinity = (m, profile) => { let a = 0; for (const [k, w] of features(m)) a += w * Math.log1p(profile.get(k) || 0); return a; };
const freshness = (m, now) => Math.exp(-Math.max(0, (now - new Date(m.createdAt)) / 864e5) / 30);

// Rank items for one user. With an empty profile (new user) it falls back to popularity + freshness.
export function rankForUser(cands, { profile = new Map(), recentIds = new Set(), exclude = new Set(), now = Date.now() } = {}) {
  const list = cands.filter(m => !exclude.has(m._id));
  const aff = list.map(m => affinity(m, profile));
  const maxAff = Math.max(1e-9, ...aff);
  const maxPop = Math.max(1, ...list.map(m => Math.log1p(m.plays || 0)));
  return list.map((m, i) => {
    let score = 0.6 * (aff[i] / maxAff) + 0.25 * (Math.log1p(m.plays || 0) / maxPop) + 0.15 * freshness(m, now);
    if (recentIds.has(m._id)) score *= 0.5;                            // heard it very recently: show other things first
    return { item: m, score };
  }).sort((a, b) => b.score - a.score);
}

// "Up next" for a given item: similar items first, lightly personalised.
export function relatedTo(seed, cands, { profile = new Map(), now = Date.now() } = {}) {
  const sf = features(seed);
  const seedTotal = [...sf.values()].reduce((a, b) => a + b, 0) || 1;
  const list = cands.filter(m => m._id !== seed._id);
  const aff = list.map(m => affinity(m, profile));
  const maxAff = Math.max(1e-9, ...aff);
  const maxPop = Math.max(1, ...list.map(m => Math.log1p(m.plays || 0)));
  return list.map((m, i) => {
    let sim = 0; const mf = features(m);
    for (const [k, w] of sf) if (mf.has(k)) sim += w;
    return { item: m, score: 0.6 * (sim / seedTotal) + 0.2 * (aff[i] / maxAff) + 0.15 * (Math.log1p(m.plays || 0) / maxPop) + 0.05 * freshness(m, now) };
  }).sort((a, b) => b.score - a.score);
}

// Keep the list varied: at most `perArtist` items from the same artist/channel.
export function diversify(ranked, limit = 20, perArtist = 3) {
  const out = [], skipped = [], seen = new Map();
  for (const { item } of ranked) {
    const a = norm(item.artist);
    if (a && (seen.get(a) || 0) >= perArtist) { skipped.push(item); continue; }
    if (a) seen.set(a, (seen.get(a) || 0) + 1);
    out.push(item);
    if (out.length >= limit) return out;
  }
  return out.concat(skipped).slice(0, limit);
}
