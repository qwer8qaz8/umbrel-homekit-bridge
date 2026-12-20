import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import {
  DiscoveredHaCandidate,
  HaArea,
  HaDeviceEntry,
  HaEntityRegistryEntry,
  HaEntityState,
} from './types';

export interface HaSnapshot {
  states: Map<string, HaEntityState>;
  areas: Map<string, HaArea>;
  devices: Map<string, HaDeviceEntry>;
  entities: Map<string, HaEntityRegistryEntry>;
}

const DISCOVERY_CANDIDATES = [
  'http://127.0.0.1:8123',
  'http://localhost:8123',
  'http://umbrel.local:8123',
  'http://host.docker.internal:8123',
  'http://home-assistant_server_1:8123',
];

export class HomeAssistantClient extends EventEmitter {
  private url = '';
  private token = '';
  private ws: WebSocket | null = null;
  private msgId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectDelayMs = 2000;
  private stopped = false;

  public connected = false;
  public lastError: string | null = null;

  public readonly snapshot: HaSnapshot = {
    states: new Map(),
    areas: new Map(),
    devices: new Map(),
    entities: new Map(),
  };

  public static async discover(extraUrl?: string): Promise<DiscoveredHaCandidate[]> {
    const urls = Array.from(
      new Set([extraUrl, process.env.HA_URL, ...DISCOVERY_CANDIDATES].filter((u): u is string => Boolean(u && u.trim())))
    ).map((u) => u.replace(/\/+$/, ''));

    const results = await Promise.all(
      urls.map(async (url): Promise<DiscoveredHaCandidate> => {
        const start = Date.now();
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2500);
          const res = await fetch(`${url}/api/`, { signal: controller.signal });
          clearTimeout(timer);
          const latencyMs = Date.now() - start;
          // HA returns 401 when running without auth header, or 200 if auth/trusted
          const reachable = res.status === 200 || res.status === 401;
          return {
            url,
            reachable,
            statusCode: res.status,
            requiresAuth: res.status === 401,
            latencyMs,
          };
        } catch {
          return { url, reachable: false };
        }
      })
    );

    return results;
  }

  public static async testConnection(url: string, token: string): Promise<{ ok: boolean; message?: string; version?: string }> {
    const cleanUrl = url.replace(/\/+$/, '');
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${cleanUrl}/api/config`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 401) {
        return { ok: false, message: 'Invalid Long-Lived Access Token (401 Unauthorized)' };
      }
      if (!res.ok) {
        return { ok: false, message: `Home Assistant returned HTTP ${res.status}` };
      }
      const data: any = await res.json();
      return { ok: true, version: data?.version };
    } catch (err: any) {
      return { ok: false, message: err?.message || 'Unable to reach Home Assistant' };
    }
  }

  public configure(url: string, token: string): void {
    const cleanUrl = url.replace(/\/+$/, '');
    const changed = cleanUrl !== this.url || token !== this.token;
    this.url = cleanUrl;
    this.token = token;
    if (changed && this.url && this.token) {
      this.stopped = false;
      this.reconnectDelayMs = 2000;
      this.connect();
    }
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      try {
        if (this.ws.readyState === WebSocket.OPEN) this.ws.close();
        else this.ws.terminate();
      } catch {}
      this.ws = null;
    }
    this.connected = false;
  }

  public connect(): void {
    if (this.stopped || !this.url || !this.token) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    const wsUrl = this.url.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/api/websocket';
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.on('message', async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'auth_required') {
        ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
        return;
      }

      if (msg.type === 'auth_invalid') {
        this.connected = false;
        this.lastError = msg.message || 'Invalid Home Assistant token';
        this.emit('auth_invalid', this.lastError);
        ws.close();
        return;
      }

      if (msg.type === 'auth_ok') {
        this.connected = true;
        this.lastError = null;
        this.reconnectDelayMs = 2000;
        this.emit('connected');
        try {
          await this.syncAll();
          await this.sendCommand({ type: 'subscribe_events', event_type: 'state_changed' });
        } catch (err: any) {
          this.lastError = err?.message || 'Initial Home Assistant sync failed';
        }
        return;
      }

      if (msg.type === 'event' && msg.event?.event_type === 'state_changed') {
        const newState: HaEntityState | undefined = msg.event?.data?.new_state;
        const entityId: string | undefined = msg.event?.data?.entity_id;
        if (entityId && newState) {
          this.snapshot.states.set(entityId, newState);
          this.emit('state_changed', newState);
        } else if (entityId && !newState) {
          this.snapshot.states.delete(entityId);
          this.emit('state_removed', entityId);
        }
        return;
      }

      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.success) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error?.message || 'Home Assistant WS command failed'));
        }
      }
    });

    ws.on('error', (err) => {
      this.lastError = err.message;
    });

    ws.on('close', () => {
      const wasConnected = this.connected;
      this.connected = false;
      for (const [, p] of this.pending) {
        p.reject(new Error('WebSocket closed'));
      }
      this.pending.clear();
      if (wasConnected) {
        this.emit('disconnected');
      }
      if (!this.stopped) {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 1.5, 30000);
          this.connect();
        }, this.reconnectDelayMs);
      }
    });
  }

  private sendCommand(payload: Record<string, any>): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Home Assistant WebSocket not connected'));
        return;
      }
      const id = this.msgId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, ...payload }));
    });
  }

  public async syncAll(): Promise<void> {
    if (!this.connected) {
      throw new Error('Not connected to Home Assistant');
    }

    const [states, areas, devices, entities] = await Promise.all([
      this.sendCommand({ type: 'get_states' }) as Promise<HaEntityState[]>,
      this.sendCommand({ type: 'config/area_registry/list' }).catch(() => []) as Promise<HaArea[]>,
      this.sendCommand({ type: 'config/device_registry/list' }).catch(() => []) as Promise<HaDeviceEntry[]>,
      this.sendCommand({ type: 'config/entity_registry/list' }).catch(() => []) as Promise<HaEntityRegistryEntry[]>,
    ]);

    this.snapshot.states.clear();
    for (const s of states || []) {
      this.snapshot.states.set(s.entity_id, s);
    }

    this.snapshot.areas.clear();
    for (const a of areas || []) {
      this.snapshot.areas.set(a.area_id, a);
    }

    this.snapshot.devices.clear();
    for (const d of devices || []) {
      this.snapshot.devices.set(d.id, d);
    }

    this.snapshot.entities.clear();
    for (const e of entities || []) {
      this.snapshot.entities.set(e.entity_id, e);
    }

    this.emit('sync', this.snapshot);
  }

  public resolveRoom(entityId: string): { roomId: string | null; roomName: string; manufacturer: string; model: string } {
    const entityEntry = this.snapshot.entities.get(entityId);
    const deviceEntry = entityEntry?.device_id ? this.snapshot.devices.get(entityEntry.device_id) : undefined;
    const areaId = entityEntry?.area_id || deviceEntry?.area_id || null;
    const area = areaId ? this.snapshot.areas.get(areaId) : undefined;

    return {
      roomId: areaId,
      roomName: area?.name || 'Unassigned',
      manufacturer: deviceEntry?.manufacturer || 'Home Assistant',
      model: deviceEntry?.model || entityId.split('.')[0],
    };
  }

  public async callService(domain: string, service: string, serviceData: Record<string, any>): Promise<void> {
    if (!this.url || !this.token) {
      throw new Error('Home Assistant is not configured');
    }
    const res = await fetch(`${this.url}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(serviceData),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HA service ${domain}.${service} failed (${res.status}): ${text}`);
    }
  }

  public async getCameraSnapshot(entityId: string): Promise<Buffer> {
    if (!this.url || !this.token) {
      throw new Error('Home Assistant is not configured');
    }
    const res = await fetch(`${this.url}/api/camera_proxy/${encodeURIComponent(entityId)}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!res.ok) {
      throw new Error(`Camera proxy failed (${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  public getMjpegStreamUrl(entityId: string): string {
    return `${this.url}/api/camera_proxy_stream/${encodeURIComponent(entityId)}`;
  }

  public getToken(): string {
    return this.token;
  }

  public getUrl(): string {
    return this.url;
  }
}
