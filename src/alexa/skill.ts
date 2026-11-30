import {
  SkillBuilders,
  getRequestType,
  getIntentName,
  type HandlerInput,
  type RequestHandler,
  type ErrorHandler as AskErrorHandler,
} from 'ask-sdk-core';
import type { Response, interfaces } from 'ask-sdk-model';
import { config } from '../config.js';
import { ProfileService, type Profile } from '../services/profileService.js';
import { PodcastService, getCleanPodcastTitle, escapeSsml, type Podcast } from '../services/podcastService.js';
import { PlayerService, type Episode } from '../services/playerService.js';
import { InteractionModelService } from '../services/interactionModelService.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('AlexaSkill');

function getDeviceId(handlerInput: HandlerInput): string {
  const rawDeviceId = handlerInput.requestEnvelope.context?.System?.device?.deviceId;
  if (!rawDeviceId) {
    log.warn('Missing context.System.device.deviceId in request; falling back to default-device', {
      requestType: getRequestType(handlerInput.requestEnvelope),
    });
    return 'default-device';
  }
  return rawDeviceId;
}

function makeAudioToken(profileId: string, episodeId: string): string {
  return `${profileId}:${episodeId}`;
}

function parseAudioToken(token?: string): { profileId?: string; episodeId?: string } {
  if (!token) return {};
  if (token.includes(':')) {
    const parts = token.split(':');
    return { profileId: parts[0], episodeId: parts.slice(1).join(':') };
  }
  return { episodeId: token };
}

function resolveUser(handlerInput: HandlerInput, spokenName?: string): Profile | null {
  const deviceId = getDeviceId(handlerInput);
  const hasSession = Boolean(handlerInput.requestEnvelope.session);
  const sessionAttrs = hasSession ? (handlerInput.attributesManager?.getSessionAttributes?.() || {}) : {};
  const sessionProfileId = sessionAttrs.profileId;

  const profile = ProfileService.resolveProfile(deviceId, spokenName, sessionProfileId);
  if (profile && hasSession && handlerInput.attributesManager) {
    sessionAttrs.profileId = profile.id;
    handlerInput.attributesManager.setSessionAttributes(sessionAttrs);
  }
  log.debug('resolveUser result', {
    deviceId,
    spokenName: spokenName ?? null,
    sessionProfileId: sessionProfileId ?? null,
    resolvedProfileId: profile?.id ?? null,
    resolvedProfileName: profile?.name ?? null,
    defaultDeviceId: profile?.default_device_id ?? null,
  });
  return profile;
}

function getProfileNamesPrompt(): string {
  const profiles = ProfileService.getAllProfiles();
  if (profiles.length === 0) return 'your name';
  if (profiles.length === 1) return profiles[0].name;
  return profiles.map(p => p.name).join(' or ');
}

/**
 * Extracts the resolved entity ID or spoken text from a slot
 */
function getResolvedSlotValue(slot: any): string | undefined {
  if (!slot) return undefined;
  const resolutions = slot.resolutions?.resolutionsPerAuthority;
  if (resolutions && resolutions.length > 0) {
    for (const res of resolutions) {
      if (res.status?.code === 'ER_SUCCESS_MATCH' && res.values?.length > 0) {
        return res.values[0].value.id || res.values[0].value.name;
      }
    }
  }
  return slot.value;
}

/**
 * Formats a clean, natural list of available podcast titles for kid speech.
 * Reads up to 4 shows cleanly, then adds "and more" if library is large.
 */
function getFormattedPodcastList(): { listText: string; cleanTitles: string[] } {
  const podcasts = PodcastService.listPodcasts();
  const cleanTitles = podcasts.map(p => getCleanPodcastTitle(p.title));
  if (cleanTitles.length === 0) {
    return { listText: 'no shows', cleanTitles: [] };
  }
  if (cleanTitles.length === 1) {
    return { listText: cleanTitles[0], cleanTitles };
  }
  if (cleanTitles.length === 2) {
    return { listText: `${cleanTitles[0]}, and ${cleanTitles[1]}`, cleanTitles };
  }
  if (cleanTitles.length <= 4) {
    const allExceptLast = cleanTitles.slice(0, -1).join(', ');
    const last = cleanTitles[cleanTitles.length - 1];
    return { listText: `${allExceptLast}, and ${last}`, cleanTitles };
  }
  // If more than 4, read first 3 and "and more"
  const top3 = cleanTitles.slice(0, 3).join(', ');
  return { listText: `${top3}, and more`, cleanTitles };
}

/**
 * Builds a friendly, simple greeting tailored for young kids.
 * Sets session attributes to track the conversational prompt.
 */
