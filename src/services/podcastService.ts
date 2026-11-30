import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { getDatabase } from '../db/index.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('PodcastService');

export interface Podcast {
  id: string;
  title: string;
  feed_url: string;
  image_url?: string | null;
  description?: string | null;
  is_active?: boolean;
}

/**
 * Escapes characters that are forbidden in Amazon Alexa SSML strings (&, <, >, ", ')
 */
export function escapeSsml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Cleans up verbose RSS podcast titles so Alexa speaks them naturally to kids.
 * e.g. "Snoop and Sniffy: Dog Detective Stories for Kids" -> "Snoop and Sniffy"
 * e.g. "Greeking Out from National Geographic Kids" -> "Greeking Out"
 */
export function getCleanPodcastTitle(title: string): string {
  if (!title) return 'your show';
  let cleaned = title.trim();
  // Strip subtitles separated by colon
  if (cleaned.includes(':')) {
    const part = cleaned.split(':')[0].trim();
    if (part.length > 2) cleaned = part;
  }
  // Strip subtitles separated by dash
  if (cleaned.includes(' - ')) {
    const part = cleaned.split(' - ')[0].trim();
    if (part.length > 2) cleaned = part;
  }
  // Strip subtitles separated by pipe
  if (cleaned.includes('|')) {
    const part = cleaned.split('|')[0].trim();
    if (part.length > 2) cleaned = part;
  }
  // Strip "from <Publisher>" (e.g. "Greeking Out from National Geographic Kids" -> "Greeking Out")
  if (/\s+from\s+/i.test(cleaned)) {
    const part = cleaned.split(/\s+from\s+/i)[0].trim();
    if (part.length > 2) cleaned = part;
  }
  // Strip "by <Author>"
  if (/\s+by\s+/i.test(cleaned)) {
    const part = cleaned.split(/\s+by\s+/i)[0].trim();
    if (part.length > 2) cleaned = part;
  }
  return cleaned;
}

