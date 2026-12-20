import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import QRCode from 'qrcode';
import { HomeKitAutoBridge } from './bridge';
import { ConfigManager } from './config';
import { HomeAssistantClient } from './ha-client';
import { createMcpHandler } from './mcp';
import { createHomebridgeProxyMiddleware } from './proxy';

export interface WebServerOptions {
  proxyTargetPort?: number;
}

export function createWebServer(
  config: ConfigManager,
  ha: HomeAssistantClient,
  bridge: HomeKitAutoBridge,
  options: WebServerOptions = {}
) {
  const app = express();
  const jsonParser = express.json({ limit: '1mb' });

  const candidateDirs = [
    path.resolve(process.cwd(), 'public'),
    path.resolve(__dirname, '..', '..', 'public'),
    path.resolve(__dirname, '..', 'public'),
  ];
  const publicDir = candidateDirs.find((d) => fs.existsSync(path.join(d, 'index.html'))) || candidateDirs[0];

  app.get('/ha-ui', (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.get('/ha-api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/ha-api/status', (_req, res) => {
    res.json({
      ...bridge.getStatus(),
      smartFilter: config.get().smartFilter,
    });
  });

  app.post('/ha-api/smart-filter', jsonParser, (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    config.update({ smartFilter: enabled });
    bridge.reconcileAccessories();
    res.json({ ok: true, smartFilter: enabled, status: bridge.getStatus() });
  });

  app.get('/ha-api/discover', async (_req, res) => {
    const cfg = config.get();
    const candidates = await HomeAssistantClient.discover(cfg.haUrl || undefined);
    res.json({ candidates });
  });

  app.post('/ha-api/connect', jsonParser, async (req, res) => {
    const url = String(req.body?.url || '').trim().replace(/\/+$/, '');
    const token = String(req.body?.token || '').trim();
    if (!url || !token) {
      res.status(400).json({ ok: false, message: 'Both Home Assistant URL and Long-Lived Access Token are required.' });
      return;
    }

    const check = await HomeAssistantClient.testConnection(url, token);
    if (!check.ok) {
      res.status(400).json(check);
      return;
    }

    config.update({ haUrl: url, haToken: token });
    ha.configure(url, token);
    res.json({ ok: true, version: check.version });
  });

  app.get('/ha-api/devices', (_req, res) => {
    res.json({ devices: bridge.getDevices() });
  });

  app.get('/ha-api/rooms', (_req, res) => {
    res.json({ rooms: bridge.getRooms() });
  });

  app.post('/ha-api/sync-rooms', async (_req, res) => {
    try {
      await ha.syncAll();
      res.json({ ok: true, rooms: bridge.getRooms(), status: bridge.getStatus() });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || 'Sync failed' });
    }
  });

  app.post('/ha-api/exposure', jsonParser, (req, res) => {
    const { entityId, roomName, exposed } = req.body || {};
    const cur = config.get();
    const includedEntities = new Set(cur.includedEntities);
    const excludedEntities = new Set(cur.excludedEntities);
    const excludedRooms = new Set(cur.excludedRooms);

    if (entityId) {
      const id = String(entityId);
      if (exposed) {
        includedEntities.add(id);
        excludedEntities.delete(id);
      } else {
        excludedEntities.add(id);
        includedEntities.delete(id);
      }
    }
    if (roomName) {
      if (exposed) excludedRooms.delete(String(roomName));
      else excludedRooms.add(String(roomName));
    }

    config.update({
      includedEntities: Array.from(includedEntities),
      excludedEntities: Array.from(excludedEntities),
      excludedRooms: Array.from(excludedRooms),
    });
    bridge.reconcileAccessories();
    res.json({ ok: true, status: bridge.getStatus() });
  });

  app.post('/ha-api/control', jsonParser, async (req, res) => {
    const entityId = String(req.body?.entityId || '');
    const service = String(req.body?.service || '');
    const data = (req.body?.data || {}) as Record<string, any>;
    if (!entityId.includes('.') || !service) {
      res.status(400).json({ ok: false, message: 'entityId and service are required' });
      return;
    }
    try {
      const domain = entityId.split('.')[0];
      await ha.callService(domain, service, { ...data, entity_id: entityId });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || 'Control failed' });
    }
  });

  app.get('/ha-api/qr', async (_req, res) => {
    const status = bridge.getStatus();
    if (!status.setupUri) {
      res.status(404).send('Setup URI unavailable');
      return;
    }
    const svg = await QRCode.toString(status.setupUri, {
      type: 'svg',
      margin: 1,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' },
    });
    res.type('image/svg+xml').send(svg);
  });

  app.post('/ha-api/reset-pairing', async (_req, res) => {
    await bridge.resetPairing();
    res.json({ ok: true, status: bridge.getStatus() });
  });

  app.get('/ha-api/logs', (_req, res) => {
    res.json({ logs: bridge.getLogs() });
  });

  const mcpHandler = createMcpHandler(config, ha, bridge);
  app.all('/mcp', jsonParser, mcpHandler);

  if (options.proxyTargetPort) {
    app.use(createHomebridgeProxyMiddleware('127.0.0.1', options.proxyTargetPort));
  } else {
    app.use(express.static(publicDir));
    app.get('/', (_req, res) => {
      res.sendFile(path.join(publicDir, 'index.html'));
    });
  }

  return app;
}