function buildProfileGreetingPrompt(profile: Profile, handlerInput: HandlerInput): { speech: string; reprompt: string } {
  const state = PlayerService.getPlaybackState(profile.id);
  const podcasts = PodcastService.listPodcasts();
  const showCount = podcasts.length;

  const deviceId = getDeviceId(handlerInput);
  const isPrimary = profile.default_device_id === deviceId;
  const otherKids = ProfileService.getAllProfiles().filter(p => p.id !== profile.id).map(p => p.name).join(' or ');
  const sharedPrompt = !isPrimary && otherKids ? `If you're not ${profile.name}, say who is listening. ` : '';

  log.debug('Building profile greeting', {
    profileId: profile.id,
    deviceId,
    defaultDeviceId: profile.default_device_id ?? null,
    isPrimary,
    activePodcastId: state?.active_podcast_id ?? null,
    currentEpisodeId: state?.current_episode_id ?? null,
    offsetMs: state?.offset_ms ?? 0,
    showCount,
  });

  // 1. If child has a paused episode in progress
  if (state?.current_episode_id && state?.podcast_title && state.offset_ms > 0) {
    const cleanTitle = getCleanPodcastTitle(state.podcast_title);
    handlerInput.attributesManager.setSessionAttributes({
      promptContext: 'GREETING_RESUME',
      podcastId: state.active_podcast_id,
      profileId: profile.id,
    });
    return {
      speech: `Welcome back, ${profile.name}! ${sharedPrompt}Want to keep listening to ${cleanTitle}?`,
      reprompt: `Say yes to keep listening, or say different show.`,
    };
  }

  // 2. If child has an active/last-played podcast
  if (state?.active_podcast_id) {
    const activeShow = PodcastService.getPodcastById(state.active_podcast_id);
    if (activeShow) {
      const cleanTitle = getCleanPodcastTitle(activeShow.title);
      handlerInput.attributesManager.setSessionAttributes({
        promptContext: 'GREETING_ACTIVE',
        podcastId: activeShow.id,
        profileId: profile.id,
      });
      return {
        speech: `Welcome back, ${profile.name}! ${sharedPrompt}Do you want to hear ${cleanTitle}, or a different show?`,
        reprompt: `Say ${cleanTitle}, or say different show.`,
      };
    }
  }

  // 3. No active show yet:
  if (showCount === 0) {
    return {
      speech: `Welcome to Powercast, ${profile.name}! You don't have any shows in your library yet. Ask a grown-up to add one in your app!`,
      reprompt: `Ask a grown-up to add a show in your Powercast app.`,
    };
  }

  // If there's only 1 show in the library:
  if (showCount === 1) {
    const cleanTitle = getCleanPodcastTitle(podcasts[0].title);
    handlerInput.attributesManager.setSessionAttributes({
      promptContext: 'GREETING_ACTIVE',
      podcastId: podcasts[0].id,
      profileId: profile.id,
    });
    return {
      speech: `Welcome to Powercast, ${profile.name}! Do you want to hear ${cleanTitle}?`,
      reprompt: `Say yes, or say play random.`,
    };
  }

  // Multiple shows available:
  const { listText, cleanTitles } = getFormattedPodcastList();
  handlerInput.attributesManager.setSessionAttributes({
    promptContext: 'ASK_SHOW',
    profileId: profile.id,
  });
  return {
    speech: `Welcome to Powercast, ${profile.name}! Which show do you want to hear: ${listText}?`,
    reprompt: `Say ${cleanTitles[0]}, or say ${cleanTitles[1] || 'another show'}.`,
  };
}

/**
 * Resolves which podcast to target.
 */
function resolveTargetPodcast(profileId: string, query?: string): Podcast | null {
  if (query && query.trim()) {
    const found = PodcastService.findPodcastByQuery(query);
    if (found) {
      PlayerService.setActivePodcast(profileId, found.id);
      return found;
    }
  }

  const state = PlayerService.getPlaybackState(profileId);
  if (state?.active_podcast_id) {
    const active = PodcastService.getPodcastById(state.active_podcast_id);
    if (active) return active;
  }

  const all = PodcastService.listPodcasts();
  return all[0] || null;
}

function buildPlayDirective(
  responseBuilder: any,
  speechText: string,
  episode: Episode,
  podcastTitle: string,
  profileId: string,
  offsetMs: number = 0
): Response {
  const token = makeAudioToken(profileId, episode.id);
  const cleanTitle = escapeSsml(getCleanPodcastTitle(podcastTitle));
  const safeSpeech = escapeSsml(speechText);
  return responseBuilder
    .speak(safeSpeech)
    .addAudioPlayerPlayDirective(
      'REPLACE_ALL',
      episode.audio_url,
      token,
      offsetMs,
      undefined,
      {
        title: episode.title,
        subtitle: cleanTitle,
      }
    )
    .getResponse();
}

// 1. Launch Request (Conversational & Context-Aware)
const LaunchRequestHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'LaunchRequest';
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);

    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Welcome to Powercast! Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const { speech, reprompt } = buildProfileGreetingPrompt(profile, handlerInput);
    return handlerInput.responseBuilder
      .speak(speech)
      .reprompt(reprompt)
      .getResponse();
  },
};

// 2. List Podcasts Intent ("different show", "another show", "switch show", "list shows")
const ListPodcastsIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'ListPodcastsIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    const podcasts = PodcastService.listPodcasts();

    if (podcasts.length === 0) {
      return handlerInput.responseBuilder
        .speak('You do not have any shows in your library yet. Ask a grown-up to add one in your companion app!')
        .getResponse();
    }

    const { listText, cleanTitles } = getFormattedPodcastList();
    handlerInput.attributesManager.setSessionAttributes({
      promptContext: 'ASK_SHOW',
      profileId: profile?.id,
    });

    const speech = `You have ${listText}. Which one would you like?`;
    const reprompt = cleanTitles.length > 1 
      ? `Say ${cleanTitles[0]}, or say ${cleanTitles[1]}.`
      : `Say ${cleanTitles[0]}.`;

    return handlerInput.responseBuilder
      .speak(speech)
      .reprompt(reprompt)
      .getResponse();
  },
};

