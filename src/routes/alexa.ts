import express, { Router, type Request, type Response } from 'express';
import { createAlexaSkill } from '../alexa/skill.js';
import { config } from '../config.js';
import { SkillRequestSignatureVerifier, TimestampVerifier } from 'ask-sdk-express-adapter/dist/verifier/index.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('AlexaWebhook');

function summarizeSlots(slots: Record<string, any> | undefined): Record<string, unknown> | undefined {
  if (!slots) return undefined;
  const summary: Record<string, unknown> = {};
  for (const [key, slot] of Object.entries(slots)) {
    const resolutions = slot?.resolutions?.resolutionsPerAuthority?.map((r: any) => ({
      status: r?.status?.code,
      values: r?.values?.map((v: any) => ({ id: v?.value?.id, name: v?.value?.name })),
    }));
    summary[key] = {
      value: slot?.value,
      ...(resolutions?.length ? { resolutions } : {}),
    };
  }
  return summary;
}

export function createAlexaRouter(): Router {
  const router = Router();
  const skill = createAlexaSkill();

  // Parse raw text for signature verification and JSON parsing using Express built-in parser
  router.use(express.text({ type: '*/*' }));

  router.post('/', async (req: Request, res: Response) => {
    const startMs = Date.now();
    const rawBody = req.body;
    const bodyLen = typeof rawBody === 'string' ? rawBody.length : 'unknown';

    try {
      // 1. Signature & timestamp verification if enabled
      if (config.alexaVerifySignature) {
        const verifiers = [new SkillRequestSignatureVerifier(), new TimestampVerifier()];
        await Promise.all(verifiers.map(v => v.verify(rawBody, req.headers as any)));
      }

      // 2. Parse request payload
      const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
      const reqType = payload?.request?.type;
      const requestId = payload?.request?.requestId;
      const intentName = payload?.request?.intent?.name;
      const deviceId = payload?.context?.System?.device?.deviceId;
      const userId = payload?.context?.System?.user?.userId;
      const sessionId = payload?.session?.sessionId;
      const isNewSession = payload?.session?.new;
      const sessionAttrs = payload?.session?.attributes;
      const audioPlayer = payload?.context?.AudioPlayer;
      const slots = summarizeSlots(payload?.request?.intent?.slots);

      log.info(`Incoming ${reqType}${intentName ? ' -> ' + intentName : ''}`, {
        ip: req.ip,
        bodyLen,
        requestId,
        deviceId: deviceId || null,
        userId: userId ? `${userId.slice(0, 24)}...` : null,
        sessionId: sessionId || null,
        isNewSession: isNewSession ?? null,
        ...(sessionAttrs && Object.keys(sessionAttrs).length ? { sessionAttrs } : {}),
        ...(slots && Object.keys(slots).length ? { slots } : {}),
        ...(audioPlayer ? {
          audioPlayer: {
            playerActivity: audioPlayer.playerActivity,
            token: audioPlayer.token,
            offsetMs: audioPlayer.offsetInMilliseconds,
          },
        } : {}),
      });

      // 3. Invoke ASK skill handlers
      const responseEnvelope = await skill.invoke(payload);
      const speech = responseEnvelope?.response?.outputSpeech as any;
      const text = (speech?.ssml || speech?.text || '').replace(/<[^>]+>/g, '').trim();
      const directives = (responseEnvelope?.response?.directives || []).map((d: any) => ({
        type: d.type,
        playBehavior: d.playBehavior,
        token: d.audioItem?.stream?.token,
        offsetMs: d.audioItem?.stream?.offsetInMilliseconds,
      }));

      log.info(`Responded 200 OK (${Date.now() - startMs}ms)`, {
        requestId,
        speech: text || null,
        shouldEndSession: responseEnvelope?.response?.shouldEndSession,
        ...(directives.length ? { directives } : {}),
        ...(responseEnvelope?.sessionAttributes && Object.keys(responseEnvelope.sessionAttributes).length
          ? { outSessionAttrs: responseEnvelope.sessionAttributes }
          : {}),
      });

      res.json(responseEnvelope);
    } catch (err: any) {
      log.error(`Alexa Webhook Error (${Date.now() - startMs}ms): ${err?.message || err}`, {
        ip: req.ip,
        bodyLen,
        stack: err?.stack,
      });
      res.status(500).send(`Alexa Handler Error: ${err.message}`);
    }
  });

  return router;
}
