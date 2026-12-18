import { HomeKitAutoBridge } from './bridge';
import { ConfigManager } from './config';
import { HomeAssistantClient } from './ha-client';
import { createWebServer } from './server';

async function main(): Promise<void> {
  const port = Number(process.env.PORT || 8581);
  const config = new ConfigManager();
  const ha = new HomeAssistantClient();
  const bridge = new HomeKitAutoBridge(config, ha);

  // Auto-discover Home Assistant on startup if URL is not yet configured
  if (!config.get().haUrl) {
    const candidates = await HomeAssistantClient.discover();
    const first = candidates.find((c) => c.reachable);
    if (first) {
      config.update({ haUrl: first.url });
      bridge.log('info', `Auto-discovered Home Assistant at ${first.url}`);
    }
  }

  await bridge.start();

  const app = createWebServer(config, ha, bridge);
  const server = app.listen(port, '0.0.0.0', () => {
    bridge.log('info', `Web Dashboard & /mcp listening on http://0.0.0.0:${port}`);
  });

  const shutdown = async () => {
    bridge.log('info', 'Shutting down gracefully...');
    server.close();
    await bridge.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