// 3. Select Podcast Intent ("Snoop and Sniffy", "Story Pirates", "Switch to Snoop and Sniffy")
const SelectPodcastIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'SelectPodcastIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request;
    const spokenShow = req.type === 'IntentRequest' 
      ? getResolvedSlotValue(req.intent.slots?.PodcastName)
      : undefined;

    // Cross-check: Did kid say their name instead of a show?
    if (spokenShow) {
      const allProfiles = ProfileService.getAllProfiles();
      const matchedProfile = allProfiles.find(
        p => p.id === spokenShow.toLowerCase() || p.name.toLowerCase() === spokenShow.toLowerCase()
      );
      if (matchedProfile) {
        const profile = resolveUser(handlerInput, matchedProfile.name);
        if (profile) {
          const { speech, reprompt } = buildProfileGreetingPrompt(profile, handlerInput);
          return handlerInput.responseBuilder.speak(speech).reprompt(reprompt).getResponse();
        }
      }
    }

    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Welcome to Powercast! Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const { listText, cleanTitles } = getFormattedPodcastList();

    if (!spokenShow) {
      handlerInput.attributesManager.setSessionAttributes({ promptContext: 'ASK_SHOW', profileId: profile.id });
      return handlerInput.responseBuilder
        .speak(`Which show would you like: ${listText}?`)
        .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
        .getResponse();
    }

    const podcast = PodcastService.findPodcastByQuery(spokenShow);
    if (!podcast) {
      handlerInput.attributesManager.setSessionAttributes({ promptContext: 'ASK_SHOW', profileId: profile.id });
      return handlerInput.responseBuilder
        .speak(`I didn't catch that show. You have ${listText}. Which one would you like?`)
        .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
        .getResponse();
    }

    // Set as active podcast
    PlayerService.setActivePodcast(profile.id, podcast.id);
    const cleanTitle = getCleanPodcastTitle(podcast.title);
    const updatedState = PlayerService.getPlaybackState(profile.id);

    // If there is an in-progress episode for this show, offer to resume
    if (updatedState?.current_episode_id && updatedState.offset_ms > 0) {
      handlerInput.attributesManager.setSessionAttributes({
        promptContext: 'ASK_RESUME_OR_RANDOM',
        podcastId: podcast.id,
        profileId: profile.id,
      });
      return handlerInput.responseBuilder
        .speak(`${cleanTitle}! Want to keep listening?`)
        .reprompt('Say yes to keep listening, or say random.')
        .getResponse();
    }

    // Otherwise play a random episode immediately! Frictionless for kids
    const deviceId = getDeviceId(handlerInput);
    const session = PlayerService.startRandomPlay(profile.id, podcast.id, deviceId);
    if (session) {
      const speech = `Playing a random episode of ${cleanTitle}! Say 'Alexa, next' to hear a different one.`;
      return buildPlayDirective(handlerInput.responseBuilder, speech, session.episode, cleanTitle, profile.id, 0);
    }

    return handlerInput.responseBuilder
      .speak(`I couldn't find any episodes for ${cleanTitle}.`)
      .getResponse();
  },
};

// 4. Play Latest Episode Intent ("latest", "the latest", "play latest", "newest")
const PlayLatestIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'PlayLatestIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Welcome to Powercast! Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const req = handlerInput.requestEnvelope.request;
    const spokenShow = req.type === 'IntentRequest' 
      ? getResolvedSlotValue(req.intent.slots?.PodcastName)
      : undefined;
    const podcast = resolveTargetPodcast(profile.id, spokenShow);

    if (!podcast) {
      const { listText, cleanTitles } = getFormattedPodcastList();
      handlerInput.attributesManager.setSessionAttributes({ promptContext: 'ASK_SHOW', profileId: profile.id });
      return handlerInput.responseBuilder
        .speak(`Which show would you like the latest episode of: ${listText}?`)
        .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
        .getResponse();
    }

    const episode = PlayerService.getLatestEpisode(podcast.id);
    const cleanTitle = getCleanPodcastTitle(podcast.title);
    if (!episode) {
      return handlerInput.responseBuilder
        .speak(`I couldn't find any episodes for ${cleanTitle}. Ask a grown-up to sync the feed in your app!`)
        .getResponse();
    }

    const deviceId = getDeviceId(handlerInput);
    PlayerService.startEpisodePlay(profile.id, episode, podcast.id, deviceId, 'normal');

    const speech = `Playing the latest episode of ${cleanTitle}!`;
    return buildPlayDirective(handlerInput.responseBuilder, speech, episode, cleanTitle, profile.id, 0);
  },
};

// 5. Play Specific Episode Intent ("play episode 42", "episode 10")
const PlayEpisodeIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'PlayEpisodeIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Welcome to Powercast! Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const req = handlerInput.requestEnvelope.request;
    const slots = req.type === 'IntentRequest' ? req.intent.slots : {};
    const episodeNumStr = slots?.EpisodeNumber?.value;
    const spokenShow = getResolvedSlotValue(slots?.PodcastName);

    const podcast = resolveTargetPodcast(profile.id, spokenShow);
    if (!podcast) {
      const { listText, cleanTitles } = getFormattedPodcastList();
      handlerInput.attributesManager.setSessionAttributes({ promptContext: 'ASK_SHOW', profileId: profile.id });
      return handlerInput.responseBuilder
        .speak(`Which show would you like to listen to: ${listText}?`)
        .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
        .getResponse();
    }

    const cleanTitle = getCleanPodcastTitle(podcast.title);
    let episode: Episode | null = null;

    if (episodeNumStr) {
      const num = parseInt(episodeNumStr, 10);
      if (!isNaN(num)) {
        episode = PlayerService.getEpisodeByNumber(podcast.id, num);
      }
    }

    if (!episode) {
      const prompt = episodeNumStr 
        ? `I couldn't find episode ${episodeNumStr} of ${cleanTitle}.`
        : `I couldn't find that episode of ${cleanTitle}.`;
      return handlerInput.responseBuilder
        .speak(`${prompt} Say play a random episode, or ask for a different number.`)
        .reprompt('Say random, or choose an episode number.')
        .getResponse();
    }

    const deviceId = getDeviceId(handlerInput);
    PlayerService.startEpisodePlay(profile.id, episode, podcast.id, deviceId, 'normal');

    const speech = `Playing episode ${episodeNumStr || ''} of ${cleanTitle}!`;
    return buildPlayDirective(handlerInput.responseBuilder, speech, episode, cleanTitle, profile.id, 0);
  },
};

