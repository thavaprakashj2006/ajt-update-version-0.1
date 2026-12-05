import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../sql/schema.sql');
try {
  await pool.query(fs.readFileSync(file, 'utf8'));
  console.log('Schema applied');
} catch (e) { console.error('Schema failed:', e.message); process.exitCode = 1; }
await pool.end();
