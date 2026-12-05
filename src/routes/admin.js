import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { query } from '../config/db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { upload, uploadImages, sniffImage } from '../middleware/upload.js';
import { mapImage } from './images.js';
import { parseYouTubeId, fetchYouTubeVideo } from '../utils/youtube.js';
import { mapMedia, mapUser, isUuid, likePattern, ah } from '../utils/serialize.js';

const router = Router();
router.use(requireAuth, requireAdmin);
const publicPath = file => file ? `/uploads/${path.basename(path.dirname(file))}/${path.basename(file)}` : '';
const s = v => (v == null ? '' : String(v));

router.get('/stats', ah(async (req, res) => {
  const { rows } = await query(`select
    (select count(*) from users where role = 'user')::int as users,
    (select count(*) from media where type = 'song')::int as songs,
    (select count(*) from media where type = 'video')::int as videos,
    (select coalesce(sum(plays), 0) from media)::int as plays,
    (select count(*) from images)::int as images`);
  res.json(rows[0]);
}));

// Add a YouTube video by link: only metadata is stored, playback uses the YouTube embed player.
router.post('/videos/youtube', ah(async (req, res) => {
  const id = parseYouTubeId(req.body.url);
  if (!id) return res.status(400).json({ message: 'Please paste a valid YouTube video link' });
  if ((await query('select 1 from media where youtube_id = $1', [id])).rowCount) return res.status(409).json({ message: 'This video is already added' });
  const yt = await fetchYouTubeVideo(id);
  const title = s(req.body.title).trim() || yt.title;
  try {
    const { rows } = await query(
      `insert into media (type, title, artist, description, media_url, media_kind, youtube_id, cover_url, thumbnail_url, duration_sec, category)
       values ('video',$1,$2,$3,$4,'youtube',$5,$6,$6,$7,$8) returning *`,
      [title, yt.channel, yt.description, `https://www.youtube.com/watch?v=${id}`, id, yt.thumbnailUrl, yt.durationSec, yt.category]);
    res.status(201).json(mapMedia(rows[0]));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ message: 'This video is already added' });
    throw e;
  }
}));

const EDITABLE = { title: 'title', artist: 'artist', album: 'album', genre: 'genre', description: 'description', category: 'category', coverUrl: 'cover_url', thumbnailUrl: 'thumbnail_url', featured: 'featured' };