// 6. Search Episode Intent ("play the episode about dinosaurs")
const SearchEpisodeIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'SearchEpisodeIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Who is listening? ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const req = handlerInput.requestEnvelope.request;
    const searchQuery = req.type === 'IntentRequest' ? req.intent.slots?.SearchQuery?.value : undefined;
    const state = PlayerService.getPlaybackState(profile.id);
    const podcastId = state?.active_podcast_id;
    const podcast = podcastId ? PodcastService.getPodcastById(podcastId) : null;

    if (!podcast || !searchQuery) {
      return handlerInput.responseBuilder
        .speak('What show or topic would you like to search?')
        .reprompt('What show or topic would you like to search?')
        .getResponse();
    }

    const cleanTitle = getCleanPodcastTitle(podcast.title);
    const episode = PlayerService.searchEpisode(podcast.id, searchQuery);

    if (!episode) {
      return handlerInput.responseBuilder
        .speak(`I couldn't find an episode about ${searchQuery} in ${cleanTitle}. Say random to play any episode!`)
        .reprompt('Say random to play an episode.')
        .getResponse();
    }

    const deviceId = getDeviceId(handlerInput);
    PlayerService.startEpisodePlay(profile.id, episode, podcast.id, deviceId, 'normal');

    const speech = `Playing episode from ${cleanTitle}: ${episode.title}`;
    return buildPlayDirective(handlerInput.responseBuilder, speech, episode, cleanTitle, profile.id, 0);
  },
};

// 7. Play Random Episode Intent ("random", "shuffle", "play random", "play a random episode")
const PlayRandomIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'PlayRandomIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Welcome to Powercast! Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const req = handlerInput.requestEnvelope.request;
    const spokenShow = req.type === 'IntentRequest' 
      ? getResolvedSlotValue(req.intent.slots?.PodcastName)
      : undefined;

    const sessionAttrs = handlerInput.attributesManager?.getSessionAttributes?.() || {};

    // If kid was at the "which show?" prompt and says "random", pick a random show for them!
    if (!spokenShow && sessionAttrs.promptContext === 'ASK_SHOW') {
      const allPodcasts = PodcastService.listPodcasts();
      if (allPodcasts.length > 0) {
        const randomPodcast = allPodcasts[Math.floor(Math.random() * allPodcasts.length)];
        PlayerService.setActivePodcast(profile.id, randomPodcast.id);
        const deviceId = getDeviceId(handlerInput);
        const session = PlayerService.startRandomPlay(profile.id, randomPodcast.id, deviceId);
        if (session) {
          const cleanTitle = getCleanPodcastTitle(randomPodcast.title);
          const speech = `Let's listen to ${cleanTitle}! Here is a random episode. Say 'Alexa, next' to hear a different one.`;
          return buildPlayDirective(handlerInput.responseBuilder, speech, session.episode, cleanTitle, profile.id, 0);
        }
      }
    }

    const podcast = resolveTargetPodcast(profile.id, spokenShow);

    if (!podcast) {
      const { listText, cleanTitles } = getFormattedPodcastList();
      handlerInput.attributesManager.setSessionAttributes({ promptContext: 'ASK_SHOW', profileId: profile.id });
      return handlerInput.responseBuilder
        .speak(`Which show would you like a random episode of: ${listText}?`)
        .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
        .getResponse();
    }

    const deviceId = getDeviceId(handlerInput);
    const session = PlayerService.startRandomPlay(profile.id, podcast.id, deviceId);
    const cleanTitle = getCleanPodcastTitle(podcast.title);

    if (!session) {
      return handlerInput.responseBuilder
        .speak(`I couldn't find any episodes for ${cleanTitle}.`)
        .getResponse();
    }

    const { episode } = session;
    const speech = `Here is a random episode of ${cleanTitle}! Say 'Alexa, next' to hear a different one.`;
    return buildPlayDirective(handlerInput.responseBuilder, speech, episode, cleanTitle, profile.id, 0);
  },
};

// 8. Next Intent ("Alexa, next", "skip")
const NextIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.NextIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Who is listening? ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const state = PlayerService.getPlaybackState(profile.id);
    const podcastId = state?.active_podcast_id;
    const podcast = podcastId ? PodcastService.getPodcastById(podcastId) : null;

    if (!podcast) {
      return handlerInput.responseBuilder
        .speak("Say play a random episode to start listening.")
        .reprompt("Say play a random episode.")
        .getResponse();
    }

    const deviceId = getDeviceId(handlerInput);
    const session = PlayerService.startRandomPlay(profile.id, podcast.id, deviceId);
    if (!session) return handlerInput.responseBuilder.getResponse();

    const { episode } = session;
    const cleanTitle = getCleanPodcastTitle(podcast.title);
    const speech = `Playing next random episode of ${cleanTitle}!`;
    return buildPlayDirective(handlerInput.responseBuilder, speech, episode, cleanTitle, profile.id, 0);
  },
};

// 9. Start Over Intent ("Alexa, start over")
const StartOverIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.StartOverIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Who is listening? ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const state = PlayerService.restartCurrentEpisode(profile.id);
    if (!state || !state.current_episode_id || !state.audio_url) {
      return handlerInput.responseBuilder.speak("Nothing is playing to restart.").getResponse();
    }

    const cleanTitle = getCleanPodcastTitle(state.podcast_title || 'your show');
    const speech = `Starting ${cleanTitle} from the beginning.`;
    const token = makeAudioToken(profile.id, state.current_episode_id);
    return handlerInput.responseBuilder
      .speak(speech)
      .addAudioPlayerPlayDirective(
        'REPLACE_ALL',
        state.audio_url,
        token,
        0,
        undefined,
        {
          title: state.episode_title,
          subtitle: cleanTitle,
        }
      )
      .getResponse();
  },
};

// 10. What Is Playing Intent ("what episode is this?", "what is playing?")
const WhatIsPlayingIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'WhatIsPlayingIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Who is listening? ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const state = PlayerService.getPlaybackState(profile.id);
    if (!state || !state.current_episode_id || !state.episode_title) {
      return handlerInput.responseBuilder.speak("Nothing is currently playing.").getResponse();
    }

    const remainingSec = Math.max(0, (state.duration_seconds || 0) - Math.floor(state.offset_ms / 1000));
    const remainingMin = Math.round(remainingSec / 60);
    const timePhrase = remainingMin === 1 
      ? 'You have about 1 minute left.' 
      : (remainingMin > 1 ? `You have about ${remainingMin} minutes left.` : '');

    const cleanPodcast = getCleanPodcastTitle(state.podcast_title || 'your podcast');
    const speech = `This is "${state.episode_title}" from ${cleanPodcast}. ${timePhrase}`;
    return handlerInput.responseBuilder.speak(escapeSsml(speech)).getResponse();
  },
};

