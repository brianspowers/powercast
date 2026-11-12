import fs from 'node:fs';
import path from 'node:path';
import Database, { type Database as DatabaseType } from 'better-sqlite3';
import { config } from '../config.js';
import { INIT_SCHEMA_SQL } from './schema.js';

let dbInstance: DatabaseType | null = null;

export function getDatabase(): DatabaseType {
  if (dbInstance) {
    return dbInstance;
  }

  const defaultProfiles = config.profileNames.map(name => ({
    id: name.toLowerCase(),
    name,
  }));

  // Ensure database directory exists
  const dir = path.dirname(config.databasePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(config.databasePath);

  // Enable WAL mode for high concurrency and performance
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Initialize schema
  db.exec(INIT_SCHEMA_SQL);

  // Migration: ensure last_synced_at column exists
  const podcastColumns = db.pragma('table_info(podcasts)') as Array<{ name: string }>;
  if (podcastColumns.length > 0 && !podcastColumns.some(c => c.name === 'last_synced_at')) {
    db.exec('ALTER TABLE podcasts ADD COLUMN last_synced_at DATETIME;');
  }

  // Seed default profiles (Nora & Ruby) and their playback states
  const insertProfile = db.prepare(`
    INSERT OR IGNORE INTO profiles (id, name)
    VALUES (?, ?)
  `);
  const insertState = db.prepare(`
    INSERT OR IGNORE INTO playback_state (profile_id, status)
    VALUES (?, 'stopped')
  `);

  const seedTransaction = db.transaction(() => {
    for (const profile of defaultProfiles) {
      insertProfile.run(profile.id, profile.name);
      insertState.run(profile.id);
    }
  });

  seedTransaction();

  dbInstance = db;
  return dbInstance;
}

export function closeDatabase(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
