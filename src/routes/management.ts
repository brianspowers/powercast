import { Router, type Request, type Response } from 'express';
import { requireAdminAuth } from '../middleware/auth.js';
import { getDatabase } from '../db/index.js';
import { ProfileService } from '../services/profileService.js';
import { PodcastService } from '../services/podcastService.js';
import { PlayerService } from '../services/playerService.js';
import { InteractionModelService } from '../services/interactionModelService.js';
import { createLogger, readRecentLogs } from '../utils/logger.js';

const log = createLogger('Management');

function getParam(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0];
  return param || '';
}

export function createManagementRouter(): Router {
  const router = Router();

  // All routes in this router require authentication
  router.use(requireAdminAuth);

  const db = getDatabase();

  /**
   * GET /api/manage/status
   * High level overview for companion dashboard
   */
  router.get('/status', (_req: Request, res: Response) => {
    const podcastCount = db.prepare('SELECT COUNT(*) as count FROM podcasts').get() as { count: number };
    const episodeCount = db.prepare('SELECT COUNT(*) as count FROM episodes').get() as { count: number };
    const profiles = ProfileService.getAllProfiles().map(p => ({
      ...p,
      playback: PlayerService.getPlaybackState(p.id),
    }));

    res.json({
      status: 'ok',
      counts: {
        podcasts: podcastCount.count,
        episodes: episodeCount.count,
      },
      profiles,
    });
  });

  /**
   * GET /api/manage/profiles
   * List all user profiles
   */
  router.get('/profiles', (_req: Request, res: Response) => {
    const profiles = ProfileService.getAllProfiles().map(p => ({
      ...p,
      playback: PlayerService.getPlaybackState(p.id),
    }));
    res.json({ profiles });
  });

  /**
   * POST /api/manage/profiles/:id/device
   * Bind an Echo deviceId as default primary device for a profile
   */
  router.post('/profiles/:id/device', (req: Request, res: Response) => {
    const profileId = getParam(req.params.id);
    const { device_id } = req.body;

    const profile = ProfileService.getProfileById(profileId);
    if (!profile) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }

    log.info(`Management API: assigning device to profile`, {
      profileId,
      profileName: profile.name,
      previousDefaultDeviceId: profile.default_device_id ?? null,
      newDeviceId: device_id || null,
    });
    ProfileService.setDefaultDevice(profileId, device_id || null);
    res.json({ message: `Assigned device '${device_id}' to profile '${profile.name}'` });
  });

  /**
   * GET /api/manage/devices
   * List all known Echo devices, their labels, home owners, and active sessions
   */
  router.get('/devices', (_req: Request, res: Response) => {
    const devices = ProfileService.listKnownDevices();
    res.json({ devices });
  });

  /**
   * PUT /api/manage/devices/:deviceId/label
   * Set or clear a friendly nickname for an Echo device
   */
  router.put('/devices/:deviceId/label', (req: Request, res: Response) => {
    const deviceId = decodeURIComponent(getParam(req.params.deviceId));
    const label = typeof req.body?.label === 'string' ? req.body.label : null;
    ProfileService.setDeviceLabel(deviceId, label);
    res.json({ message: 'Device label updated', device_id: deviceId, label: label?.trim() || null });
  });

  /**
   * PUT /api/manage/devices/:deviceId/owner
   * Assign an Echo device as a profile's home/default Echo, or unassign (profile_id: null)
   */
  router.put('/devices/:deviceId/owner', (req: Request, res: Response) => {
    const deviceId = decodeURIComponent(getParam(req.params.deviceId));
    const profileId = typeof req.body?.profile_id === 'string' && req.body.profile_id.trim()
      ? req.body.profile_id.trim()
      : null;

    if (profileId) {
      const profile = ProfileService.getProfileById(profileId);
      if (!profile) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      log.info('Management API: set home Echo owner', { deviceId, profileId });
      ProfileService.setDefaultDevice(profileId, deviceId);
      res.json({ message: `Set as ${profile.name}'s home Echo`, device_id: deviceId, profile_id: profileId });
      return;
    }

    // Unassign from any profile that currently owns this device
    log.info('Management API: unassigned home Echo owner', { deviceId });
    db.prepare('UPDATE profiles SET default_device_id = NULL WHERE default_device_id = ?').run(deviceId);
    res.json({ message: 'Device unassigned (shared Echo)', device_id: deviceId, profile_id: null });
  });

  /**
   * DELETE /api/manage/devices/:deviceId/session
   * Clear the active temporary session on an Echo device
   */
  router.delete('/devices/:deviceId/session', (req: Request, res: Response) => {
    const deviceId = decodeURIComponent(getParam(req.params.deviceId));
    ProfileService.clearDeviceSession(deviceId);
    res.json({ message: 'Device session cleared', device_id: deviceId });
  });

  /**
   * GET /api/manage/profiles/:id/playback
   */
  router.get('/profiles/:id/playback', (req: Request, res: Response) => {
    const profileId = getParam(req.params.id);
    const playback = PlayerService.getPlaybackState(profileId);
    if (!playback) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }
    res.json({ playback });
  });

  /**
   * POST /api/manage/profiles/:id/playback/reset
   */
  router.post('/profiles/:id/playback/reset', (req: Request, res: Response) => {
    const profileId = getParam(req.params.id);
    const offsetMs = typeof req.body?.offset_ms === 'number' ? req.body.offset_ms : 0;
    
    db.prepare(`
      UPDATE playback_state 
      SET offset_ms = ?, updated_at = CURRENT_TIMESTAMP 
      WHERE profile_id = ?
    `).run(offsetMs, profileId);

    res.json({ message: 'Playback offset reset', profile_id: profileId, offset_ms: offsetMs });
  });

  /**
   * POST /api/manage/profiles/:id/playback/clear
   * Clears the current active episode and resets status to stopped
   */
  router.post('/profiles/:id/playback/clear', (req: Request, res: Response) => {
    const profileId = getParam(req.params.id);
    const clearShow = Boolean(req.body?.clear_show);

    const profile = ProfileService.getProfileById(profileId);
    if (!profile) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }

    if (clearShow) {
      db.prepare(`
        UPDATE playback_state
        SET current_episode_id = NULL,
            active_podcast_id = NULL,
            offset_ms = 0,
            status = 'stopped',
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(profileId);
    } else {
      db.prepare(`
        UPDATE playback_state
        SET current_episode_id = NULL,
            offset_ms = 0,
            status = 'stopped',
            updated_at = CURRENT_TIMESTAMP
        WHERE profile_id = ?
      `).run(profileId);
    }

    log.info('Management API: cleared playback state', { profileId, clearShow });
    res.json({ message: 'Playback state cleared', profile_id: profileId });
  });

  /**
   * GET /api/manage/profiles/:id/history
   * Recent listening history for a profile
   */
  router.get('/profiles/:id/history', (req: Request, res: Response) => {
    const profileId = getParam(req.params.id);
    const limitParam = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 10;
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 50) : 10;

    const history = db.prepare(`
      SELECT
        h.id,
        h.episode_id,
        h.last_offset_ms,
        h.completed,
        h.played_at,
        e.title as episode_title,
        e.duration_seconds,
        e.podcast_id,
        p.title as podcast_title,
        p.image_url as podcast_image_url
      FROM history h
      JOIN episodes e ON h.episode_id = e.id
      JOIN podcasts p ON e.podcast_id = p.id
      WHERE h.profile_id = ?
      ORDER BY h.played_at DESC, h.id DESC
      LIMIT ?
    `).all(profileId, limit);

    res.json({ history });
  });

  /**
   * POST /api/manage/profiles/:id/random-play
   * Start a random play session on a specific podcast for a profile
   */
  router.post('/profiles/:id/random-play', (req: Request, res: Response) => {
    const profileId = getParam(req.params.id);
    const { podcast_id } = req.body;

    if (!podcast_id) {
      res.status(400).json({ error: 'Missing podcast_id' });
      return;
    }

    const result = PlayerService.startRandomPlay(profileId, podcast_id);
    if (!result) {
      res.status(404).json({ error: 'No episodes found for this podcast' });
      return;
    }

    res.json(result);
  });

  /**
   * GET /api/manage/podcasts
   */
  router.get('/podcasts', (_req: Request, res: Response) => {
    const podcasts = db.prepare(`
      SELECT p.*, COUNT(e.id) as episode_count
      FROM podcasts p
      LEFT JOIN episodes e ON e.podcast_id = p.id
      WHERE p.is_active = 1
      GROUP BY p.id
      ORDER BY p.title ASC
    `).all();
    res.json({ podcasts });
  });

  /**
   * POST /api/manage/podcasts
   * Add a new podcast by feed URL
   */
  router.post('/podcasts', (req: Request, res: Response) => {
    const { id, title, feed_url, image_url, description } = req.body;
    if (!id || !title || !feed_url) {
      res.status(400).json({ error: 'id, title, and feed_url are required' });
      return;
    }

    const saved = PodcastService.addPodcast({ id, title, feed_url, image_url, description });
    try {
      InteractionModelService.saveInteractionModelFile();
    } catch (modelErr) {
      log.warn('Failed to update interaction model file on disk', { error: String(modelErr) });
    }
    res.status(201).json({ message: 'Podcast added', id: saved.id });
  });

  /**
   * DELETE /api/manage/podcasts/:id
   * Removes a podcast and its episodes from the catalog
   */
  router.delete('/podcasts/:id', (req: Request, res: Response) => {
    const podcastId = getParam(req.params.id);
    db.prepare('DELETE FROM episodes WHERE podcast_id = ?').run(podcastId);
    db.prepare('DELETE FROM podcasts WHERE id = ?').run(podcastId);

    try {
      InteractionModelService.saveInteractionModelFile();
    } catch (modelErr) {
      log.warn('Failed to update interaction model file on disk', { error: String(modelErr) });
    }

    res.json({ message: `Podcast '${podcastId}' deleted successfully` });
  });

  /**
   * POST /api/manage/podcasts/:id/sync
   * Fetch and ingest latest episodes from RSS feed
   */
  router.post('/podcasts/:id/sync', async (req: Request, res: Response) => {
    const podcastId = getParam(req.params.id);
    try {
      const result = await PodcastService.syncPodcastFeed(podcastId);
      res.json({ message: 'Sync complete', podcastId, ...result });
    } catch (err: any) {
      res.status(500).json({ error: 'SyncFailed', message: err.message });
    }
  });

  /**
   * POST /api/manage/podcasts/sync-all
   * Fetch and ingest latest episodes from all active podcast feeds
   */
  router.post('/podcasts/sync-all', async (_req: Request, res: Response) => {
    try {
      const summary = await PodcastService.syncAllActivePodcasts();
      res.json({ message: 'Bulk sync complete', ...summary });
    } catch (err: any) {
      log.error(`Bulk sync failed: ${err.message}`);
      res.status(500).json({ error: 'BulkSyncFailed', message: err.message });
    }
  });

  /**
   * GET /api/manage/logs
   * Retrieve recent server logs (query: ?lines=200&level=debug|info|warn|error)
   */
  router.get('/logs', (req: Request, res: Response) => {
    const linesParam = typeof req.query.lines === 'string' ? parseInt(req.query.lines, 10) : 200;
    const maxLines = Number.isFinite(linesParam) ? linesParam : 200;
    const levelFilter = typeof req.query.level === 'string' ? req.query.level : undefined;
    const result = readRecentLogs(maxLines, levelFilter);
    res.json(result);
  });

  return router;
}