// 11. Pause / Stop Intent
const PauseIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      (getIntentName(handlerInput.requestEnvelope) === 'AMAZON.PauseIntent' ||
       getIntentName(handlerInput.requestEnvelope) === 'AMAZON.StopIntent' ||
       getIntentName(handlerInput.requestEnvelope) === 'AMAZON.CancelIntent')
    );
  },
  handle(handlerInput: HandlerInput): Response {
    return handlerInput.responseBuilder
      .addAudioPlayerStopDirective()
      .getResponse();
  },
};

// 12. Resume Intent ("play", "resume", "keep listening", "continue")
const ResumeIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.ResumeIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Who is listening? ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const state = PlayerService.getPlaybackState(profile.id);

    // If an episode was paused, resume it cleanly
    if (state?.current_episode_id && state?.audio_url && state.offset_ms > 0) {
      const cleanTitle = getCleanPodcastTitle(state.podcast_title || 'your show');
      const token = makeAudioToken(profile.id, state.current_episode_id);
      return handlerInput.responseBuilder
        .speak(`Resuming ${cleanTitle}!`)
        .addAudioPlayerPlayDirective(
          'REPLACE_ALL',
          state.audio_url,
          token,
          state.offset_ms,
          undefined,
          {
            title: state.episode_title,
            subtitle: cleanTitle,
          }
        )
        .getResponse();
    }

    // Kid-friendly fallback: If child says "play" and nothing is paused, start a random episode of active show!
    const targetPodcast = resolveTargetPodcast(profile.id);
    if (targetPodcast) {
      const cleanTitle = getCleanPodcastTitle(targetPodcast.title);
      const deviceId = getDeviceId(handlerInput);
      const session = PlayerService.startRandomPlay(profile.id, targetPodcast.id, deviceId);
      if (session) {
        return buildPlayDirective(
          handlerInput.responseBuilder,
          `Here is a random episode of ${cleanTitle}! Say 'Alexa, next' to hear a different one.`,
          session.episode,
          cleanTitle,
          profile.id,
          0
        );
      }
    }

    const { listText, cleanTitles } = getFormattedPodcastList();
    return handlerInput.responseBuilder
      .speak(`Which show would you like to play: ${listText}?`)
      .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
      .getResponse();
  },
};

// 13. Yes Intent ("yes", "yeah", "yep", "sure", "ok")
const YesIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.YesIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`Welcome to Powercast! Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const sessionAttrs = handlerInput.attributesManager.getSessionAttributes() || {};
    const context = sessionAttrs.promptContext;
    const podcastId = sessionAttrs.podcastId;
    const deviceId = getDeviceId(handlerInput);

    // Case 1: Was asked "Want to keep listening to X?"
    if (context === 'GREETING_RESUME' || context === 'ASK_RESUME_OR_RANDOM') {
      const state = PlayerService.getPlaybackState(profile.id);
      if (state?.current_episode_id && state?.audio_url) {
        const cleanTitle = getCleanPodcastTitle(state.podcast_title || 'your show');
        const token = makeAudioToken(profile.id, state.current_episode_id);
        return handlerInput.responseBuilder
          .speak(`Resuming ${cleanTitle}!`)
          .addAudioPlayerPlayDirective(
            'REPLACE_ALL',
            state.audio_url,
            token,
            state.offset_ms,
            undefined,
            {
              title: state.episode_title,
              subtitle: cleanTitle,
            }
          )
          .getResponse();
      }
    }

    // Case 2: Was asked "Do you want to hear X, or a different show?"
    if (context === 'GREETING_ACTIVE' && podcastId) {
      const podcast = PodcastService.getPodcastById(podcastId);
      if (podcast) {
        const cleanTitle = getCleanPodcastTitle(podcast.title);
        const session = PlayerService.startRandomPlay(profile.id, podcast.id, deviceId);
        if (session) {
          return buildPlayDirective(
            handlerInput.responseBuilder,
            `Playing a random episode of ${cleanTitle}! Say 'Alexa, next' to hear a different one.`,
            session.episode,
            cleanTitle,
            profile.id,
            0
          );
        }
      }
    }

    // Case 3: Was asked "Which show would you like: A or B?"
    if (context === 'ASK_SHOW') {
      const { listText, cleanTitles } = getFormattedPodcastList();
      return handlerInput.responseBuilder
        .speak(`Which show would you like: ${listText}?`)
        .reprompt(`Say ${cleanTitles[0]} or ${cleanTitles[1] || 'a show name'}.`)
        .getResponse();
    }

    // Default fallback for "yes": start active show
    const defaultPodcast = resolveTargetPodcast(profile.id);
    if (defaultPodcast) {
      const cleanTitle = getCleanPodcastTitle(defaultPodcast.title);
      const session = PlayerService.startRandomPlay(profile.id, defaultPodcast.id, deviceId);
      if (session) {
        return buildPlayDirective(
          handlerInput.responseBuilder,
          `Here is a random episode of ${cleanTitle}! Say 'Alexa, next' to hear a different one.`,
          session.episode,
          cleanTitle,
          profile.id,
          0
        );
      }
    }

    const { listText, cleanTitles } = getFormattedPodcastList();
    return handlerInput.responseBuilder
      .speak(`Which show would you like to hear: ${listText}?`)
      .reprompt(`Say ${cleanTitles[0] || 'a show name'}.`)
      .getResponse();
  },
};

// 14. No Intent ("no", "nope", "neither", "nah")
const NoIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.NoIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) return handlerInput.responseBuilder.getResponse();

    // If child says "no" to current show/episode, treat it as wanting a different show!
    const { listText, cleanTitles } = getFormattedPodcastList();
    handlerInput.attributesManager.setSessionAttributes({ promptContext: 'ASK_SHOW', profileId: profile.id });

    return handlerInput.responseBuilder
      .speak(`Okay! You have ${listText}. Which one would you like?`)
      .reprompt(`Say ${cleanTitles[0] || 'a show name'}, or say ${cleanTitles[1] || 'another show'}.`)
      .getResponse();
  },
};

// 15. Fallback Intent (Gracefully catches unexpected words or child stumbles)
const FallbackIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.FallbackIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    const { listText, cleanTitles } = getFormattedPodcastList();

    if (!profile) {
      const names = getProfileNamesPrompt();
      return handlerInput.responseBuilder
        .speak(`I didn't quite catch that. Are you ${names}?`)
        .reprompt(`Say your name: ${names}?`)
        .getResponse();
    }

    const sessionAttrs = handlerInput.attributesManager.getSessionAttributes() || {};
    if (sessionAttrs.promptContext === 'ASK_SHOW') {
      return handlerInput.responseBuilder
        .speak(`I didn't quite catch that. You have ${listText}. Which one would you like?`)
        .reprompt(`Say ${cleanTitles[0] || 'a show name'}, or say ${cleanTitles[1] || 'another show'}.`)
        .getResponse();
    }

    return handlerInput.responseBuilder
      .speak("I didn't quite catch that. You can say random, latest, or different show. What would you like?")
      .reprompt("Say random, latest, or different show.")
      .getResponse();
  },
};

