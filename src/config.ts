import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BridgeSettings, SupportedDomain } from './types';

export const DEFAULT_DOMAINS: SupportedDomain[] = [
  'light',
  'switch',
  'input_boolean',
  'fan',
  'climate',
  'lock',
  'cover',
  'sensor',
  'binary_sensor',
  'camera',
];

function generateMacUsername(): string {
  const bytes = crypto.randomBytes(5);
  const parts = ['0E', ...Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase())];
  return parts.join(':');
}

function generatePin(): string {
  const a = String(crypto.randomInt(100, 999));
  const b = String(crypto.randomInt(10, 99));
  const c = String(crypto.randomInt(100, 999));
  return `${a}-${b}-${c}`;
}

function generateSetupId(): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

export class ConfigManager {
  public readonly configDir: string;
  public readonly settingsPath: string;
  public readonly homebridgeConfigPath: string;
  private settings: BridgeSettings;

  constructor(configDir = process.env.CONFIG_DIR || path.resolve(process.cwd(), 'config')) {
    this.configDir = configDir;
    this.settingsPath = path.join(configDir, 'settings.json');
    this.homebridgeConfigPath = path.join(configDir, 'config.json');
    fs.mkdirSync(this.configDir, { recursive: true });
    this.settings = this.loadSettings();
    this.syncHomebridgeConfigFile();
  }

  private loadSettings(): BridgeSettings {
    const defaults: BridgeSettings = {
      haUrl: process.env.HA_URL || '',
      haToken: process.env.HA_TOKEN || '',
      bridgeName: process.env.BRIDGE_NAME || 'Umbrel HomeKit',
      bridgeUsername: generateMacUsername(),
      bridgePin: process.env.BRIDGE_PIN || generatePin(),
      bridgePort: Number(process.env.HAP_PORT || 51826),
      setupId: generateSetupId(),
      smartFilter: true,
      includedEntities: [],
      excludedEntities: [],
      excludedRooms: [],
      includeDomains: [...DEFAULT_DOMAINS],
    };

    if (fs.existsSync(this.settingsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
        const merged: BridgeSettings = {
          ...defaults,
          ...parsed,
          haUrl: process.env.HA_URL || parsed.haUrl || defaults.haUrl,
          haToken: process.env.HA_TOKEN || parsed.haToken || defaults.haToken,
          smartFilter: typeof parsed.smartFilter === 'boolean' ? parsed.smartFilter : true,
          includedEntities: Array.isArray(parsed.includedEntities) ? parsed.includedEntities : [],
          excludedEntities: Array.isArray(parsed.excludedEntities) ? parsed.excludedEntities : [],
          excludedRooms: Array.isArray(parsed.excludedRooms) ? parsed.excludedRooms : [],
          includeDomains: Array.isArray(parsed.includeDomains) && parsed.includeDomains.length > 0
            ? parsed.includeDomains
            : [...DEFAULT_DOMAINS],
        };
        return merged;
      } catch {
        // Fall through to defaults if corrupted
      }
    }

    this.writeSettings(defaults);
    return defaults;
  }

  private writeSettings(settings: BridgeSettings): void {
    fs.writeFileSync(this.settingsPath, JSON.stringify(settings, null, 2), 'utf8');
  }

  public get(): BridgeSettings {
    return { ...this.settings };
  }

  public update(patch: Partial<BridgeSettings>): BridgeSettings {
    this.settings = {
      ...this.settings,
      ...patch,
    };
    this.writeSettings(this.settings);
    this.syncHomebridgeConfigFile();
    return this.get();
  }

  public resetPairing(): BridgeSettings {
    // Remove Homebridge persist/accessories cache so Apple Home can re-pair cleanly
    for (const dirName of ['persist', 'accessories']) {
      const target = path.join(this.configDir, dirName);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
    return this.update({
      bridgeUsername: generateMacUsername(),
      bridgePin: generatePin(),
      setupId: generateSetupId(),
    });
  }

  /**
   * Keeps a valid Homebridge config.json in sync so standard Homebridge
   * plugins or advanced user customizations work alongside auto-bridging.
   */
  public syncHomebridgeConfigFile(): void {
    let existing: any = {};
    if (fs.existsSync(this.homebridgeConfigPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(this.homebridgeConfigPath, 'utf8'));
      } catch {
        existing = {};
      }
    }

    const platforms = Array.isArray(existing.platforms) ? existing.platforms : [];
    const hasAutoPlatform = platforms.some((p: any) => p?.platform === 'HomeAssistantAutoBridge');
    const updatedPlatforms = hasAutoPlatform
      ? platforms
      : [{ platform: 'HomeAssistantAutoBridge', name: 'Home Assistant Auto-Bridge' }, ...platforms];

    const merged = {
      ...existing,
      bridge: {
        ...(existing.bridge || {}),
        name: this.settings.bridgeName,
        username: this.settings.bridgeUsername,
        port: this.settings.bridgePort,
        pin: this.settings.bridgePin,
        manufacturer: 'Umbrel HomeKit Bridge',
        model: 'Homebridge Auto-HA',
      },
      accessories: Array.isArray(existing.accessories) ? existing.accessories : [],
      platforms: updatedPlatforms,
    };

    fs.writeFileSync(this.homebridgeConfigPath, JSON.stringify(merged, null, 2), 'utf8');
  }
}
