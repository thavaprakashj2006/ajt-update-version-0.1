import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { query } from '../config/db.js';
import { searchYouTube, trendingYouTube, youTubeMeta, tamilSongs, suggestQueries, shortsYouTube } from '../utils/youtube.js';
import { ah } from '../utils/serialize.js';

const router = Router();
router.use(optionalAuth);
const limiter = rateLimit({ windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many searches, slow down a little' } });

router.get('/search', limiter, ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q.length < 2) return res.json({ items: [] });
  const pageToken = String(req.query.pageToken || '');
  if (pageToken && !/^[A-Za-z0-9_-]{1,100}$/.test(pageToken)) return res.status(400).json({ message: 'Invalid page token' });
  res.json(await searchYouTube(q, pageToken));
}));

router.get('/shorts', limiter, ah(async (req, res) => {
  const pageToken = String(req.query.pageToken || '');
  if (pageToken && !/^[A-Za-z0-9_-]{1,100}$/.test(pageToken)) return res.status(400).json({ message: 'Invalid page token' });
  res.json(await shortsYouTube(String(req.query.q || 'tamil shorts').trim().slice(0, 60) || 'tamil shorts', pageToken));
}));

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const clip = (v, n) => String(v || '').slice(0, n);

router.get('/trending', ah(async (req, res) => {
  res.json({ items: await trendingYouTube(req.query.type === 'all' ? 'all' : 'music') });
}));

router.get('/video/:id', ah(async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ message: 'Invalid video id' });
  res.json(await youTubeMeta(req.params.id));
}));

// Remember what the user watched (metadata only). Used for "watch again" and to learn taste.
router.post('/watch', requireAuth, ah(async (req, res) => {
  const id = String(req.body.youtubeId || '');
  if (!ID_RE.test(id)) return res.status(400).json({ message: 'Invalid video id' });
  await query(
    `insert into yt_history (user_id, youtube_id, title, channel, thumbnail_url)
     select $1::uuid, $2, $3, $4, $5 where not exists (select 1 from yt_history where user_id = $1::uuid and youtube_id = $2 and watched_at > now() - interval '10 minutes')`,
    [req.user._id, id, clip(req.body.title, 200), clip(req.body.channel, 100), clip(req.body.thumbnailUrl, 500)]);
  res.json({ ok: true });
}));

router.get('/watched', requireAuth, ah(async (req, res) => {
  const { rows } = await query(
    `select distinct on (youtube_id) youtube_id, title, channel, thumbnail_url, watched_at from yt_history where user_id = $1
     order by youtube_id, watched_at desc`, [req.user._id]);
  rows.sort((a, b) => b.watched_at - a.watched_at);
  res.json({ items: rows.slice(0, 12).map(r => ({ youtubeId: r.youtube_id, title: r.title, channel: r.channel, thumbnailUrl: r.thumbnail_url })) });
}));

// Tamil Nadu feed: { trending: [...], popular: [...] } (cached 6 hours, shared by everyone)
router.get('/tamil', ah(async (req, res) => { res.json(await tamilSongs()); }));

const suggestLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
router.get('/suggest', suggestLimiter, ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  if (!q) return res.json({ items: [] });
  res.json({ items: await suggestQueries(q) });
}));
export default router;