// 16. Voice Pairing Intent ("this echo is for Nora", "link this device to Ruby")
const LinkDeviceIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      (getIntentName(handlerInput.requestEnvelope) === 'LinkDeviceIntent' ||
       getIntentName(handlerInput.requestEnvelope) === 'SetPrimaryDeviceIntent')
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request;
    const spokenName = req.type === 'IntentRequest' ? req.intent.slots?.ProfileName?.value : undefined;

    const names = getProfileNamesPrompt();
    if (!spokenName) {
      return handlerInput.responseBuilder
        .speak(`Whose room is this? Tell me: ${names}?`)
        .reprompt(`Is this ${names}'s Echo?`)
        .getResponse();
    }

    const normalized = spokenName.trim().toLowerCase();
    const allProfiles = ProfileService.getAllProfiles();
    const profile = allProfiles.find(
      p => p.id === normalized || p.name.toLowerCase() === normalized || normalized.includes(p.name.toLowerCase())
    );

    if (!profile) {
      return handlerInput.responseBuilder
        .speak(`Sorry, I only have profiles for ${names}. Whose Echo is this?`)
        .reprompt(`Is this ${names}'s Echo?`)
        .getResponse();
    }

    const deviceId = getDeviceId(handlerInput);
    log.info('LinkDeviceIntentHandler: linking device to profile', {
      spokenName,
      profileId: profile.id,
      profileName: profile.name,
      previousDefaultDeviceId: profile.default_device_id ?? null,
      newDeviceId: deviceId,
    });
    ProfileService.setDefaultDevice(profile.id, deviceId);
    ProfileService.setActiveDeviceSession(deviceId, profile.id);

    const { speech, reprompt } = buildProfileGreetingPrompt(profile, handlerInput);
    return handlerInput.responseBuilder
      .speak(`All set! This is ${profile.name}'s Echo now. ${speech}`)
      .reprompt(reprompt)
      .getResponse();
  },
};

// 17. Identify Profile Intent ("I am Nora", "Ruby")
const IdentifyProfileIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'IdentifyProfileIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request;
    const spokenName = req.type === 'IntentRequest' ? req.intent.slots?.ProfileName?.value : undefined;
    log.info('IdentifyProfileIntentHandler invoked', {
      deviceId: getDeviceId(handlerInput),
      spokenName: spokenName ?? null,
    });

    // Cross-check: Did kid say a show name instead of a kid name? (e.g. "Snoop" or "Story Pirates")
    if (spokenName) {
      const matchedPodcast = PodcastService.findPodcastByQuery(spokenName);
      if (matchedPodcast) {
        log.info('IdentifyProfileIntentHandler matched podcast instead of profile', {
          spokenName,
          podcastId: matchedPodcast.id,
          podcastTitle: matchedPodcast.title,
        });
        const profile = resolveUser(handlerInput);
        if (profile) {
          PlayerService.setActivePodcast(profile.id, matchedPodcast.id);
          const cleanTitle = getCleanPodcastTitle(matchedPodcast.title);
          const deviceId = getDeviceId(handlerInput);
          const session = PlayerService.startRandomPlay(profile.id, matchedPodcast.id, deviceId);
          if (session) {
            const speech = `Playing a random episode of ${cleanTitle}! Say 'Alexa, next' to hear a different one.`;
            return buildPlayDirective(handlerInput.responseBuilder, speech, session.episode, cleanTitle, profile.id, 0);
          }
        }
      }
    }

    const profile = resolveUser(handlerInput, spokenName);

    if (profile) {
      const { speech, reprompt } = buildProfileGreetingPrompt(profile, handlerInput);
      return handlerInput.responseBuilder
        .speak(speech)
        .reprompt(reprompt)
        .getResponse();
    }

    const names = getProfileNamesPrompt();
    return handlerInput.responseBuilder
      .speak(`Sorry, I didn't recognize that name. Are you ${names}?`)
      .reprompt(`Say your name: ${names}?`)
      .getResponse();
  },
};

