import 'dotenv/config';
import 'reflect-metadata';
import { join } from 'node:path';
import express from 'express';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { AppModule } from './app.module.ts';
import { loadRuntime } from './infrastructure/runtime.ts';
import { AuthModule } from './modules/auth/auth.module.ts';
import { OperationsModule } from './modules/operations/operations.module.ts';
import { ResearchModule } from './modules/research/research.module.ts';
import { StrategyModule } from './modules/strategy/strategy.module.ts';

export async function bootstrap({ host = '0.0.0.0', dist = join(import.meta.dirname, '../dist') } = {}) {
  const runtime = await loadRuntime();
  const http = express();
  // Nest registers this hook after controllers, before its own terminal 404.
  class SiteAdapter extends ExpressAdapter {
    override setNotFoundHandler(...args: Parameters<ExpressAdapter['setNotFoundHandler']>) {
      if (runtime.platform) http.use(runtime.platform.errors);
      http.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }));
      http.use(express.static(dist));
      http.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: dist }));
      return super.setNotFoundHandler(...args);
    }
  }
  const app = await NestFactory.create(AppModule, new SiteAdapter(http), { bodyParser: false, logger: ['error', 'warn'] });
  http.disable('x-powered-by');
  if (runtime.platform) http.use(runtime.platform.requests);
  http.use(express.json({ limit: '512kb' }));
  app.get(AuthModule).mount(http, runtime);
  const daily = await app.get(OperationsModule).mount(http, runtime);
  await app.get(StrategyModule).mount(http);
  await app.get(ResearchModule).mount(http, runtime);
  await app.listen(Number(process.env.PORT || 3001), host);
  daily.start();
  console.log('Market breadth: http://localhost:' + app.getHttpServer().address().port);
  return app;
}
