import fs from 'node:fs';
import path from 'node:path';
import { getDatabase } from '../db/index.js';
import { getCleanPodcastTitle } from './podcastService.js';
import { ProfileService } from './profileService.js';

export interface DynamicSlotValue {
  id: string;
  name: {
    value: string;
    synonyms: string[];
  };
}

/**
 * Dynamically extracts natural spoken synonyms for ANY podcast title.
 * Handles subtitles, prefixes ("The "), abbreviations ("&" vs "and"), and key nouns.
 */
export function generateDynamicSynonyms(title: string): string[] {
  const synonyms = new Set<string>();
  const clean = getCleanPodcastTitle(title).toLowerCase();
  synonyms.add(clean);

  // If title has "The ...", add version without "The "
  if (clean.startsWith('the ')) {
    synonyms.add(clean.replace(/^the\s+/, ''));
  } else {
    synonyms.add(`the ${clean}`);
  }

  // Handle "and" vs "&"
  if (clean.includes(' and ')) {
    synonyms.add(clean.replace(/\s+and\s+/g, ' & '));
  } else if (clean.includes(' & ')) {
    synonyms.add(clean.replace(/\s+&\s+/g, ' and '));
  }

  // Subtitle handling (e.g. "Snoop and Sniffy: Dog Detective Stories for Kids")
  if (title.includes(':')) {
    const subtitle = title.split(':')[1]?.trim().toLowerCase();
    if (subtitle && subtitle.length > 2) {
      synonyms.add(subtitle);
      const strippedSub = subtitle.replace(/\s+(stories|for kids|stories for kids|podcast)$/g, '').trim();
      if (strippedSub.length > 2) synonyms.add(strippedSub);
    }
  }

  // Multi-word titles: extract significant sub-keywords
  const words = clean.split(/\s+/).filter(w => !['and', '&', 'the', 'of', 'for', 'in', 'a', 'an'].includes(w));
  if (words.length > 1) {
    for (const w of words) {
      if (w.length > 3) synonyms.add(w);
    }
  }

  // Singular / Plural variation
  if (clean.endsWith('s') && clean.length > 3) {
    synonyms.add(clean.slice(0, -1));
  }

  return Array.from(synonyms).filter(s => s.length > 1);
}

export class InteractionModelService {
  /**
   * Generates dynamic slot values from all active podcasts in SQLite
   */
  static getDynamicPodcastSlotValues(): DynamicSlotValue[] {
    const db = getDatabase();
    const rows = db.prepare('SELECT id, title FROM podcasts WHERE is_active = 1').all() as { id: string; title: string }[];

    if (rows.length === 0) {
      // Fallback placeholder so slot type is always valid
      return [
        {
          id: 'placeholder-podcast',
          name: {
            value: 'podcast',
            synonyms: ['show', 'stories', 'episodes', 'my show'],
          },
        },
      ];
    }

    return rows.map(p => {
      const cleanTitle = getCleanPodcastTitle(p.title);
      const synonyms = generateDynamicSynonyms(p.title);
      return {
        id: p.id,
        name: {
          value: cleanTitle,
          synonyms: synonyms.filter(s => s.toLowerCase() !== cleanTitle.toLowerCase()),
        },
      };
    });
  }

  /**
   * Generates dynamic slot values for all configured profiles in SQLite
   */
  static getProfileSlotValues(): DynamicSlotValue[] {
    const profiles = ProfileService.getAllProfiles();
    if (profiles.length === 0) {
      return [
        {
          id: 'listener',
          name: {
            value: 'listener',
            synonyms: [],
          },
        },
      ];
    }

    return profiles.map(p => ({
      id: p.id,
      name: {
        value: p.name,
        synonyms: Array.from(new Set([p.id.toLowerCase(), p.name.toLowerCase()])),
      },
    }));
  }

  /**
   * Builds the runtime Dialog.UpdateDynamicEntities directive to inject into
   * active Alexa sessions so newly added podcasts work immediately.
   */
  static buildDynamicEntitiesDirective(): any | null {
    const podcastValues = this.getDynamicPodcastSlotValues();
    const profileValues = this.getProfileSlotValues();

    const types: any[] = [];
    if (podcastValues.length > 0 && podcastValues[0].id !== 'placeholder-podcast') {
      types.push({
        name: 'PODCAST_NAME_TYPE',
        values: podcastValues,
      });
    }
    if (profileValues.length > 0 && profileValues[0].id !== 'listener') {
      types.push({
        name: 'PROFILE_NAME_TYPE',
        values: profileValues,
      });
    }

    if (types.length === 0) return null;

    return {
      type: 'Dialog.UpdateDynamicEntities',
      updateBehavior: 'REPLACE',
      types,
    };
  }

