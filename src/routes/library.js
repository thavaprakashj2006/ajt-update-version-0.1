import { Router } from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { mapMedia, isUuid, ah } from '../utils/serialize.js';

const router = Router();
router.use(requireAuth);

const mapPlaylist = (p, items = []) => ({ _id: p.id, id: p.id, name: p.name, items, createdAt: p.created_at, updatedAt: p.updated_at });
const loadItems = async ids => {
  const out = {};
  if (!ids.length) return out;
  const { rows } = await query('select pi.playlist_id, m.* from playlist_items pi join media m on m.id = pi.media_id where pi.playlist_id = any($1::uuid[]) order by pi.added_at', [ids]);
  for (const r of rows) (out[r.playlist_id] ||= []).push(mapMedia(r));
  return out;
};
const loadOne = async (id, userId) => {
  const { rows } = await query('select * from playlists where id = $1 and user_id = $2', [id, userId]);
  if (!rows[0]) return null;
  return mapPlaylist(rows[0], (await loadItems([id]))[id] || []);
};
const owned = async (req, res) => {
  if (!isUuid(req.params.id)) { res.status(404).json({ message: 'Playlist not found' }); return false; }
  const { rowCount } = await query('select 1 from playlists where id = $1 and user_id = $2', [req.params.id, req.user._id]);
  if (!rowCount) { res.status(404).json({ message: 'Playlist not found' }); return false; }
  return true;
};

router.get('/playlists', ah(async (req, res) => {
  const { rows } = await query('select * from playlists where user_id = $1 order by updated_at desc', [req.user._id]);
  const items = await loadItems(rows.map(r => r.id));
  res.json(rows.map(p => mapPlaylist(p, items[p.id] || [])));
}));
router.post('/playlists', ah(async (req, res) => {
  const name = String(req.body.name || 'My playlist').trim().slice(0, 60) || 'My playlist';
  const { rows } = await query('insert into playlists (user_id, name) values ($1,$2) returning *', [req.user._id, name]);
  res.status(201).json(mapPlaylist(rows[0]));
}));
router.patch('/playlists/:id', ah(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ message: 'Playlist name is required' });
  if (!(await owned(req, res))) return;
  await query('update playlists set name = $1, updated_at = now() where id = $2', [name, req.params.id]);
  res.json(await loadOne(req.params.id, req.user._id));
}));
router.delete('/playlists/:id', ah(async (req, res) => {
  if (!(await owned(req, res))) return;
  await query('delete from playlists where id = $1', [req.params.id]);
  res.json({ ok: true });
}));
router.post('/playlists/:id/items', ah(async (req, res) => {
  if (!(await owned(req, res))) return;
  if (!isUuid(req.body.mediaId) || !(await query('select 1 from media where id = $1', [req.body.mediaId])).rowCount) return res.status(404).json({ message: 'Media not found' });
  await query('insert into playlist_items (playlist_id, media_id) values ($1,$2) on conflict do nothing', [req.params.id, req.body.mediaId]);
  await query('update playlists set updated_at = now() where id = $1', [req.params.id]);
  res.json(await loadOne(req.params.id, req.user._id));
}));
router.delete('/playlists/:id/items/:mediaId', ah(async (req, res) => {
  if (!(await owned(req, res))) return;
  if (isUuid(req.params.mediaId)) await query('delete from playlist_items where playlist_id = $1 and media_id = $2', [req.params.id, req.params.mediaId]);
  res.json(await loadOne(req.params.id, req.user._id));
}));

router.get('/likes', ah(async (req, res) => {
  const { rows } = await query('select m.* from likes l join media m on m.id = l.media_id where l.user_id = $1 order by l.created_at desc', [req.user._id]);
  res.json(rows.map(mapMedia));
}));
router.post('/likes/:mediaId', ah(async (req, res) => {
  if (!isUuid(req.params.mediaId) || !(await query('select 1 from media where id = $1', [req.params.mediaId])).rowCount) return res.status(404).json({ message: 'Media not found' });
  const del = await query('delete from likes where user_id = $1 and media_id = $2', [req.user._id, req.params.mediaId]);
  if (del.rowCount) return res.json({ liked: false });
  await query('insert into likes (user_id, media_id) values ($1,$2) on conflict do nothing', [req.user._id, req.params.mediaId]);
  res.json({ liked: true });
}));
router.get('/history', ah(async (req, res) => {
  const { rows } = await query('select m.* from history h join media m on m.id = h.media_id where h.user_id = $1 order by h.played_at desc limit 100', [req.user._id]);
  res.json(rows.map(mapMedia));
}));
export default router;