for (const type of ['songs', 'videos']) {
  const kind = type === 'songs' ? 'song' : 'video';
  router.get(`/${type}`, ah(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1), limit = 25;
    const [items, total] = await Promise.all([
      query('select * from media where type = $1 order by created_at desc limit $2 offset $3', [kind, limit, (page - 1) * limit]),
      query('select count(*)::int as n from media where type = $1', [kind])
    ]);
    res.json({ items: items.rows.map(mapMedia), total: total.rows[0].n, page, pages: Math.ceil(total.rows[0].n / limit) });
  }));
  router.post(`/${type}`, upload.fields([{ name: 'media', maxCount: 1 }, { name: 'cover', maxCount: 1 }]), ah(async (req, res) => {
    const mediaFile = req.files?.media?.[0];
    if (!mediaFile && !req.body.mediaUrl) return res.status(400).json({ message: 'Media file or external URL is required' });
    if (!s(req.body.title).trim()) return res.status(400).json({ message: 'Title is required' });
    const cover = req.files?.cover?.[0];
    const { rows } = await query(
      `insert into media (type, title, artist, album, genre, description, category, media_url, media_kind, cover_url, thumbnail_url)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [kind, s(req.body.title).trim(), s(req.body.artist), s(req.body.album), s(req.body.genre), s(req.body.description), s(req.body.category),
        mediaFile ? publicPath(mediaFile.path) : s(req.body.mediaUrl), mediaFile ? 'file' : 'external',
        cover ? publicPath(cover.path) : s(req.body.coverUrl), cover ? publicPath(cover.path) : s(req.body.thumbnailUrl)]);
    res.status(201).json(mapMedia(rows[0]));
  }));
  router.patch(`/${type}/:id`, ah(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Not found' });
    const sets = [], vals = [];
    for (const [key, col] of Object.entries(EDITABLE)) {
      if (req.body[key] === undefined) continue;
      vals.push(col === 'featured' ? !!req.body[key] : s(req.body[key]));
      sets.push(`${col} = $${vals.length}`);
    }
    if (!sets.length) return res.status(400).json({ message: 'Nothing to update' });
    if (sets.some(x => x.startsWith('title')) && !s(req.body.title).trim()) return res.status(400).json({ message: 'Title is required' });
    vals.push(req.params.id, kind);
    const { rows } = await query(`update media set ${sets.join(', ')}, updated_at = now() where id = $${vals.length - 1} and type = $${vals.length} returning *`, vals);
    if (!rows[0]) return res.status(404).json({ message: 'Not found' });
    res.json(mapMedia(rows[0]));
  }));
  router.delete(`/${type}/:id`, ah(async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Not found' });
    const { rows } = await query('delete from media where id = $1 and type = $2 returning *', [req.params.id, kind]);
    const doc = rows[0];
    if (!doc) return res.status(404).json({ message: 'Not found' });
    if (doc.media_kind === 'file' && doc.media_url.startsWith('/uploads/')) {
      const base = path.resolve(process.cwd(), process.env.UPLOAD_DIR || 'uploads');
      const p = path.resolve(base, doc.media_url.replace('/uploads/', ''));
      if (p.startsWith(base + path.sep)) fs.promises.unlink(p).catch(() => {});
    }
    res.json({ ok: true });
  }));
}

// ---- Images: saved in the database, shown/hidden/renamed/deleted by the admin ----
const IMG_KINDS = ['banner', 'gallery', 'cover'];
const imgCols = 'id, title, kind, size, mime, visible, created_at';
router.get('/images', ah(async (req, res) => {
  const { rows } = await query(`select ${imgCols} from images order by created_at desc limit 200`);
  res.json({ items: rows.map(mapImage) });
}));
router.post('/images', uploadImages.array('images', 12), ah(async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ message: 'Choose at least one image' });
  const kind = IMG_KINDS.includes(req.body.kind) ? req.body.kind : 'gallery';
  const out = [];
  for (const f of files) {
    const mime = sniffImage(f.buffer);
    if (!mime) return res.status(400).json({ message: `"${f.originalname}" is not a valid PNG, JPG, WebP or GIF image` });
    const title = f.originalname.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 100);
    const { rows } = await query(`insert into images (title, kind, mime, size, data) values ($1,$2,$3,$4,$5) returning ${imgCols}`, [title, kind, mime, f.size, f.buffer]);
    out.push(mapImage(rows[0]));
  }
  res.status(201).json({ items: out });
}));
router.patch('/images/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Not found' });
  const sets = [], vals = [];
  if (req.body.title !== undefined) { vals.push(s(req.body.title).trim().slice(0, 100)); sets.push(`title = $${vals.length}`); }
  if (req.body.kind !== undefined) { if (!IMG_KINDS.includes(req.body.kind)) return res.status(400).json({ message: 'Invalid type' }); vals.push(req.body.kind); sets.push(`kind = $${vals.length}`); }
  if (req.body.visible !== undefined) { vals.push(!!req.body.visible); sets.push(`visible = $${vals.length}`); }
  if (!sets.length) return res.status(400).json({ message: 'Nothing to update' });
  vals.push(req.params.id);
  const { rows } = await query(`update images set ${sets.join(', ')} where id = $${vals.length} returning ${imgCols}`, vals);
  if (!rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json(mapImage(rows[0]));
}));
router.delete('/images/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'Not found' });
  const { rowCount } = await query('delete from images where id = $1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true });
}));

router.get('/users', ah(async (req, res) => {
  const pat = likePattern(String(req.query.q || ''));
  const { rows } = await query("select * from users where role = 'user' and (username ilike $1 or email ilike $1) order by created_at desc limit 100", [pat]);
  res.json(rows.map(mapUser));
}));
router.patch('/users/:id/block', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'User not found' });
  const { rows } = await query("update users set blocked = $1, updated_at = now() where id = $2 and role = 'user' returning *", [!!req.body.blocked, req.params.id]);
  if (!rows[0]) return res.status(404).json({ message: 'User not found' });
  res.json(mapUser(rows[0]));
}));
router.delete('/users/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ message: 'User not found' });
  const { rowCount } = await query("delete from users where id = $1 and role = 'user'", [req.params.id]);
  if (!rowCount) return res.status(404).json({ message: 'User not found' });
  res.json({ ok: true });
}));
export default router;
