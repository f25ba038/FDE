import { buildApp } from './app.js';
import { startScheduler } from './jobs/scheduler.js';

const port = Number(process.env.PORT ?? 3000);
const app = await buildApp({ logger: true });

// 定期処理（テストは buildApp を直接使うので起動しない。DISABLE_SCHEDULER=true でも止められる）
if (process.env.NODE_ENV !== 'test' && process.env.DISABLE_SCHEDULER !== 'true') {
  const scheduler = startScheduler(app.prisma, app.log);
  app.addHook('onClose', async () => scheduler.stop());
}

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
