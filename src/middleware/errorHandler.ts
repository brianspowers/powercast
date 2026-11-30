import type { Request, Response, NextFunction } from 'express';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ErrorHandler');

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  log.error(`Unhandled server error on ${req.method} ${req.originalUrl}: ${err?.message || err}`, {
    stack: err?.stack,
  });

  const status = err.status || err.statusCode || 500;
  const message = err.message || 'Internal server error';

  res.status(status).json({
    error: 'InternalServerError',
    message,
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack }),
  });
}
