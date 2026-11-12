import { config } from '../config.js';
import { PodcastService } from './podcastService.js';

let syncIntervalTimer: NodeJS.Timeout | null = null;
let initialStartupTimer: NodeJS.Timeout | null = null;
let isSyncInProgress = false;

async function runScheduledSync(): Promise<void> {
  if (isSyncInProgress) {
    console.log('[FeedScheduler] Sync already in progress, skipping this cycle.');
    return;
  }

  isSyncInProgress = true;
  console.log('[FeedScheduler] Starting scheduled feed synchronization...');

  try {
    const summary = await PodcastService.syncAllActivePodcasts();
    console.log(
      `[FeedScheduler] Sync finished: ${summary.syncedPodcasts}/${summary.totalPodcasts} shows synced, ` +
      `${summary.totalEpisodes} total episodes indexed.`
    );

    if (summary.errors.length > 0) {
      console.warn(`[FeedScheduler] Encountered ${summary.errors.length} error(s) during sync:`, summary.errors);
    }
  } catch (err: any) {
    console.error('[FeedScheduler] Unexpected error during sync job:', err);
  } finally {
    isSyncInProgress = false;
  }
}

export function startFeedSyncScheduler(): void {
  const intervalHours = config.feedSyncIntervalHours;
  const intervalMs = intervalHours * 60 * 60 * 1000;

  console.log(`[FeedScheduler] Automatic feed synchronization enabled (Interval: every ${intervalHours} hour(s)).`);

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
  console.log('[FeedScheduler] Automatic feed synchronization stopped.');
}
