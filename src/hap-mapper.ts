import { HaEntityState, SupportedDomain } from './types';

export interface HapDescriptor {
  domain: SupportedDomain;
  hapCategory: string;
  hapService: string;
  supportedFeatures: {
    brightness: boolean;
    colorTemp: boolean;
    colorHs: boolean;
  };
}

export const SUPPORTED_DOMAINS = new Set<SupportedDomain>([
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
]);

export function getEntityDomain(entityId: string): string {
  return entityId.split('.')[0] || '';
}

export function isSupportedEntity(state: HaEntityState, includeDomains?: SupportedDomain[]): boolean {
  const domain = getEntityDomain(state.entity_id) as SupportedDomain;
  if (!SUPPORTED_DOMAINS.has(domain)) return false;
  if (includeDomains && !includeDomains.includes(domain)) return false;

  // Only map sensors that have a recognized HomeKit sensor class
  if (domain === 'sensor') {
    const dc = state.attributes?.device_class;
    return dc === 'temperature' || dc === 'humidity' || dc === 'illuminance' || dc === 'battery';
  }
  return true;
}

export function describeHapMapping(state: HaEntityState): HapDescriptor | null {
  const domain = getEntityDomain(state.entity_id) as SupportedDomain;
  if (!SUPPORTED_DOMAINS.has(domain)) return null;

  const attrs = state.attributes || {};
  const modes: string[] = Array.isArray(attrs.supported_color_modes) ? attrs.supported_color_modes : [];

  switch (domain) {
    case 'light': {
      const hasColorHs = modes.some((m) => ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(m));
      const hasColorTemp = modes.includes('color_temp') || typeof attrs.color_temp_kelvin === 'number';
      const hasBrightness =
        hasColorHs || hasColorTemp || modes.includes('brightness') || typeof attrs.brightness === 'number';
      return {
        domain,
        hapCategory: 'LIGHTBULB',
        hapService: 'Lightbulb',
        supportedFeatures: {
          brightness: hasBrightness,
          colorTemp: hasColorTemp,
          colorHs: hasColorHs,
        },
      };
    }
    case 'switch':
    case 'input_boolean': {
      const isOutlet = attrs.device_class === 'outlet';
      return {
        domain,
        hapCategory: isOutlet ? 'OUTLET' : 'SWITCH',
        hapService: isOutlet ? 'Outlet' : 'Switch',
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
    }
    case 'fan':
      return {
        domain,
        hapCategory: 'FAN',
        hapService: 'Fanv2',
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
    case 'climate':
      return {
        domain,
        hapCategory: 'THERMOSTAT',
        hapService: 'Thermostat',
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
    case 'lock':
      return {
        domain,
        hapCategory: 'DOOR_LOCK',
        hapService: 'LockMechanism',
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
    case 'cover': {
      const isGarage = attrs.device_class === 'garage' || attrs.device_class === 'gate';
      return {
        domain,
        hapCategory: isGarage ? 'GARAGE_DOOR_OPENER' : 'WINDOW_COVERING',
        hapService: isGarage ? 'GarageDoorOpener' : 'WindowCovering',
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
    }
    case 'sensor': {
      const dc = attrs.device_class;
      if (dc === 'temperature') {
        return {
          domain,
          hapCategory: 'SENSOR',
          hapService: 'TemperatureSensor',
          supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
        };
      }
      if (dc === 'humidity') {
        return {
          domain,
          hapCategory: 'SENSOR',
          hapService: 'HumiditySensor',
          supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
        };
      }
      if (dc === 'illuminance') {
        return {
          domain,
          hapCategory: 'SENSOR',
          hapService: 'LightSensor',
          supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
        };
      }
      if (dc === 'battery') {
        return {
          domain,
          hapCategory: 'SENSOR',
          hapService: 'Battery',
          supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
        };
      }
      return null;
    }
    case 'binary_sensor': {
      const dc = attrs.device_class;
      let hapService = 'ContactSensor';
      if (dc === 'motion') hapService = 'MotionSensor';
      else if (dc === 'occupancy' || dc === 'presence') hapService = 'OccupancySensor';
      else if (dc === 'smoke') hapService = 'SmokeSensor';
      else if (dc === 'moisture' || dc === 'water') hapService = 'LeakSensor';
      else if (dc === 'carbon_monoxide') hapService = 'CarbonMonoxideSensor';
      return {
        domain,
        hapCategory: 'SENSOR',
        hapService,
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
    }
    case 'camera':
      return {
        domain,
        hapCategory: 'CAMERA',
        hapService: 'CameraRTPStreamManagement',
        supportedFeatures: { brightness: false, colorTemp: false, colorHs: false },
      };
  }
}

export function haBrightnessToPct(brightness: unknown): number {
  const num = Number(brightness);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round((num / 255) * 100)));
}

export function pctToHaBrightness(pct: number): number {
  return Math.max(0, Math.min(255, Math.round((pct / 100) * 255)));
}

export function kelvinToMireds(kelvin: number): number {
  if (!Number.isFinite(kelvin) || kelvin <= 0) return 250;
  return Math.max(140, Math.min(500, Math.round(1_000_000 / kelvin)));
}

export function miredsToKelvin(mireds: number): number {
  if (!Number.isFinite(mireds) || mireds <= 0) return 4000;
  return Math.max(2000, Math.min(6500, Math.round(1_000_000 / mireds)));
}

export function fahrenheitToCelsius(f: number): number {
  return ((f - 32) * 5) / 9;
}

export function celsiusToFahrenheit(c: number): number {
  return (c * 9) / 5 + 32;
}
