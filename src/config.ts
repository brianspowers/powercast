import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  
  // Database configuration
  databasePath: path.resolve(process.env.DATABASE_PATH || './data/powercast.db'),

  // Logging configuration
  logLevel: (process.env.LOG_LEVEL || 'debug').toLowerCase() as 'debug' | 'info' | 'warn' | 'error',
  logToFile: process.env.LOG_TO_FILE !== 'false',
  logDir: path.resolve(
    process.env.LOG_DIR || path.join(path.dirname(path.resolve(process.env.DATABASE_PATH || './data/powercast.db')), 'logs')
  ),

  // Access control for management / companion endpoints
  adminApiKey: process.env.ADMIN_API_KEY || 'dev-secret-change-in-production',

  // Alexa verification
  alexaSkillId: process.env.ALEXA_SKILL_ID || undefined,
  alexaVerifySignature: process.env.ALEXA_VERIFY_SIGNATURE === 'true',

  // Automatic feed synchronization interval (in hours)
  feedSyncIntervalHours: Math.max(1, parseInt(process.env.FEED_SYNC_INTERVAL_HOURS || '6', 10)),

  // Configurable profile names (comma-separated, e.g. "Nora,Ruby")
  profileNames: (process.env.PROFILE_NAMES || 'Nora,Ruby')
    .split(',')
    .map(n => n.trim())
    .filter(Boolean),
};
