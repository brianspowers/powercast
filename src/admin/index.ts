import path from 'node:path';
import express, { type Request, type Response } from 'express';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const adminPort = parseInt(process.env.ADMIN_PORT || '3001', 10);
const apiBackendUrl = (process.env.API_BACKEND_URL || 'http://localhost:3000').replace(/\/$/, '');
const adminApiKey = process.env.ADMIN_API_KEY || 'dev-secret-change-in-production';

app.use(express.json());

// Log incoming requests in dev mode
app.use((req, _res, next) => {
  if (process.env.NODE_ENV !== 'production') {
    console.log(`[AdminApp] ${req.method} ${req.originalUrl}`);
  }
  next();
});

/**
 * Universal Proxy Route:
 * Forwards any request from the frontend to the Skill Backend's /api/manage endpoint,
 * injecting the secret ADMIN_API_KEY server-side.
 */
app.all('/api/proxy/*', async (req: Request, res: Response): Promise<void> => {
  const targetSubPath = req.originalUrl.replace(/^\/api\/proxy/, '');
  const targetUrl = `${apiBackendUrl}/api/manage${targetSubPath}`;

  try {
    const fetchOptions: RequestInit = {
      method: req.method,
      headers: {
        'x-api-key': adminApiKey,
        'Content-Type': 'application/json',
      },
    };

    if (['POST', 'PUT', 'PATCH'].includes(req.method) && req.body && Object.keys(req.body).length > 0) {
      fetchOptions.body = JSON.stringify(req.body);
    }

    const apiResponse = await fetch(targetUrl, fetchOptions);
    const contentType = apiResponse.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      const data = await apiResponse.json();
      res.status(apiResponse.status).json(data);
    } else {
      const text = await apiResponse.text();
      res.status(apiResponse.status).send(text);
    }
  } catch (err: any) {
    console.error(`[AdminApp] Failed to proxy request to ${targetUrl}:`, err.message);
    res.status(502).json({
      error: 'BadGateway',
      message: `Failed to connect to Powercast API backend at ${apiBackendUrl}. Make sure the API service is running.`,
      details: err.message,
    });
  }
});

// Serve frontend static files
const publicDir = path.resolve(process.cwd(), 'public');
app.use(express.static(publicDir));

// Fallback to index.html for SPA routes
app.get('*', (_req: Request, res: Response) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.listen(adminPort, () => {
  console.log(`[Powercast Admin Web App] Running on http://localhost:${adminPort}`);
  console.log(`[Powercast Admin Web App] Connected to Backend API at: ${apiBackendUrl}`);
});
