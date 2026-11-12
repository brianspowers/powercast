import express, { Router, type Request, type Response } from 'express';
import { createAlexaSkill } from '../alexa/skill.js';
import { config } from '../config.js';
import { SkillRequestSignatureVerifier, TimestampVerifier } from 'ask-sdk-express-adapter/dist/verifier/index.js';

export function createAlexaRouter(): Router {
  const router = Router();
  const skill = createAlexaSkill();

  // Parse raw text for signature verification and JSON parsing using Express built-in parser
  router.use(express.text({ type: '*/*' }));

  router.post('/', async (req: Request, res: Response) => {
    const rawBody = req.body;
    console.log(`[Alexa Webhook] Incoming request from ${req.ip} (Length: ${typeof rawBody === 'string' ? rawBody.length : 'unknown'})`);

    try {
      // 1. Signature & timestamp verification if enabled
      if (config.alexaVerifySignature) {
        const verifiers = [new SkillRequestSignatureVerifier(), new TimestampVerifier()];
        await Promise.all(verifiers.map(v => v.verify(rawBody, req.headers as any)));
      }

      // 2. Parse request payload
      const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
      const reqType = payload?.request?.type;
      const intentName = payload?.request?.intent?.name;
      console.log(`[Alexa Webhook] Dispatching: ${reqType}${intentName ? ' -> ' + intentName : ''}`);

      // 3. Invoke ASK skill handlers
      const responseEnvelope = await skill.invoke(payload);
      const speech = responseEnvelope?.response?.outputSpeech as any;
      const text = speech?.ssml || speech?.text || 'No speech';
      console.log(`[Alexa Webhook] Responding 200 OK: ${text.replace(/<[^>]+>/g, '').trim()}`);

      res.json(responseEnvelope);
    } catch (err: any) {
      console.error('[Alexa Webhook Error]:', err);
      res.status(500).send(`Alexa Handler Error: ${err.message}`);
    }
  });

  return router;
}