// 18. AudioPlayer Event: PlaybackNearlyFinished (Queue next random episode seamlessly)
const PlaybackNearlyFinishedHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'AudioPlayer.PlaybackNearlyFinished';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as interfaces.audioplayer.PlaybackNearlyFinishedRequest;
    const { profileId, episodeId } = parseAudioToken(req.token);
    const profile = profileId ? ProfileService.getProfileById(profileId) : resolveUser(handlerInput);
    if (!profile) return handlerInput.responseBuilder.getResponse();

    const state = PlayerService.getPlaybackState(profile.id);
    if (!state || state.play_mode !== 'random' || !state.active_podcast_id) {
      return handlerInput.responseBuilder.getResponse();
    }

    // Pick the next unplayed random episode
    const nextEpisode = PlayerService.selectNextRandomEpisode(profile.id, state.active_podcast_id);
    if (!nextEpisode) {
      log.info('AudioPlayer: no further episodes available to queue', { profileId: profile.id });
      return handlerInput.responseBuilder.getResponse();
    }

    const podcast = PodcastService.getPodcastById(state.active_podcast_id);
    const cleanTitle = escapeSsml(getCleanPodcastTitle(podcast?.title || state.podcast_title || 'podcast'));
    const nextToken = makeAudioToken(profile.id, nextEpisode.id);
    log.info('AudioPlayer: seamlessly queuing next random episode', {
      profileId: profile.id,
      profileName: profile.name,
      episodeId: nextEpisode.id,
      episodeTitle: nextEpisode.title,
      previousToken: req.token,
      nextToken,
    });

    return handlerInput.responseBuilder
      .addAudioPlayerPlayDirective(
        'ENQUEUE',
        nextEpisode.audio_url,
        nextToken,
        0,
        req.token,
        {
          title: nextEpisode.title,
          subtitle: cleanTitle,
        }
      )
      .getResponse();
  },
};

// 19. AudioPlayer Event: PlaybackStarted
const PlaybackStartedHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'AudioPlayer.PlaybackStarted';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as interfaces.audioplayer.PlaybackStartedRequest;
    const { profileId, episodeId } = parseAudioToken(req.token);
    const profile = profileId ? ProfileService.getProfileById(profileId) : resolveUser(handlerInput);
    if (profile && episodeId) {
      PlayerService.updateCurrentEpisode(profile.id, episodeId, req.offsetInMilliseconds || 0);
    }
    return handlerInput.responseBuilder.getResponse();
  },
};

// 20. AudioPlayer Event: PlaybackStopped
const PlaybackStoppedHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'AudioPlayer.PlaybackStopped';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as interfaces.audioplayer.PlaybackStoppedRequest;
    const { profileId, episodeId } = parseAudioToken(req.token);
    const profile = profileId ? ProfileService.getProfileById(profileId) : resolveUser(handlerInput);
    if (profile && episodeId) {
      PlayerService.recordProgress(profile.id, episodeId, req.offsetInMilliseconds || 0, false);
    }
    return handlerInput.responseBuilder.getResponse();
  },
};

// 21. AudioPlayer Event: PlaybackFinished
const PlaybackFinishedHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'AudioPlayer.PlaybackFinished';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as interfaces.audioplayer.PlaybackFinishedRequest;
    const { profileId, episodeId } = parseAudioToken(req.token);
    const profile = profileId ? ProfileService.getProfileById(profileId) : resolveUser(handlerInput);
    if (profile && episodeId) {
      PlayerService.markCompleted(profile.id, episodeId);
    }
    // PlaybackNearlyFinished already enqueued the next track, so return clean 200 without racing
    return handlerInput.responseBuilder.getResponse();
  },
};

// 22. AudioPlayer Event: PlaybackFailed (Broken URL or stream failure)
const PlaybackFailedHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'AudioPlayer.PlaybackFailed';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as interfaces.audioplayer.PlaybackFailedRequest;
    log.error('AudioPlayer.PlaybackFailed', {
      errorType: req.error?.type,
      errorMessage: req.error?.message,
      token: req.token,
      currentPlaybackState: req.currentPlaybackState,
    });
    return handlerInput.responseBuilder.getResponse();
  },
};

// 23. PlaybackController: Play command (Echo hardware play button / screen touch)
const PlaybackControllerPlayHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'PlaybackController.PlayCommandIssued';
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) return handlerInput.responseBuilder.getResponse();

    const state = PlayerService.getPlaybackState(profile.id);
    if (state?.current_episode_id && state?.audio_url) {
      const cleanTitle = getCleanPodcastTitle(state.podcast_title || 'your show');
      const token = makeAudioToken(profile.id, state.current_episode_id);
      return handlerInput.responseBuilder
        .addAudioPlayerPlayDirective(
          'REPLACE_ALL',
          state.audio_url,
          token,
          state.offset_ms,
          undefined,
          {
            title: state.episode_title,
            subtitle: cleanTitle,
          }
        )
        .getResponse();
    }
    return handlerInput.responseBuilder.getResponse();
  },
};

// 24. PlaybackController: Pause command (Echo hardware pause button)
const PlaybackControllerPauseHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'PlaybackController.PauseCommandIssued';
  },
  handle(handlerInput: HandlerInput): Response {
    return handlerInput.responseBuilder
      .addAudioPlayerStopDirective()
      .getResponse();
  },
};

// 25. PlaybackController: Next command (Echo hardware next button)
const PlaybackControllerNextHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'PlaybackController.NextCommandIssued';
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) return handlerInput.responseBuilder.getResponse();

    const state = PlayerService.getPlaybackState(profile.id);
    const podcastId = state?.active_podcast_id;
    if (!podcastId) return handlerInput.responseBuilder.getResponse();

    const deviceId = getDeviceId(handlerInput);
    const session = PlayerService.startRandomPlay(profile.id, podcastId, deviceId);
    if (!session) return handlerInput.responseBuilder.getResponse();

    const cleanTitle = getCleanPodcastTitle(state?.podcast_title || 'podcast');
    const token = makeAudioToken(profile.id, session.episode.id);
    return handlerInput.responseBuilder
      .addAudioPlayerPlayDirective(
        'REPLACE_ALL',
        session.episode.audio_url,
        token,
        0,
        undefined,
        {
          title: session.episode.title,
          subtitle: cleanTitle,
        }
      )
      .getResponse();
  },
};

