import { Router } from 'express';
import { query } from '../config/db.js';
import rateLimit from 'express-rate-limit';
import { optionalAuth } from '../middleware/auth.js';
import { mapMedia, isUuid, likePattern, ah } from '../utils/serialize.js';

const router = Router();
router.use(optionalAuth);   // browsing is public; login only adds history and personalisation

const listHandler = (kind, searchCols) => ah(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1), limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const params = [kind];
  let where = 'type = $1';
  const q = String(req.query.q || '').trim();
  if (q) { params.push(likePattern(q)); where += ` and (${searchCols.map(c => `${c} ilike $2`).join(' or ')})`; }
  const [items, total] = await Promise.all([
    query(`select * from media where ${where} order by created_at desc limit ${limit} offset ${(page - 1) * limit}`, params),
    query(`select count(*)::int as n from media where ${where}`, params)
  ]);
  res.json({ items: items.rows.map(mapMedia), page, pages: Math.ceil(total.rows[0].n / limit), total: total.rows[0].n });
});

router.get('/songs', listHandler('song', ['title', 'artist', 'album', 'genre']));
router.get('/videos', listHandler('video', ['title', 'description', 'category']));

router.get('/search', ah(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ items: [] });
  const cols = ['title', 'artist', 'album', 'genre', 'description'];
  const { rows } = await query(`select * from media where ${cols.map(c => `${c} ilike $1`).join(' or ')} order by created_at desc limit 30`, [likePattern(q)]);
  res.json({ items: rows.map(mapMedia) });
}));

// Shorts feed (own): videos in the category "Shorts", or any video of 61 seconds or less (YouTube links store their duration).
router.get('/shorts', ah(async (req, res) => {
  const { rows } = await query("select * from media where type = 'video' and (category ilike 'short%' or duration_sec between 1 and 61) order by created_at desc limit 50");
  res.json({ items: rows.map(mapMedia) });
}));

router.get('/media/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Media not found' });
  const { rows } = await query('select * from media where id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ message: 'Media not found' });
  res.json(mapMedia(rows[0]));
}));

// Counts one view. Logged-in users also get history. Repeats within a minute (refresh spam) are ignored.
const playLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
const guestSeen = new Map();
router.post('/:id/play', playLimiter, ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Media not found' });
  if (!(await query('select 1 from media where id = $1', [req.params.id])).rowCount) return res.status(404).json({ message: 'Media not found' });
  if (!req.user) {
    const key = `${req.ip}:${req.params.id}`, now = Date.now();
    if (guestSeen.size > 5000) for (const [k, t] of guestSeen) if (now - t > 60000) guestSeen.delete(k);
    if (guestSeen.has(key) && now - guestSeen.get(key) < 60000) return res.json({ ok: true, counted: false });
    guestSeen.set(key, now);
    await query('update media set plays = plays + 1 where id = $1', [req.params.id]);
    return res.json({ ok: true, counted: true });
  }
  const ins = await query(
    `insert into history (user_id, media_id)
     select $1::uuid, $2::uuid where not exists (select 1 from history where user_id = $1::uuid and media_id = $2::uuid and played_at > now() - interval '1 minute')
     returning id`, [req.user._id, req.params.id]);
  if (ins.rowCount) await query('update media set plays = plays + 1 where id = $1', [req.params.id]);
  res.json({ ok: true, counted: ins.rowCount > 0 });
}));
export default router;
