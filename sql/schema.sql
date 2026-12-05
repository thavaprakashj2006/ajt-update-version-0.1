-- Streamify schema for Supabase (Postgres).
-- Run once: Supabase Dashboard -> SQL Editor -> paste -> Run   (or: npm run db:init)

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (char_length(username) between 3 and 30),
  email text not null unique,
  password_hash text not null,
  role text not null default 'user' check (role in ('user','admin')),
  avatar text not null default '',
  blocked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists media (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('song','video')),
  title text not null,
  artist text not null default '',
  album text not null default '',
  genre text not null default '',
  description text not null default '',
  category text not null default '',
  media_url text not null,
  media_kind text not null default 'file' check (media_kind in ('file','external','youtube')),
  youtube_id text not null default '',
  duration_sec integer not null default 0,
  cover_url text not null default '',
  thumbnail_url text not null default '',
  plays integer not null default 0,
  featured boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists media_type_created_idx on media (type, created_at desc);
create unique index if not exists media_youtube_unique on media (youtube_id) where youtube_id <> '';

create table if not exists playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists playlists_user_idx on playlists (user_id, updated_at desc);

create table if not exists playlist_items (
  playlist_id uuid not null references playlists(id) on delete cascade,
  media_id uuid not null references media(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (playlist_id, media_id)
);

create table if not exists likes (
  user_id uuid not null references users(id) on delete cascade,
  media_id uuid not null references media(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, media_id)
);

create table if not exists history (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  media_id uuid not null references media(id) on delete cascade,
  played_at timestamptz not null default now()
);
create index if not exists history_user_idx on history (user_id, played_at desc);

-- The API server connects with the database password, which bypasses RLS.
-- Enabling RLS with no policies means Supabase's public (anon) API cannot read or write these tables.
alter table users enable row level security;
alter table media enable row level security;
alter table playlists enable row level security;
alter table playlist_items enable row level security;
alter table likes enable row level security;
alter table history enable row level security;

-- ---- Recommendations (safe to re-run) ----
-- What a user watched on YouTube (metadata only), used for "watch again" and to learn taste.
create table if not exists yt_history (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  youtube_id text not null,
  title text not null default '',
  channel text not null default '',
  thumbnail_url text not null default '',
  watched_at timestamptz not null default now()
);
create index if not exists yt_history_user_idx on yt_history (user_id, watched_at desc);
create index if not exists history_media_idx on history (media_id, played_at desc);
alter table yt_history enable row level security;

-- ---- Admin images + password reset (safe to re-run) ----
-- Images are stored in the database (bytea) so they survive server restarts/redeploys (Render's disk is wiped).
create table if not exists images (
  id uuid primary key default gen_random_uuid(),
  title text not null default '',
  kind text not null default 'gallery' check (kind in ('banner','gallery','cover')),
  mime text not null,
  size integer not null,
  data bytea not null,
  visible boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists images_kind_idx on images (kind, visible, created_at desc);
alter table images enable row level security;

-- One-time password reset links. Only a SHA-256 hash of the token is stored.
create table if not exists password_resets (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists password_resets_user_idx on password_resets (user_id);
alter table password_resets enable row level security;
