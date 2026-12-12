import { createApplication, logger } from './app.js';
import { parseConfig } from './config.js';

async function start() {
  const config = parseConfig(process.env);
  const runtime = await createApplication(config);
  try {
    await new Promise<void>((resolve, reject) => {
      runtime.server.once('error', reject);
      runtime.server.listen(config.PORT, config.HOST, () => {
        runtime.server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await runtime.close();
    throw error;
  }
  logger.info({ event: 'listening', port: config.PORT });
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 12_000).unref();
    try { await runtime.close(); }
    catch { process.exitCode = 1; }
    finally { clearTimeout(deadline); }
  }
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

start().catch(error => {
  const detail = error instanceof Error && /^(Invalid configuration:|Hosted beta|Development APP_ORIGIN|STATIC_DIR)/.test(error.message)
    ? error.message : undefined;
  logger.error({ event: 'startup_failed', detail });
  process.exitCode = 1;
});
