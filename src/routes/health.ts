import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db/index.js';

export function createHealthRouter(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const check = db.prepare('SELECT 1 as alive').get() as { alive: number };

      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime_seconds: Math.floor(process.uptime()),
        database: check.alive === 1 ? 'connected' : 'unhealthy',
      });
    } catch (err: any) {
      res.status(500).json({
        status: 'unhealthy',
        error: err.message,
      });
    }
  });

  return router;
}
