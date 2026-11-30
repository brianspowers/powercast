import { getDatabase } from '../db/index.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('PlayerService');

export interface Episode {
  id: string;
  podcast_id: string;
  guid: string;
  title: string;
  audio_url: string;
  pub_date?: string;
  duration_seconds?: number;
  episode_number?: number;
  season_number?: number;
  description?: string;
}

export interface PlaybackState {
  profile_id: string;
  current_episode_id: string | null;
  current_device_id: string | null;
  offset_ms: number;
  status: 'playing' | 'paused' | 'stopped';
  play_mode: 'normal' | 'random' | 'queue';
  active_podcast_id: string | null;
  updated_at: string;
  episode_title?: string;
  audio_url?: string;
  duration_seconds?: number | null;
  podcast_title?: string;
}

export class PlayerService {
  /**
   * Selects a random unplayed episode for this profile from the given podcast.
   * If all episodes have been completed, it restarts the cycle and selects from the least-recently played.
   */
  static selectNextRandomEpisode(profileId: string, podcastId: string): Episode | null {
    const db = getDatabase();

    // 1. Try to find an episode that has never been completed by this profile
    const unplayedEpisode = db.prepare(`
      SELECT e.*
      FROM episodes e
      WHERE e.podcast_id = ?
        AND e.id NOT IN (
          SELECT h.episode_id 
          FROM history h 
          WHERE h.profile_id = ? AND h.completed = 1
        )
      ORDER BY RANDOM()
      LIMIT 1
    `).get(podcastId, profileId) as Episode | undefined;

    if (unplayedEpisode) {
      return unplayedEpisode;
    }

    // 2. If all episodes have been completed, reset the cycle and pick pure random
    log.info('All episodes completed; resetting random cycle', { profileId, podcastId });
    
    // Clear the completed flags for this profile & podcast to start a fresh random cycle
    db.prepare(`
      UPDATE history 
      SET completed = 0 
      WHERE profile_id = ? 
        AND episode_id IN (SELECT id FROM episodes WHERE podcast_id = ?)
    `).run(profileId, podcastId);

    // Pick any random episode from the podcast
    const nextRandom = db.prepare(`
      SELECT * FROM episodes 
      WHERE podcast_id = ? 
      ORDER BY RANDOM() 
      LIMIT 1
    `).get(podcastId) as Episode | undefined;

    return nextRandom || null;
  }

