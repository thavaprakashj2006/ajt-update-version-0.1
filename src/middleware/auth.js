import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { mapUser, isUuid } from '../utils/serialize.js';

export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.accessToken;
    if (!token) return res.status(401).json({ message: 'Please log in' });
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    if (!isUuid(payload.sub)) return res.status(401).json({ message: 'Invalid or expired session' });
    const { rows } = await query('select * from users where id = $1', [payload.sub]);
    const user = rows[0];
    if (!user || user.blocked) return res.status(401).json({ message: 'Account unavailable' });
    req.user = mapUser(user);
    next();
  } catch {
    res.status(401).json({ message: 'Invalid or expired session' });
  }
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Admin access required' });
  next();
}

// Guests are allowed: sets req.user when a valid session exists, otherwise just continues.
export async function optionalAuth(req, res, next) {
  try {
    const token = req.cookies?.accessToken;
    if (token) {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      if (isUuid(payload.sub)) {
        const { rows } = await query('select * from users where id = $1', [payload.sub]);
        if (rows[0] && !rows[0].blocked) req.user = mapUser(rows[0]);
      }
    }
  } catch { /* invalid or expired token = guest */ }
  next();
}
