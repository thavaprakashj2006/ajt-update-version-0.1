// DB rows (snake_case) -> API objects. `_id` is kept so the React client works unchanged.
export const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

export const mapMedia = r => r && ({
  _id: r.id, id: r.id, type: r.type, title: r.title, artist: r.artist, album: r.album, genre: r.genre,
  description: r.description, category: r.category, mediaUrl: r.media_url, mediaKind: r.media_kind,
  youtubeId: r.youtube_id, durationSec: r.duration_sec, coverUrl: r.cover_url, thumbnailUrl: r.thumbnail_url,
  plays: r.plays, featured: r.featured, createdAt: r.created_at, updatedAt: r.updated_at
});

export const mapUser = r => r && ({
  _id: r.id, id: r.id, username: r.username, email: r.email, role: r.role, avatar: r.avatar,
  blocked: r.blocked, createdAt: r.created_at
});

// Escape LIKE wildcards in user search text.
export const likePattern = q => `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;

// Express 4 does not catch rejected promises from async handlers; this forwards them to the error handler.
export const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