  /**
   * Sets the active podcast for a profile (e.g. when user says "Switch to Snoop and Sniffy").
   * Synchronizes current_episode_id to point to an in-progress episode of this show if one exists,
   * or clears it so stale episodes from other shows are never accidentally resumed.
   */
  static setActivePodcast(profileId: string, podcastId: string): void {
    const db = getDatabase();

    // Check if there is an in-progress uncompleted episode for this show in history
    const inProgress = db.prepare(`
      SELECT e.id, h.last_offset_ms
      FROM history h
      JOIN episodes e ON h.episode_id = e.id
      WHERE h.profile_id = ? AND e.podcast_id = ? AND h.completed = 0 AND h.last_offset_ms > 0
      ORDER BY h.played_at DESC
      LIMIT 1
    `).get(profileId, podcastId) as { id: string; last_offset_ms: number } | undefined;

    if (inProgress) {
      db.prepare(`
        UPDATE playback_state
        SET active_podcast_id = ?,
            current_episode_id = ?,
            offset_ms = ?,
            status = 'paused',
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(podcastId, inProgress.id, inProgress.last_offset_ms, profileId);
      log.debug('setActivePodcast restored in-progress episode', {
        profileId,
        podcastId,
        episodeId: inProgress.id,
        offsetMs: inProgress.last_offset_ms,
      });
    } else {
      db.prepare(`
        UPDATE playback_state
        SET active_podcast_id = ?,
            current_episode_id = NULL,
            offset_ms = 0,
            status = 'stopped',
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(podcastId, profileId);
      log.debug('setActivePodcast cleared current episode', { profileId, podcastId });
    }
  }

  /**
   * Retrieves the most recent / newest episode of a podcast
   */
  static getLatestEpisode(podcastId: string): Episode | null {
    const db = getDatabase();
    const row = db.prepare(`
      SELECT * FROM episodes
      WHERE podcast_id = ?
      ORDER BY pub_date DESC, episode_number DESC
      LIMIT 1
    `).get(podcastId) as Episode | undefined;
    return row || null;
  }

  /**
   * Retrieves an episode by number (e.g. episode 42)
   */
  static getEpisodeByNumber(podcastId: string, episodeNumber: number): Episode | null {
    const db = getDatabase();
    let row = db.prepare(`
      SELECT * FROM episodes
      WHERE podcast_id = ? AND episode_number = ?
      LIMIT 1
    `).get(podcastId, episodeNumber) as Episode | undefined;

    if (!row) {
      row = db.prepare(`
        SELECT * FROM episodes
        WHERE podcast_id = ? AND (
          title LIKE ? OR title LIKE ?
        )
        ORDER BY pub_date DESC
        LIMIT 1
      `).get(podcastId, `%#${episodeNumber}%`, `%Episode ${episodeNumber}%`) as Episode | undefined;
    }

    return row || null;
  }

  /**
   * Searches for an episode by title or topic keyword
   */
  static searchEpisode(podcastId: string, query: string): Episode | null {
    const db = getDatabase();
    const normalized = query.trim().toLowerCase();
    const row = db.prepare(`
      SELECT * FROM episodes
      WHERE podcast_id = ? AND (
        LOWER(title) LIKE ? OR LOWER(description) LIKE ?
      )
      ORDER BY pub_date DESC
      LIMIT 1
    `).get(podcastId, `%${normalized}%`, `%${normalized}%`) as Episode | undefined;
    return row || null;
  }

  /**
   * Starts playback of a specific episode
   */
  static startEpisodePlay(
    profileId: string,
    episode: Episode,
    podcastId: string,
    deviceId?: string,
    playMode: 'normal' | 'random' | 'queue' = 'normal'
  ): { episode: Episode; state: PlaybackState } {
    const db = getDatabase();
    db.transaction(() => {
      db.prepare(`
        UPDATE playback_state
        SET current_episode_id = ?,
            current_device_id = ?,
            offset_ms = 0,
            status = 'playing',
            play_mode = ?,
            active_podcast_id = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(episode.id, deviceId || null, playMode, podcastId, profileId);

      db.prepare(`
        INSERT INTO history (profile_id, episode_id, last_offset_ms, completed, played_at)
        VALUES (?, ?, 0, 0, CURRENT_TIMESTAMP)
      `).run(profileId, episode.id);
    })();

    const state = this.getPlaybackState(profileId)!;
    log.info('Started episode play', {
      profileId,
      podcastId,
      episodeId: episode.id,
      episodeTitle: episode.title,
      deviceId: deviceId || null,
      playMode,
    });
    return { episode, state };
  }

  /**
   * Restarts the current episode from 0:00
   */
  static restartCurrentEpisode(profileId: string): PlaybackState | null {
    const db = getDatabase();
    db.prepare(`
      UPDATE playback_state
      SET offset_ms = 0, status = 'playing', updated_at = CURRENT_TIMESTAMP
      WHERE profile_id = ?
    `).run(profileId);
    return this.getPlaybackState(profileId);
  }

  /**
   * Initiates a random play session for a profile on a podcast
   */
  static startRandomPlay(
    profileId: string,
    podcastId: string,
    deviceId?: string
  ): { episode: Episode; state: PlaybackState } | null {
    const db = getDatabase();
    const episode = this.selectNextRandomEpisode(profileId, podcastId);

    if (!episode) {
      return null;
    }

    const startTx = db.transaction(() => {
      // Update playback state
      db.prepare(`
        UPDATE playback_state
        SET current_episode_id = ?,
            current_device_id = ?,
            offset_ms = 0,
            status = 'playing',
            play_mode = 'random',
            active_podcast_id = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(episode.id, deviceId || null, podcastId, profileId);

      // Record in history as started
      db.prepare(`
        INSERT INTO history (profile_id, episode_id, last_offset_ms, completed, played_at)
        VALUES (?, ?, 0, 0, CURRENT_TIMESTAMP)
      `).run(profileId, episode.id);
    });

    startTx();

    const state = this.getPlaybackState(profileId)!;
    log.info('Started random play', {
      profileId,
      podcastId,
      episodeId: episode.id,
      episodeTitle: episode.title,
      deviceId: deviceId || null,
    });
    return { episode, state };
  }

  /**
   * Updates playback progress (e.g. from AudioPlayer.PlaybackStopped event)
   */
  static recordProgress(
    profileId: string,
    episodeId: string,
    offsetMs: number,
    completed: boolean = false
  ): void {
    const db = getDatabase();

    db.transaction(() => {
      // Update playback state
      db.prepare(`
        UPDATE playback_state
        SET offset_ms = ?,
            status = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ? AND current_episode_id = ?
      `).run(offsetMs, completed ? 'stopped' : 'paused', profileId, episodeId);

      // Update history entry
      db.prepare(`
        UPDATE history
        SET last_offset_ms = ?,
            completed = CASE WHEN ? = 1 THEN 1 ELSE completed END,
            played_at = CURRENT_TIMESTAMP
        WHERE id = (
          SELECT id FROM history 
          WHERE profile_id = ? AND episode_id = ?
          ORDER BY played_at DESC LIMIT 1
        )
      `).run(offsetMs, completed ? 1 : 0, profileId, episodeId);
    })();
    log.debug('Recorded playback progress', { profileId, episodeId, offsetMs, completed });
  }

  /**
   * Mark an episode as completed (e.g. from AudioPlayer.PlaybackFinished)
   */
  static markCompleted(profileId: string, episodeId: string): void {
    const db = getDatabase();
    db.prepare(`
      UPDATE history
      SET completed = 1,
          played_at = CURRENT_TIMESTAMP
      WHERE profile_id = ? AND episode_id = ?
    `).run(profileId, episodeId);
    log.debug('Marked episode completed', { profileId, episodeId });
  }

  /**
   * Updates playback state when playback starts or resumes
   */
  static updateCurrentEpisode(profileId: string, episodeId: string, offsetMs: number = 0): void {
    const db = getDatabase();
    db.transaction(() => {
      const current = db.prepare('SELECT current_episode_id, offset_ms FROM playback_state WHERE profile_id = ?').get(profileId) as { current_episode_id: string; offset_ms: number } | undefined;

      // If it's the same episode (e.g. resumed), update status and preserve/update offset without duplicate history
      if (current && current.current_episode_id === episodeId) {
        const finalOffset = offsetMs > 0 ? offsetMs : current.offset_ms;
        db.prepare(`
          UPDATE playback_state
          SET status = 'playing',
              offset_ms = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE profile_id = ?
        `).run(finalOffset, profileId);
        return;
      }

      // Truly new episode began streaming
      db.prepare(`
        UPDATE playback_state
        SET current_episode_id = ?,
            offset_ms = ?,
            status = 'playing',
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(episodeId, offsetMs, profileId);

      db.prepare(`
        INSERT INTO history (profile_id, episode_id, last_offset_ms, completed, played_at)
        VALUES (?, ?, ?, 0, CURRENT_TIMESTAMP)
      `).run(profileId, episodeId, offsetMs);
    })();
  }

  /**
   * Retrieves playback state with hydrated episode & podcast titles
   */
  static getPlaybackState(profileId: string): PlaybackState | null {
    const db = getDatabase();
    const row = db.prepare(`
      SELECT p.*, e.title as episode_title, e.audio_url, e.duration_seconds, pod.title as podcast_title
      FROM playback_state p
      LEFT JOIN episodes e ON p.current_episode_id = e.id
      LEFT JOIN podcasts pod ON p.active_podcast_id = pod.id
      WHERE p.profile_id = ?
    `).get(profileId) as PlaybackState | undefined;

    return row || null;
  }
}
