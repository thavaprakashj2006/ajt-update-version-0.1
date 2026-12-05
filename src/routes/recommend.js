import { Router } from 'express';
import { query } from '../config/db.js';
import { optionalAuth } from '../middleware/auth.js';
import { mapMedia, isUuid, ah } from '../utils/serialize.js';
import { buildProfile, rankForUser, relatedTo, diversify } from '../utils/recommend.js';

const router = Router();
router.use(optionalAuth);

async function taste(userId) {
  if (!userId) return { profile: new Map(), history: [], recentIds: new Set() };   // guest: popular + fresh only
  const [liked, hist, yt] = await Promise.all([
    query('select m.* from likes l join media m on m.id = l.media_id where l.user_id = $1 order by l.created_at desc limit 100', [userId]),
    query('select m.* from history h join media m on m.id = h.media_id where h.user_id = $1 order by h.played_at desc limit 200', [userId]),
    query('select channel, title from yt_history where user_id = $1 order by watched_at desc limit 100', [userId])
  ]);
  const likedM = liked.rows.map(mapMedia), histM = hist.rows.map(mapMedia);
  return { profile: buildProfile({ liked: likedM, history: histM, watched: yt.rows }), history: histM, recentIds: new Set(histM.slice(0, 20).map(m => m._id)) };
}

// Home feed: several ranked rows.
router.get('/home', ah(async (req, res) => {
  const [cands, trend, t] = await Promise.all([
    query('select * from media order by created_at desc limit 500'),
    query(`select m.* from media m left join history h on h.media_id = m.id and h.played_at > now() - interval '7 days'
           group by m.id order by count(h.id) desc, m.plays desc, m.created_at desc limit 20`),
    taste(req.user?._id)
  ]);
  const all = cands.rows.map(mapMedia);
  const ctx = { profile: t.profile, recentIds: t.recentIds };
  const rank = list => diversify(rankForUser(list, ctx), 20, 3);
  const seen = new Set(), recent = [];
  for (const m of t.history) if (!seen.has(m._id)) { seen.add(m._id); recent.push(m); if (recent.length >= 12) break; }

  const personalized = t.profile.size > 0;
  const sections = [
    { id: 'recommended', title: personalized ? 'Recommended for you' : 'Popular on Streamify', items: rank(all) },
    { id: 'music', title: 'Music for you', items: rank(all.filter(m => m.type === 'song')) },
    { id: 'videos', title: 'Videos for you', items: rank(all.filter(m => m.type === 'video')) },
    { id: 'trending', title: 'Trending now', items: trend.rows.map(mapMedia) },
    { id: 'new', title: 'New uploads', items: all.slice(0, 12) },
    { id: 'recent', title: 'Play again', items: recent }
  ].filter(s => s.items.length);
  res.json({ personalized, sections });
}));

// "Up next" for a watch page / autoplay after a song ends.
router.get('/related/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Media not found' });
  const seedRow = await query('select * from media where id = $1', [req.params.id]);
  if (!seedRow.rows[0]) return res.status(404).json({ message: 'Media not found' });
  const [cands, t] = await Promise.all([query('select * from media where id <> $1 order by created_at desc limit 500', [req.params.id]), taste(req.user?._id)]);
  const items = diversify(relatedTo(mapMedia(seedRow.rows[0]), cands.rows.map(mapMedia), { profile: t.profile }), 20, 4);
  res.json({ items });
}));
export default router;
