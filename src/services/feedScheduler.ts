import { config } from '../config.js';
import { PodcastService } from './podcastService.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('FeedScheduler');

let syncIntervalTimer: NodeJS.Timeout | null = null;
let initialStartupTimer: NodeJS.Timeout | null = null;
let isSyncInProgress = false;

async function runScheduledSync(): Promise<void> {
  if (isSyncInProgress) {
    log.debug('Sync already in progress, skipping this cycle.');
    return;
  }

  isSyncInProgress = true;
  log.info('Starting scheduled feed synchronization...');

  try {
    const summary = await PodcastService.syncAllActivePodcasts();
    log.info(
      `Sync finished: ${summary.syncedPodcasts}/${summary.totalPodcasts} shows synced, ` +
      `${summary.totalEpisodes} total episodes indexed.`
    );

    if (summary.errors.length > 0) {
      log.warn(`Encountered ${summary.errors.length} error(s) during sync`, { errors: summary.errors });
    }
  } catch (err: any) {
    log.error('Unexpected error during sync job', { message: err?.message, stack: err?.stack });
  } finally {
    isSyncInProgress = false;
  }
}

export function startFeedSyncScheduler(): void {
  const intervalHours = config.feedSyncIntervalHours;
  const intervalMs = intervalHours * 60 * 60 * 1000;

  log.info(`Automatic feed synchronization enabled (Interval: every ${intervalHours} hour(s)).`);

  // Run initial sync shortly after startup (15 seconds delay to let server boot cleanly)
  initialStartupTimer = setTimeout(() => {
    runScheduledSync();
  }, 15000);

  // Set recurring interval
  syncIntervalTimer = setInterval(() => {
    runScheduledSync();
  }, intervalMs);
}

export function stopFeedSyncScheduler(): void {
  if (initialStartupTimer) {
    clearTimeout(initialStartupTimer);
    initialStartupTimer = null;
  }
  if (syncIntervalTimer) {
    clearInterval(syncIntervalTimer);
    syncIntervalTimer = null;
  }
  log.info('Automatic feed synchronization stopped.');
}