// 26. PlaybackController: Previous command (Echo hardware previous button -> restart track)
const PlaybackControllerPreviousHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'PlaybackController.PreviousCommandIssued';
  },
  handle(handlerInput: HandlerInput): Response {
    const profile = resolveUser(handlerInput);
    if (!profile) return handlerInput.responseBuilder.getResponse();

    const state = PlayerService.restartCurrentEpisode(profile.id);
    if (!state || !state.current_episode_id || !state.audio_url) {
      return handlerInput.responseBuilder.getResponse();
    }

    const cleanTitle = getCleanPodcastTitle(state.podcast_title || 'your show');
    const token = makeAudioToken(profile.id, state.current_episode_id);
    return handlerInput.responseBuilder
      .addAudioPlayerPlayDirective(
        'REPLACE_ALL',
        state.audio_url,
        token,
        0,
        undefined,
        {
          title: state.episode_title,
          subtitle: cleanTitle,
        }
      )
      .getResponse();
  },
};

// 27. System Event: ExceptionEncountered
const SystemExceptionEncounteredHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'System.ExceptionEncountered';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as any;
    log.error('System.ExceptionEncountered', {
      errorType: req?.error?.type,
      errorMessage: req?.error?.message,
      cause: req?.cause,
    });
    return handlerInput.responseBuilder.getResponse();
  },
};

// 28. Help Intent
const HelpIntentHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return (
      getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
      getIntentName(handlerInput.requestEnvelope) === 'AMAZON.HelpIntent'
    );
  },
  handle(handlerInput: HandlerInput): Response {
    const sessionAttrs = handlerInput.attributesManager.getSessionAttributes() || {};
    if (sessionAttrs.promptContext === 'ASK_SHOW') {
      const { listText, cleanTitles } = getFormattedPodcastList();
      return handlerInput.responseBuilder
        .speak(`You can say ${cleanTitles[0]} or ${cleanTitles[1] || 'a show name'}. Which show do you want?`)
        .reprompt(`Say ${cleanTitles[0]} or ${cleanTitles[1] || 'a show name'}.`)
        .getResponse();
    }
    return handlerInput.responseBuilder
      .speak('You can say: random, latest, or different show. What would you like to hear?')
      .reprompt('Say random, latest, or different show.')
      .getResponse();
  },
};

// 29. Session Ended
const SessionEndedRequestHandler: RequestHandler = {
  canHandle(handlerInput: HandlerInput): boolean {
    return getRequestType(handlerInput.requestEnvelope) === 'SessionEndedRequest';
  },
  handle(handlerInput: HandlerInput): Response {
    const req = handlerInput.requestEnvelope.request as any;
    log.info('SessionEndedRequest', {
      reason: req?.reason,
      error: req?.error,
      deviceId: getDeviceId(handlerInput),
    });
    return handlerInput.responseBuilder.getResponse();
  },
};

// Error Handler: Speech only for voice turn requests; silent for AudioPlayer/PlaybackController/System
const CustomSkillErrorHandler: AskErrorHandler = {
  canHandle(): boolean {
    return true;
  },
  handle(handlerInput: HandlerInput, error: Error): Response {
    const reqType = getRequestType(handlerInput.requestEnvelope) || '';
    log.error(`Alexa Skill Error (${reqType}): ${error?.message || error}`, {
      deviceId: getDeviceId(handlerInput),
      stack: error?.stack,
    });
    if (reqType.startsWith('AudioPlayer.') || reqType.startsWith('PlaybackController.') || reqType.startsWith('System.')) {
      return handlerInput.responseBuilder.getResponse();
    }
    return handlerInput.responseBuilder
      .speak("Sorry, I had trouble with that! You can say random, latest, or different show.")
      .reprompt("Say random, latest, or different show.")
      .getResponse();
  },
};

// Response Interceptor: guarantees Dialog.UpdateDynamicEntities is attached to every conversational turn
const DynamicEntitiesResponseInterceptor = {
  process(handlerInput: HandlerInput, response?: Response): void {
    if (!response) return;
    const isSessionRequest = Boolean(handlerInput.requestEnvelope.session);
    if (!isSessionRequest) return; // Only conversational session turns take dynamic entities

    const hasAudio = response.directives?.some(d => d.type.startsWith('AudioPlayer.'));
    if (!hasAudio && !response.shouldEndSession) {
      const directive = InteractionModelService.buildDynamicEntitiesDirective();
      if (directive) {
        response.directives = response.directives || [];
        if (!response.directives.some(d => d.type === 'Dialog.UpdateDynamicEntities')) {
          response.directives.push(directive);
        }
      }
    }
  },
};

export function createAlexaSkill() {
  let builder = SkillBuilders.custom()
    .addRequestHandlers(
      LaunchRequestHandler,
      ListPodcastsIntentHandler,
      SelectPodcastIntentHandler,
      PlayLatestIntentHandler,
      PlayEpisodeIntentHandler,
      SearchEpisodeIntentHandler,
      PlayRandomIntentHandler,
      NextIntentHandler,
      StartOverIntentHandler,
      WhatIsPlayingIntentHandler,
      PauseIntentHandler,
      ResumeIntentHandler,
      YesIntentHandler,
      NoIntentHandler,
      FallbackIntentHandler,
      LinkDeviceIntentHandler,
      IdentifyProfileIntentHandler,
      PlaybackNearlyFinishedHandler,
      PlaybackStartedHandler,
      PlaybackStoppedHandler,
      PlaybackFinishedHandler,
      PlaybackFailedHandler,
      PlaybackControllerPlayHandler,
      PlaybackControllerPauseHandler,
      PlaybackControllerNextHandler,
      PlaybackControllerPreviousHandler,
      SystemExceptionEncounteredHandler,
      HelpIntentHandler,
      SessionEndedRequestHandler
    )
    .addResponseInterceptors(DynamicEntitiesResponseInterceptor)
    .addErrorHandlers(CustomSkillErrorHandler);

  if (config.alexaSkillId) {
    builder = builder.withSkillId(config.alexaSkillId);
  }

  return builder.create();
}
