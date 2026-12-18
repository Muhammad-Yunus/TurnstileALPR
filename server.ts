import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { initDb } from './server/db/index.ts';
import { dbRepo } from './server/db/repo.ts';
import { createApiRouter } from './server/routes/api.ts';
import { wsBroadcaster } from './server/ws/broadcaster.ts';
import { pipelineOrchestrator } from './server/pipelines/orchestrator.ts';
import { imageProcessor } from './server/lib/imageProcessor.ts';
import { logger } from './server/lib/logger.ts';

async function bootstrap() {
  await initDb();
  logger.attachDbSink((entry) => dbRepo.createSystemLog(entry));

  const app = express();
  app.use(express.json({ limit: '12mb' }));
  app.use(express.text({ type: 'application/sdp', limit: '256kb' }));

  app.use('/api', createApiRouter());

  // Global error handler for API routes
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error';
    logger.error('http', `${req.method} ${req.originalUrl} -> ${message}`);
    if (res.headersSent) return;
    res.status(500).json({ error: message });
  });

  const server = http.createServer(app);
  wsBroadcaster.attach(server);
  pipelineOrchestrator.attachBroadcaster((event) => {
    wsBroadcaster.broadcast(event);
  });
  await pipelineOrchestrator.initializeStreams();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    logger.info('bootstrap', `Turnstile ALPR server listening on http://0.0.0.0:${port}`, {
      persist: true,
    });
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('bootstrap', `Received ${signal}; shutting down RTSP, Modbus, worker pool, and HTTP server`);
    pipelineOrchestrator.shutdown();
    wsBroadcaster.shutdown();
    await imageProcessor.shutdown();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[Turnstile ALPR] Fatal startup error:', err);
  process.exit(1);
});
