import { Router } from 'express';
import { query } from '../config/db.js';
import { optionalAuth } from '../middleware/auth.js';
import { isUuid, ah } from '../utils/serialize.js';

// Public: visible images (the Home page reads kind=banner). Hidden images are only served to the admin.
const router = Router();
router.use(optionalAuth);
export const mapImage = r => ({ _id: r.id, id: r.id, title: r.title, kind: r.kind, size: r.size, mime: r.mime, visible: r.visible, createdAt: r.created_at, url: `/api/images/${r.id}/file` });

router.get('/', ah(async (req, res) => {
  const kind = ['banner', 'gallery', 'cover'].includes(req.query.kind) ? req.query.kind : '';
  const { rows } = await query('select id, title, kind, size, mime, visible, created_at from images where visible and ($1 = \'\' or kind = $1) order by created_at desc limit 20', [kind]);
  res.json({ items: rows.map(mapImage) });
}));

router.get('/:id/file', ah(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).end();
  const { rows } = await query('select mime, data, visible from images where id = $1', [req.params.id]);
  const r = rows[0];
  if (!r || (!r.visible && req.user?.role !== 'admin')) return res.status(404).end();
  res.set({ 'Content-Type': r.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': r.visible ? 'public, max-age=86400' : 'private, no-store' });
  res.send(r.data);
}));
export default router;
