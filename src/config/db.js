import pg from 'pg';

// Supabase: Dashboard -> Connect -> "Session pooler" connection string (works over IPv4).
const ssl = process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false };
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl,
  max: Number(process.env.DB_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
pool.on('error', e => console.error('Postgres pool error:', e.message));

export const query = (text, params) => pool.query(text, params);

export async function connectDB() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set in .env (Supabase connection string)');
  const { rows } = await pool.query("select to_regclass('public.users') as users, to_regclass('public.media') as media");
  if (!rows[0].users || !rows[0].media) {
    throw new Error('Tables not found. Run server/sql/schema.sql in the Supabase SQL Editor (or: npm run db:init)');
  }
  const extra = (await pool.query("select to_regclass('public.images') as images, to_regclass('public.password_resets') as resets")).rows[0];
  if (!extra.images || !extra.resets) console.warn('WARNING: tables "images" / "password_resets" are missing. Run server/sql/schema.sql again (safe to re-run) in the Supabase SQL Editor, or: npm run db:init');
  console.log('Postgres connected');
}
