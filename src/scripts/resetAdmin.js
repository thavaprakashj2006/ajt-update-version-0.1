// Applies ADMIN_USERNAME / ADMIN_PASSWORD from server/.env to the admin account in the database.
// Needed because .env is only used the first time the server starts (when no admin exists yet).
// Run from the server folder:  npm run admin:reset
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pool } from '../config/db.js';

const username = (process.env.ADMIN_USERNAME || '').trim();
const password = process.env.ADMIN_PASSWORD || '';
try {
  if (!username || !password) throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD in server/.env first');
  if (username.length < 3 || username.length > 30) throw new Error('ADMIN_USERNAME must be 3 to 30 characters');
  const hash = await bcrypt.hash(password, 12);
  const email = username.toLowerCase();
  // 1) a user with this username becomes the admin (new password, unblocked)
  let r = await pool.query("update users set password_hash = $1, role = 'admin', blocked = false, updated_at = now() where username = $2 returning id", [hash, username]);
  // 2) otherwise rename the existing admin
  if (!r.rowCount) r = await pool.query("update users set username = $1, email = $2, password_hash = $3, blocked = false, updated_at = now() where id = (select id from users where role = 'admin' order by created_at limit 1) returning id", [username, email, hash]);
  // 3) otherwise create one
  if (!r.rowCount) { await pool.query("insert into users (username, email, password_hash, role) values ($1,$2,$3,'admin')", [username, email, hash]); console.log('Admin account created'); }
  else console.log('Admin account updated');
  console.log(`Admin login now: username "${username}" with the ADMIN_PASSWORD from .env`);
} catch (e) {
  console.error('Reset failed:', e.code === '23505' ? 'another user already uses that email/username' : e.message);
  process.exitCode = 1;
}
await pool.end();
