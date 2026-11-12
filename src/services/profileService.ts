import { getDatabase } from '../db/index.js';

export interface Profile {
  id: string;
  name: string;
  default_device_id?: string | null;
  created_at?: string;
}

export class ProfileService {
  /**
   * Resolves who is speaking on a given device.
   * Priority:
   * 1. Explicitly spoken name (e.g., "Nora" or "Ruby")
   * 2. Active session profile (e.g. kid identified themselves earlier in this conversation)
   * 3. Device's default primary user (profiles.default_device_id)
   * 4. Recent active user on this shared device (within last 30 minutes)
   */
  static resolveProfile(deviceId: string, spokenName?: string, sessionProfileId?: string): Profile | null {
    const db = getDatabase();

    // 1. Explicit name provided in the utterance
    if (spokenName && spokenName.trim()) {
      const normalized = spokenName.trim().toLowerCase();
      const profile = db.prepare(`
        SELECT * FROM profiles 
        WHERE LOWER(id) = ? OR LOWER(name) = ?
      `).get(normalized, normalized) as Profile | undefined;

      if (profile) {
        // Remember that this profile is now active on this device
        this.setActiveDeviceSession(deviceId, profile.id);
        return profile;
      }
    }

    // 2. Active session profile (e.g. kid identified themselves earlier in this conversation)
    if (sessionProfileId) {
      const profile = this.getProfileById(sessionProfileId);
      if (profile) return profile;
    }

    // 3. Check if this device is assigned as a default primary device
    const primaryProfile = db.prepare(`
      SELECT * FROM profiles 
      WHERE default_device_id = ?
    `).get(deviceId) as Profile | undefined;

    if (primaryProfile) {
      return primaryProfile;
    }

    // 4. Check if there is an active session on this shared device within the last 30 minutes
    const session = db.prepare(`
      SELECT p.* 
      FROM device_sessions ds
      JOIN profiles p ON ds.profile_id = p.id
      WHERE ds.device_id = ?
        AND ds.last_active_at >= datetime('now', '-30 minutes')
    `).get(deviceId) as Profile | undefined;

    if (session) {
      return session;
    }

    return null;
  }

  /**
   * Associates a device with a profile for the current/future sessions
   */
  static setActiveDeviceSession(deviceId: string, profileId: string): void {
    const db = getDatabase();
    db.prepare(`
      INSERT INTO device_sessions (device_id, profile_id, last_active_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(device_id) DO UPDATE SET
        profile_id = excluded.profile_id,
        last_active_at = CURRENT_TIMESTAMP
    `).run(deviceId, profileId);
  }

  /**
   * Assigns a device as the primary/default device for a specific profile (e.g. Nora's bedroom Echo)
   */
  static setDefaultDevice(profileId: string, deviceId: string | null): void {
    const db = getDatabase();
    db.transaction(() => {
      if (deviceId) {
        // Clear this deviceId if it was assigned to another profile
        db.prepare('UPDATE profiles SET default_device_id = NULL WHERE default_device_id = ?').run(deviceId);
      }
      db.prepare(`
        UPDATE profiles 
        SET default_device_id = ? 
        WHERE id = ?
      `).run(deviceId, profileId);
    })();
  }

  static getProfileById(profileId: string): Profile | null {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM profiles WHERE id = ?').get(profileId) as Profile | undefined;
    return row || null;
  }

  static getAllProfiles(): Profile[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM profiles ORDER BY name ASC').all() as Profile[];
  }
}
