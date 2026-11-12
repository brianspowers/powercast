import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { config } from '../config.js';

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  // Extract token from Authorization header (Bearer ...), X-API-Key header, or query param
  let token: string | undefined;

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else if (typeof req.headers['x-api-key'] === 'string') {
    token = req.headers['x-api-key'].trim();
  } else if (typeof req.query.api_key === 'string') {
    token = req.query.api_key.trim();
  }

  if (!token) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing API key. Provide via Authorization header (Bearer <key>), X-API-Key header, or ?api_key query parameter.'
    });
    return;
  }

  // Timing-safe comparison to prevent timing attacks
  const expectedKey = config.adminApiKey;
  const tokenBuffer = Buffer.from(token);
  const expectedBuffer = Buffer.from(expectedKey);

  if (
    tokenBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(tokenBuffer, expectedBuffer)
  ) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Invalid API key.'
    });
    return;
  }

  next();
}
