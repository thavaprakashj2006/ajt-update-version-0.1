import multer from 'multer';
import path from 'path';
import fs from 'fs';

const base = path.resolve(process.cwd(), process.env.UPLOAD_DIR || 'uploads');
for (const folder of ['audio', 'video', 'images']) fs.mkdirSync(path.join(base, folder), { recursive: true });

const storage = multer.diskStorage({
  destination(req, file, cb) {
    const isVideo = file.mimetype.startsWith('video/');
    const isAudio = file.mimetype.startsWith('audio/');
    cb(null, path.join(base, isVideo ? 'video' : isAudio ? 'audio' : 'images'));
  },
  filename(req, file, cb) {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safe}`);
  }
});
const allowed = /^(audio\/|video\/|image\/)/;
export const upload = multer({
  storage,
  limits: { fileSize: (Number(process.env.MAX_FILE_SIZE_MB) || 500) * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (!allowed.test(file.mimetype)) return cb(new Error('Only audio, video and image files are allowed'));
    cb(null, true);
  }
});

// Images saved by the admin go into the database (memory -> bytea), not onto the disk.
export const uploadImages = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 12 },
  fileFilter(req, file, cb) {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.mimetype)) return cb(new Error('Only PNG, JPG, WebP or GIF images are allowed'));
    cb(null, true);
  }
});
// Do not trust the browser's mime type: check the real file signature. (SVG is refused on purpose: it can carry scripts.)
export function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