export class PodcastService {
  /**
   * Adds or updates a podcast in the catalog
   */
  static addPodcast(podcast: {
    id: string;
    title: string;
    feed_url: string;
    image_url?: string;
    description?: string;
  }): { id: string } {
    const db = getDatabase();
    
    // Check if podcast exists by ID or feed_url
    const existing = db.prepare('SELECT id FROM podcasts WHERE id = ? OR feed_url = ?').get(
      podcast.id,
      podcast.feed_url
    ) as { id: string } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE podcasts
        SET title = ?,
            feed_url = ?,
            image_url = COALESCE(?, image_url),
            description = COALESCE(?, description),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        podcast.title,
        podcast.feed_url,
        podcast.image_url || null,
        podcast.description || null,
        existing.id
      );
      return { id: existing.id };
    }

    db.prepare(`
      INSERT INTO podcasts (id, title, feed_url, image_url, description)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      podcast.id,
      podcast.title,
      podcast.feed_url,
      podcast.image_url || null,
      podcast.description || null
    );

    return { id: podcast.id };
  }

  /**
   * List all active podcasts
   */
  static listPodcasts(): Podcast[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM podcasts WHERE is_active = 1 ORDER BY title ASC').all() as Podcast[];
  }

  static getPodcastById(id: string): Podcast | null {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM podcasts WHERE id = ?').get(id) as Podcast | undefined;
    return row || null;
  }

  /**
   * Fuzzy matches a spoken name against subscribed podcasts (e.g., "Greeking Out", "Smash Boom Best", "Snoop and Sniffy")
   */
  static findPodcastByQuery(query: string): Podcast | null {
    const db = getDatabase();
    const normalized = query.trim().toLowerCase();

    // 1. Direct ID match
    const byId = this.getPodcastById(normalized);
    if (byId) return byId;

    const all = this.listPodcasts();
    if (all.length === 0) return null;

    // 2. Exact match against full title, clean title, or ID
    for (const p of all) {
      if (p.id.toLowerCase() === normalized || p.title.toLowerCase() === normalized) {
        return p;
      }
      if (getCleanPodcastTitle(p.title).toLowerCase() === normalized) {
        return p;
      }
    }

    // 3. Substring match
    for (const p of all) {
      const clean = getCleanPodcastTitle(p.title).toLowerCase();
      const full = p.title.toLowerCase();
      const id = p.id.toLowerCase();
      if (clean.includes(normalized) || normalized.includes(clean) || full.includes(normalized) || normalized.includes(id)) {
        return p;
      }
    }

    // 4. Token / Word overlap (e.g. kid says "dog detective", matches "Snoop and Sniffy: Dog Detective Stories")
    const words = normalized.split(/\s+/).filter(w => w.length > 2);
    if (words.length > 0) {
      for (const p of all) {
        const full = p.title.toLowerCase();
        const matchCount = words.filter(w => full.includes(w)).length;
        if (matchCount > 0 && matchCount >= Math.ceil(words.length / 2)) {
          return p;
        }
      }
    }

    return null;
  }

  /**
   * Fetches the RSS feed for a podcast and ingests all episodes into SQLite
   */
  static async syncPodcastFeed(podcastId: string): Promise<{ addedOrUpdated: number }> {
    const podcast = this.getPodcastById(podcastId);
    if (!podcast) {
      throw new Error(`Podcast with id '${podcastId}' not found.`);
    }

    const response = await fetch(podcast.feed_url, {
      headers: {
        'User-Agent': 'Powercast/1.0 (+https://github.com/powercast)',
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch feed at ${podcast.feed_url}: HTTP ${response.status}`);
    }

    const xmlText = await response.text();
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
    });

    const parsed = parser.parse(xmlText);
    const channel = parsed.rss?.channel;
    if (!channel) {
      throw new Error('Invalid RSS structure: missing <channel>');
    }

    // Extract channel-level metadata if missing
    const feedTitle = channel.title || podcast.title;
    const feedImage = channel.image?.url || channel['itunes:image']?.['@_href'] || podcast.image_url;
    const feedDesc = channel.description || podcast.description;

    const db = getDatabase();
    db.prepare(`
      UPDATE podcasts 
      SET title = ?, image_url = ?, description = ?, last_synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(feedTitle, feedImage, feedDesc, podcastId);

    const rawItems = Array.isArray(channel.item) ? channel.item : channel.item ? [channel.item] : [];

    const insertEpisodeStmt = db.prepare(`
      INSERT INTO episodes (
        id, podcast_id, guid, title, audio_url, pub_date, 
        duration_seconds, episode_number, season_number, description
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(podcast_id, guid) DO UPDATE SET
        title = excluded.title,
        audio_url = excluded.audio_url,
        pub_date = excluded.pub_date,
        duration_seconds = excluded.duration_seconds,
        episode_number = excluded.episode_number,
        description = excluded.description
    `);

    let count = 0;
    const insertTx = db.transaction(() => {
      for (const item of rawItems) {
        const audioUrl = item.enclosure?.['@_url'];
        if (!audioUrl) continue; // Skip items without audio

        const rawGuid = typeof item.guid === 'object' ? item.guid?.['#text'] : item.guid;
        const guid = String(rawGuid || audioUrl);
        const title = String(item.title || 'Untitled Episode');
        const pubDate = item.pubDate ? new Date(item.pubDate).toISOString() : null;
        const episodeNumber = item['itunes:episode'] ? parseInt(item['itunes:episode'], 10) : null;
        const seasonNumber = item['itunes:season'] ? parseInt(item['itunes:season'], 10) : null;
        const description = typeof item.description === 'string' ? item.description.slice(0, 1000) : null;

        // Parse duration (can be "HH:MM:SS" or raw seconds)
        let durationSeconds: number | null = null;
        const rawDuration = item['itunes:duration'];
        if (typeof rawDuration === 'number') {
          durationSeconds = Math.floor(rawDuration);
        } else if (typeof rawDuration === 'string') {
          if (rawDuration.includes(':')) {
            const parts = rawDuration.split(':').map(Number);
            if (parts.length === 3) durationSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
            else if (parts.length === 2) durationSeconds = parts[0] * 60 + parts[1];
          } else {
            durationSeconds = parseInt(rawDuration, 10) || null;
          }
        }

        // Generate consistent episode ID
        const episodeId = crypto.createHash('md5').update(`${podcastId}:${guid}`).digest('hex');

        insertEpisodeStmt.run(
          episodeId,
          podcastId,
          guid,
          title,
          audioUrl,
          pubDate,
          durationSeconds,
          episodeNumber,
          seasonNumber,
          description
        );
        count++;
      }
    });

    insertTx();
    return { addedOrUpdated: count };
  }

  /**
   * Syncs all active podcasts in sequence, returning summary stats and any errors
   */
  static async syncAllActivePodcasts(): Promise<{
    totalPodcasts: number;
    syncedPodcasts: number;
    totalEpisodes: number;
    errors: Array<{ podcastId: string; title: string; error: string }>;
  }> {
    const podcasts = this.listPodcasts();
    let totalEpisodes = 0;
    let syncedPodcasts = 0;
    const errors: Array<{ podcastId: string; title: string; error: string }> = [];

    for (const podcast of podcasts) {
      try {
        const result = await this.syncPodcastFeed(podcast.id);
        totalEpisodes += result.addedOrUpdated;
        syncedPodcasts++;
      } catch (err: any) {
        log.error(`Failed to sync '${podcast.title}' (${podcast.id}): ${err.message}`);
        errors.push({
          podcastId: podcast.id,
          title: podcast.title,
          error: err.message,
        });
      }
    }

    return {
      totalPodcasts: podcasts.length,
      syncedPodcasts,
      totalEpisodes,
      errors,
    };
  }
}
