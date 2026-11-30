export const INIT_SCHEMA_SQL = `
-- Profiles table (hardcoded Nora & Ruby seeded initially)
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_device_id TEXT UNIQUE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Device-to-profile mapping for shared/non-primary devices
CREATE TABLE IF NOT EXISTS device_sessions (
  device_id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  last_active_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
);

-- Known Echo devices seen by the skill (for friendly labels & home assignment in Admin UI)
CREATE TABLE IF NOT EXISTS known_devices (
  device_id TEXT PRIMARY KEY,
  label TEXT,
  last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Podcasts table
CREATE TABLE IF NOT EXISTS podcasts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  feed_url TEXT UNIQUE NOT NULL,
  image_url TEXT,
  description TEXT,
  is_active BOOLEAN DEFAULT 1,
  last_synced_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Episodes table
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  podcast_id TEXT NOT NULL,
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  audio_url TEXT NOT NULL,
  pub_date DATETIME,
  duration_seconds INTEGER,
  episode_number INTEGER,
  season_number INTEGER,
  description TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (podcast_id) REFERENCES podcasts(id) ON DELETE CASCADE,
  UNIQUE(podcast_id, guid)
);

-- User-specific playback queue
CREATE TABLE IF NOT EXISTS queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
  FOREIGN KEY (episode_id) REFERENCES episodes(id) ON DELETE CASCADE
);

-- Current playback state per profile
CREATE TABLE IF NOT EXISTS playback_state (
  profile_id TEXT PRIMARY KEY,
  current_episode_id TEXT,
  current_device_id TEXT,
  offset_ms INTEGER DEFAULT 0,
  status TEXT DEFAULT 'stopped',          -- 'playing', 'paused', 'stopped'
  play_mode TEXT DEFAULT 'normal',         -- 'normal', 'random', 'queue'
  active_podcast_id TEXT,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
  FOREIGN KEY (current_episode_id) REFERENCES episodes(id) ON DELETE SET NULL,
  FOREIGN KEY (active_podcast_id) REFERENCES podcasts(id) ON DELETE SET NULL
);

-- Playback history & listen completion per profile
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  last_offset_ms INTEGER DEFAULT 0,
  completed BOOLEAN DEFAULT 0,
  played_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
  FOREIGN KEY (episode_id) REFERENCES episodes(id) ON DELETE CASCADE
);

-- Indexes for fast query lookups
CREATE INDEX IF NOT EXISTS idx_device_sessions_device ON device_sessions(device_id);
CREATE INDEX IF NOT EXISTS idx_episodes_podcast_id ON episodes(podcast_id);
CREATE INDEX IF NOT EXISTS idx_episodes_pub_date ON episodes(pub_date DESC);
CREATE INDEX IF NOT EXISTS idx_episodes_number ON episodes(episode_number);
CREATE INDEX IF NOT EXISTS idx_queue_profile_pos ON queue(profile_id, position ASC);
CREATE INDEX IF NOT EXISTS idx_history_profile_ep ON history(profile_id, episode_id);
CREATE INDEX IF NOT EXISTS idx_history_played_at ON history(profile_id, played_at DESC);
`;