  /**
   * Generates the complete interaction model dynamically with NO hardcoded podcast names.
   */
  static generateInteractionModel(): any {
    const podcastSlotValues = this.getDynamicPodcastSlotValues();
    const profileSlotValues = this.getProfileSlotValues();

    return {
      interactionModel: {
        languageModel: {
          invocationName: 'power cast',
          intents: [
            {
              name: 'AMAZON.CancelIntent',
              samples: [],
            },
            {
              name: 'AMAZON.HelpIntent',
              samples: [],
            },
            {
              name: 'AMAZON.StopIntent',
              samples: [],
            },
            {
              name: 'AMAZON.PauseIntent',
              samples: [],
            },
            {
              name: 'AMAZON.ResumeIntent',
              samples: [],
            },
            {
              name: 'AMAZON.NextIntent',
              samples: [],
            },
            {
              name: 'AMAZON.StartOverIntent',
              samples: [],
            },
            {
              name: 'AMAZON.YesIntent',
              samples: [],
            },
            {
              name: 'AMAZON.NoIntent',
              samples: [],
            },
            {
              name: 'AMAZON.FallbackIntent',
              samples: [],
            },
            {
              name: 'ListPodcastsIntent',
              slots: [],
              samples: [
                'different show',
                'a different show',
                'choose a different show',
                'pick a different show',
                'another show',
                'pick another show',
                'switch show',
                'change show',
                'change the show',
                'switch the show',
                'switch podcast',
                'change podcast',
                'something else',
                'other shows',
                'what podcasts do you have',
                'what shows do you have',
                'what shows do I have',
                'list podcasts',
                'list my podcasts',
                'list shows',
                'shows',
                'podcasts',
                'what can I listen to',
                'what podcasts are there',
                'what shows are there',
              ],
            },
            {
              name: 'SelectPodcastIntent',
              slots: [
                {
                  name: 'PodcastName',
                  type: 'PODCAST_NAME_TYPE',
                },
              ],
              samples: [
                '{PodcastName}',
                'play {PodcastName}',
                'switch to {PodcastName}',
                'listen to {PodcastName}',
                'choose {PodcastName}',
                'put on {PodcastName}',
                'I want {PodcastName}',
                'how about {PodcastName}',
                'let\'s hear {PodcastName}',
                'start {PodcastName}',
                'open {PodcastName}',
                'give me {PodcastName}',
                'can I hear {PodcastName}',
                'podcast {PodcastName}',
              ],
            },
            {
              name: 'PlayLatestIntent',
              slots: [
                {
                  name: 'PodcastName',
                  type: 'PODCAST_NAME_TYPE',
                },
              ],
              samples: [
                'latest',
                'the latest',
                'the latest one',
                'newest',
                'the newest',
                'the newest one',
                'play latest',
                'play the latest',
                'play the latest episode',
                'play newest',
                'play the newest one',
                'play newest episode',
                'new episode',
                'the new one',
                'play the latest episode of {PodcastName}',
                'play latest {PodcastName}',
                'play newest {PodcastName}',
                'latest {PodcastName}',
                'the latest {PodcastName}',
              ],
            },
            {
              name: 'PlayEpisodeIntent',
              slots: [
                {
                  name: 'EpisodeNumber',
                  type: 'AMAZON.NUMBER',
                },
                {
                  name: 'PodcastName',
                  type: 'PODCAST_NAME_TYPE',
                },
              ],
              samples: [
                'play episode {EpisodeNumber}',
                'play episode number {EpisodeNumber}',
                'episode {EpisodeNumber}',
                'episode number {EpisodeNumber}',
                'number {EpisodeNumber}',
                'play episode {EpisodeNumber} of {PodcastName}',
                'play episode number {EpisodeNumber} of {PodcastName}',
              ],
            },
            {
              name: 'SearchEpisodeIntent',
              slots: [
                {
                  name: 'SearchQuery',
                  type: 'AMAZON.SearchQuery',
                },
              ],
              samples: [
                'play the episode about {SearchQuery}',
                'play the one about {SearchQuery}',
                'search for {SearchQuery}',
                'find episode about {SearchQuery}',
              ],
            },
            {
              name: 'PlayRandomIntent',
              slots: [
                {
                  name: 'PodcastName',
                  type: 'PODCAST_NAME_TYPE',
                },
              ],
              samples: [
                'random',
                'a random one',
                'random episode',
                'play random',
                'play a random episode',
                'play something random',
                'shuffle',
                'shuffle episodes',
                'surprise me',
                'pick for me',
                'anything',
                'play random {PodcastName}',
                'random {PodcastName}',
                'shuffle {PodcastName}',
                'play a random episode of {PodcastName}',
              ],
            },
            {
              name: 'WhatIsPlayingIntent',
              slots: [],
              samples: [
                'what episode is this',
                'what is playing',
                'what show is this',
                'how much time is left',
                'what am I listening to',
                'what podcast is this',
              ],
            },
            {
              name: 'LinkDeviceIntent',
              slots: [
                {
                  name: 'ProfileName',
                  type: 'PROFILE_NAME_TYPE',
                },
              ],
              samples: [
                'link this echo to {ProfileName}',
                'link this device to {ProfileName}',
                'this echo is for {ProfileName}',
                'this speaker is for {ProfileName}',
                'this room is for {ProfileName}',
                'set this echo for {ProfileName}',
                'set this room for {ProfileName}',
                'this echo belongs to {ProfileName}',
                'this device belongs to {ProfileName}',
              ],
            },
            {
              name: 'IdentifyProfileIntent',
              slots: [
                {
                  name: 'ProfileName',
                  type: 'PROFILE_NAME_TYPE',
                },
              ],
              samples: [
                '{ProfileName}',
                '{ProfileName} is listening',
                'it is {ProfileName}',
                'it\'s {ProfileName}',
                'for {ProfileName}',
                'I am {ProfileName}',
                'this is {ProfileName}',
                'I\'m {ProfileName}',
              ],
            },
          ],
          types: [
            {
              name: 'PODCAST_NAME_TYPE',
              values: podcastSlotValues,
            },
            {
              name: 'PROFILE_NAME_TYPE',
              values: profileSlotValues,
            },
          ],
        },
      },
    };
  }

  /**
   * Saves the dynamically generated interaction model to disk
   */
  static saveInteractionModelFile(targetPath?: string): string {
    const filePath = targetPath || path.resolve(process.cwd(), 'models/en-US.json');
    const model = this.generateInteractionModel();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(model, null, 2), 'utf8');
    return filePath;
  }
}
