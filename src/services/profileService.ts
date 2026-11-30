import { getDatabase } from '../db/index.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ProfileService');

export interface Profile {
  id: string;
  name: string;
  default_device_id?: string | null;
  created_at?: string;
}

export interface KnownDevice {
  device_id: string;
  label: string | null;
  last_seen_at: string | null;
  default_profile_id: string | null;
  default_profile_name: string | null;
  session_profile_id: string | null;
  session_profile_name: string | null;
  session_last_active_at: string | null;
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

    if (deviceId && deviceId !== 'default-device') {
      this.touchKnownDevice(deviceId);
    }

    // 1. Explicit name provided in the utterance
    if (spokenName && spokenName.trim()) {
      const normalized = spokenName.trim().toLowerCase();
      const profile = db.prepare(`
        SELECT * FROM profiles 
        WHERE LOWER(id) = ? OR LOWER(name) = ?
      `).get(normalized, normalized) as Profile | undefined;

      if (profile) {
        log.debug('resolveProfile matched tier 1 (spokenName)', {
          deviceId,
          spokenName,
          profileId: profile.id,
          defaultDeviceId: profile.default_device_id ?? null,
        });
        // Remember that this profile is now active on this device
        this.setActiveDeviceSession(deviceId, profile.id);
        return profile;
      }
      log.debug('resolveProfile tier 1 (spokenName) had no match', { deviceId, spokenName });
    }

    // 2. Active session profile (e.g. kid identified themselves earlier in this conversation)
    if (sessionProfileId) {
      const profile = this.getProfileById(sessionProfileId);
      if (profile) {
        log.debug('resolveProfile matched tier 2 (sessionProfileId)', {
          deviceId,
          sessionProfileId,
          profileId: profile.id,
          defaultDeviceId: profile.default_device_id ?? null,
        });
        return profile;
      }
      log.warn('resolveProfile tier 2 (sessionProfileId) not found in DB', { deviceId, sessionProfileId });
    }

    // 3. Check if this device is assigned as a default primary device
    const primaryProfile = db.prepare(`
      SELECT * FROM profiles 
      WHERE default_device_id = ?
    `).get(deviceId) as Profile | undefined;

    if (primaryProfile) {
      log.debug('resolveProfile matched tier 3 (default_device_id)', {
        deviceId,
        profileId: primaryProfile.id,
        profileName: primaryProfile.name,
      });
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
      log.debug('resolveProfile matched tier 4 (device_sessions <=30m)', {
        deviceId,
        profileId: session.id,
        profileName: session.name,
      });
      return session;
    }

    const allBindings = db.prepare('SELECT id, name, default_device_id FROM profiles').all();
    const recentSession = db.prepare('SELECT device_id, profile_id, last_active_at FROM device_sessions WHERE device_id = ?').get(deviceId);
    log.info('resolveProfile returned null (no tier matched)', {
      deviceId,
      spokenName: spokenName ?? null,
      sessionProfileId: sessionProfileId ?? null,
      profileBindings: allBindings,
      existingDeviceSession: recentSession ?? null,
    });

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
    log.debug('Updated device_sessions', { deviceId, profileId });
  }

  /**
   * Assigns a device as the primary/default device for a specific profile (e.g. Nora's bedroom Echo)
   */
  static setDefaultDevice(profileId: string, deviceId: string | null): void {
    const db = getDatabase();
    let clearedProfiles: Array<{ id: string; name: string }> = [];
    db.transaction(() => {
      if (deviceId) {
        clearedProfiles = db.prepare('SELECT id, name FROM profiles WHERE default_device_id = ? AND id != ?').all(deviceId, profileId) as Array<{ id: string; name: string }>;
        // Clear this deviceId if it was assigned to another profile
        db.prepare('UPDATE profiles SET default_device_id = NULL WHERE default_device_id = ?').run(deviceId);
      }
      db.prepare(`
        UPDATE profiles 
        SET default_device_id = ? 
        WHERE id = ?
      `).run(deviceId, profileId);
    })();
    log.info('Updated profile default_device_id', {
      profileId,
      deviceId,
      clearedFromProfiles: clearedProfiles.length ? clearedProfiles : undefined,
    });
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

  static touchKnownDevice(deviceId: string): void {
    const db = getDatabase();
    db.prepare(`
      INSERT INTO known_devices (device_id, last_seen_at)
      VALUES (?, CURRENT_TIMESTAMP)
      ON CONFLICT(device_id) DO UPDATE SET
        last_seen_at = CURRENT_TIMESTAMP
    `).run(deviceId);
  }

  static setDeviceLabel(deviceId: string, label: string | null): void {
    const db = getDatabase();
    const cleanLabel = label && label.trim() ? label.trim() : null;
    db.prepare(`
      INSERT INTO known_devices (device_id, label, last_seen_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(device_id) DO UPDATE SET
        label = excluded.label
    `).run(deviceId, cleanLabel);
    log.info('Updated device label', { deviceId, label: cleanLabel });
  }

  static clearDeviceSession(deviceId: string): void {
    const db = getDatabase();
    db.prepare('DELETE FROM device_sessions WHERE device_id = ?').run(deviceId);
    log.info('Cleared active device session', { deviceId });
  }

  static listKnownDevices(): KnownDevice[] {
    const db = getDatabase();
    return db.prepare(`
      WITH all_ids AS (
        SELECT device_id FROM known_devices
        UNION
        SELECT default_device_id AS device_id FROM profiles WHERE default_device_id IS NOT NULL AND default_device_id != ''
        UNION
        SELECT device_id FROM device_sessions
      )
      SELECT
        a.device_id,
        kd.label,
        kd.last_seen_at,
        p_def.id AS default_profile_id,
        p_def.name AS default_profile_name,
        ds.profile_id AS session_profile_id,
        p_sess.name AS session_profile_name,
        ds.last_active_at AS session_last_active_at
      FROM all_ids a
      LEFT JOIN known_devices kd ON kd.device_id = a.device_id
      LEFT JOIN profiles p_def ON p_def.default_device_id = a.device_id
      LEFT JOIN device_sessions ds ON ds.device_id = a.device_id
      LEFT JOIN profiles p_sess ON p_sess.id = ds.profile_id
      ORDER BY COALESCE(kd.last_seen_at, ds.last_active_at, '1970-01-01') DESC, a.device_id ASC
    `).all() as KnownDevice[];
  }
}
