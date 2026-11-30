import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { getDatabase, closeDatabase } from './db/index.js';
import { createAlexaRouter } from './routes/alexa.js';
import { createManagementRouter } from './routes/management.js';
import { createHealthRouter } from './routes/health.js';
import { errorHandler } from './middleware/errorHandler.js';
import { startFeedSyncScheduler, stopFeedSyncScheduler } from './services/feedScheduler.js';
import { createLogger, getLogFilePath } from './utils/logger.js';

const log = createLogger('Powercast');

const app = express();

// Initialize database schema
getDatabase();

// Enable Cross-Origin Resource Sharing for companion web / mobile frontends
app.use(cors());

// Request logger
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    log.info(`${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - start}ms)`);
  });
  next();
});

// Public health check route
app.use('/health', createHealthRouter());

// Alexa skill endpoint
// NOTE: Mount /api/alexa BEFORE express.json() because ask-sdk-express-adapter
// needs raw stream access to verify Amazon's cryptographic request signature headers.
app.use('/api/alexa', createAlexaRouter());

// JSON and URL-encoded body parsers for management and companion API
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Secured management / companion API routes
app.use('/api/manage', createManagementRouter());

// Catch-all 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'NotFound', message: 'Endpoint not found' });
});

// Central error handler
app.use(errorHandler);

// Start server
const server = app.listen(config.port, () => {
  log.info(`Server listening on port ${config.port}`, {
    env: config.nodeEnv,
    logLevel: config.logLevel,
    logToFile: config.logToFile,
    logFile: config.logToFile ? getLogFilePath() : null,
  });
  log.info(`Health endpoint: http://localhost:${config.port}/health`);
  log.info(`Alexa webhook:   http://localhost:${config.port}/api/alexa`);
  log.info(`Management API:  http://localhost:${config.port}/api/manage`);

  // Start background automatic feed sync scheduler
  startFeedSyncScheduler();
});

// Graceful shutdown
function shutdown(signal: string) {
  log.info(`Received ${signal}, closing server and database...`);
  stopFeedSyncScheduler();
  server.close(() => {
    closeDatabase();
    log.info('Shutdown complete.');
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
