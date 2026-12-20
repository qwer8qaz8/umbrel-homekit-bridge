export type SupportedDomain =
  | 'light'
  | 'switch'
  | 'input_boolean'
  | 'fan'
  | 'climate'
  | 'lock'
  | 'cover'
  | 'sensor'
  | 'binary_sensor'
  | 'camera';

export interface HaEntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, any>;
  last_changed?: string;
  last_updated?: string;
}

export interface HaArea {
  area_id: string;
  name: string;
  picture?: string | null;
}

export interface HaDeviceEntry {
  id: string;
  area_id: string | null;
  name: string | null;
  name_by_user: string | null;
  manufacturer?: string | null;
  model?: string | null;
  sw_version?: string | null;
}

export interface HaEntityRegistryEntry {
  entity_id: string;
  device_id: string | null;
  area_id: string | null;
  name: string | null;
  disabled_by: string | null;
  hidden_by?: string | null;
  entity_category?: 'config' | 'diagnostic' | null;
}

export interface MappedDevice {
  entityId: string;
  domain: SupportedDomain;
  name: string;
  hapCategory: string;
  hapService: string;
  roomId: string | null;
  roomName: string;
  manufacturer: string;
  model: string;
  exposed: boolean;
  filteredByDefault: boolean;
  filterReason: string | null;
  state: string;
  attributes: Record<string, any>;
}

export interface BridgeSettings {
  haUrl: string;
  haToken: string;
  bridgeName: string;
  bridgeUsername: string;
  bridgePin: string;
  bridgePort: number;
  setupId: string;
  smartFilter: boolean;
  includedEntities: string[];
  excludedEntities: string[];
  excludedRooms: string[];
  includeDomains: SupportedDomain[];
}

export interface DiscoveredHaCandidate {
  url: string;
  reachable: boolean;
  statusCode?: number;
  requiresAuth?: boolean;
  version?: string;
  latencyMs?: number;
}

export interface BridgeStatus {
  bridgeName: string;
  bridgeUsername: string;
  bridgePin: string;
  bridgePort: number;
  setupUri: string | null;
  paired: boolean;
  haConnected: boolean;
  haUrl: string;
  haHasToken: boolean;
  deviceCount: number;
  exposedCount: number;
  roomCount: number;
  homebridgeVersion: string;
  uptimeSeconds: number;
}
