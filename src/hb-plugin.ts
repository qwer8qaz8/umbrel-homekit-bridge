import type {
  API,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
} from 'homebridge';
import { ConfigManager } from './config';
import { HomeAssistantClient } from './ha-client';
import { HomeKitAutoBridge } from './bridge';
import { createWebServer } from './server';

export const PLATFORM_NAME = 'HomeAssistantAutoBridge';
export const PLUGIN_NAME = 'homebridge-ha-zero';

/**
 * Genuine Homebridge DynamicPlatformPlugin that runs inside the official
 * homebridge/docker-homebridge container, auto-discovering Home Assistant,
 * syncing rooms & HAP accessories, and exposing /mcp + HA setup UI on :8582.
 */
export class HomeAssistantAutoBridgePlatform implements DynamicPlatformPlugin {
  private readonly accessories = new Map<string, PlatformAccessory>();

  constructor(
    public readonly log: Logging,
    public readonly config: PlatformConfig,
    public readonly api: API
  ) {
    const storagePath = this.api.user.storagePath();
    const cfgManager = new ConfigManager(storagePath);

    // Sync any URL/token configured in Homebridge UI into settings.json
    const patch: Record<string, any> = {};
    if (typeof config.haUrl === 'string' && config.haUrl.trim()) {
      patch.haUrl = config.haUrl.trim();
    }
    if (typeof config.haToken === 'string' && config.haToken.trim()) {
      patch.haToken = config.haToken.trim();
    }
    if (Object.keys(patch).length > 0) {
      cfgManager.update(patch);
    }

    const ha = new HomeAssistantClient();
    const bridge = new HomeKitAutoBridge(cfgManager, ha);
    const mcpPort = Number(config.mcpPort || process.env.MCP_PORT || 8582);

    this.api.on('didFinishLaunching', async () => {
      if (!cfgManager.get().haUrl) {
        const candidates = await HomeAssistantClient.discover();
        const first = candidates.find((c) => c.reachable);
        if (first) {
          cfgManager.update({ haUrl: first.url });
          this.log.info(`Auto-discovered Home Assistant at ${first.url}`);
        }
      }

      await bridge.start();

      const app = createWebServer(cfgManager, ha, bridge);
      app.listen(mcpPort, '0.0.0.0', () => {
        this.log.info(`HA Auto-Bridge Dashboard & /mcp listening on :${mcpPort}`);
      });
    });

    this.api.on('shutdown', () => {
      ha.stop();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.accessories.set(accessory.UUID, accessory);
  }
}

export default (api: API): void => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, HomeAssistantAutoBridgePlatform);
};
