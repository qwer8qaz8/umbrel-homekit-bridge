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
import { attachUpgradeProxy } from './proxy';
import { createWebServer } from './server';

export const PLATFORM_NAME = 'HomeAssistantAutoBridge';
export const PLUGIN_NAME = 'homebridge-ha-zero';

/**
 * Genuine Homebridge DynamicPlatformPlugin running inside homebridge/docker-homebridge.
 * Proxies port 8581 -> internal Homebridge UI (:8580) with an injected "Home Assistant"
 * tab, /ha-ui + /ha-api/* endpoints, and /mcp on :8581/mcp.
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
    const uiPort = Number(process.env.UI_PORT || 8581);
    const hbUiInternalPort = Number(process.env.HOMEBRIDGE_CONFIG_UI_PORT || 8580);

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

      const app = createWebServer(cfgManager, ha, bridge, {
        proxyTargetPort: hbUiInternalPort,
      });
      const server = app.listen(uiPort, '0.0.0.0', () => {
        this.log.info(`Homebridge UI + Home Assistant tab & /mcp listening on :${uiPort}`);
      });
      attachUpgradeProxy(server, '127.0.0.1', hbUiInternalPort);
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
