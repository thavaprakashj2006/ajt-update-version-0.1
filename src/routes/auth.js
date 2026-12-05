import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { query } from '../config/db.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { setTokenCookie, clearTokenCookie } from '../utils/token.js';
import { mapUser, ah } from '../utils/serialize.js';
import { sendMail, mailConfigured } from '../utils/mailer.js';

const router = Router();
// Only failed logins count; the message is JSON so the login page can show it.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true, message: { message: 'Too many failed login attempts. Please wait 15 minutes and try again.' } });
const safeUser = u => ({ id: u._id, username: u.username, email: u.email, role: u.role, avatar: u.avatar });
const str = v => (typeof v === 'string' ? v : '');

router.post('/signup', ah(async (req, res) => {
  const username = str(req.body.username).trim(), email = str(req.body.email).toLowerCase().trim();
  const password = str(req.body.password), confirmPassword = str(req.body.confirmPassword);
  if (!username || !email || !password) return res.status(400).json({ message: 'All fields are required' });
  if (username.length < 3 || username.length > 30) return res.status(400).json({ message: 'Username must be 3-30 characters' });
  if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters' });
  if (password !== confirmPassword) return res.status(400).json({ message: 'Passwords do not match' });
  const exists = await query('select 1 from users where username = $1 or email = $2', [username, email]);
  if (exists.rowCount) return res.status(409).json({ message: 'Username or email already exists' });
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const { rows } = await query('insert into users (username, email, password_hash) values ($1,$2,$3) returning *', [username, email, passwordHash]);
    const user = mapUser(rows[0]);
    setTokenCookie(res, user, false);
    res.status(201).json({ user: safeUser(user) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ message: 'Username or email already exists' });
    throw e;
  }
}));

router.post('/login', loginLimiter, ah(async (req, res) => {
  const identifier = str(req.body.identifier).trim(), password = str(req.body.password);
  const { rows } = await query('select * from users where email = $1 or username = $2 limit 1', [identifier.toLowerCase(), identifier]);
  const row = rows[0];
  if (!row || !(await bcrypt.compare(password, row.password_hash))) return res.status(401).json({ message: 'Invalid credentials' });
  if (row.blocked) return res.status(403).json({ message: 'This account is blocked' });
  if (row.role !== 'user') return res.status(403).json({ message: 'Use Admin Login for this account' });
  const user = mapUser(row);
  setTokenCookie(res, user, !!req.body.remember);
  res.json({ user: safeUser(user) });
}));

router.post('/admin-login', loginLimiter, ah(async (req, res) => {
  const username = str(req.body.username).trim(), password = str(req.body.password);
  const { rows } = await query("select * from users where username = $1 and role = 'admin'", [username]);
  const row = rows[0];
  if (!row || !(await bcrypt.compare(password, row.password_hash))) return res.status(401).json({ message: 'Invalid admin credentials' });
  const user = mapUser(row);
  setTokenCookie(res, user, !!req.body.remember);
  res.json({ user: safeUser(user) });
}));


// ---- Forgot / reset password ----
const forgotLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many reset requests. Please try again in an hour.' } });
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many attempts. Please wait 15 minutes.' } });
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const GENERIC = { message: 'If an account matches, a password reset link has been sent. Check your inbox and spam folder. The link works for 30 minutes.' };

// Same answer whether or not the account exists, so nobody can use this form to find out who has an account.
router.post('/forgot-password', forgotLimiter, ah(async (req, res) => {
  const id = str(req.body.identifier).trim().slice(0, 100);
  if (!id) return res.status(400).json({ message: 'Enter your email or username' });
  const { rows } = await query('select * from users where email = $1 or username = $2 limit 1', [id.toLowerCase(), id]);
  const row = rows[0];
  let devLink;
  if (row && !row.blocked) {
    const token = crypto.randomBytes(32).toString('hex');
    await query('delete from password_resets where user_id = $1 or expires_at < now()', [row.id]);
    await query("insert into password_resets (user_id, token_hash, expires_at) values ($1, $2, now() + interval '30 minutes')", [row.id, sha(token)]);
    const origin = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').replace(/\/$/, '');
    const link = `${origin}/reset-password?token=${token}`;
    try {
      await sendMail({
        to: row.email, subject: 'Reset your AJT password',
        text: `Hi ${row.username},\n\nUse this link to choose a new password (valid for 30 minutes):\n${link}\n\nIf you did not ask for this, ignore this email; your password stays the same.`,
        html: `<p>Hi ${row.username.replace(/[<>&]/g, '')},</p><p><a href="${link}">Choose a new password</a> (valid for 30 minutes).</p><p>If you did not ask for this, ignore this email; your password stays the same.</p>`
      });
    } catch (e) { console.error('Reset email failed:', e.message); }
    if (process.env.NODE_ENV !== 'production' && !mailConfigured()) devLink = link;   // local testing only
  }
  res.json(devLink ? { ...GENERIC, devLink } : GENERIC);
}));

router.post('/reset-password', resetLimiter, ah(async (req, res) => {
  const token = str(req.body.token), password = str(req.body.password), confirmPassword = str(req.body.confirmPassword);
  const bad = { message: 'This reset link is invalid or has expired. Please request a new one.' };
  if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).json(bad);
  if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters' });
  if (password !== confirmPassword) return res.status(400).json({ message: 'Passwords do not match' });
  // consuming the token is one atomic statement, so a link can be used only once
  const used = await query('update password_resets set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning user_id', [sha(token)]);
  if (!used.rowCount) return res.status(400).json(bad);
  const hash = await bcrypt.hash(password, 12);
  await query('update users set password_hash = $1, updated_at = now() where id = $2', [hash, used.rows[0].user_id]);
  await query('delete from password_resets where user_id = $1', [used.rows[0].user_id]);
  clearTokenCookie(res);
  res.json({ message: 'Password updated. You can log in now.' });
}));

router.post('/logout', (req, res) => { clearTokenCookie(res); res.json({ message: 'Logged out' }); });
router.get('/me', optionalAuth, (req, res) => res.json({ user: req.user ? safeUser(req.user) : null }));
export default router;
