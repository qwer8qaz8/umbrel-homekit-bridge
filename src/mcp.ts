import { Request, Response } from 'express';
import { HomeKitAutoBridge } from './bridge';
import { ConfigManager } from './config';
import { HomeAssistantClient } from './ha-client';

interface JsonRpcRequest {
  jsonrpc: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

const MCP_TOOLS = [
  {
    name: 'get_bridge_status',
    description: 'Get HomeKit bridge status, pairing state, HomeKit setup URI, PIN, Home Assistant connection, and counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_devices',
    description: 'List all discovered Home Assistant devices mapped to HomeKit HAP, optionally filtered by room or domain.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Optional room name filter (case-insensitive)' },
        domain: { type: 'string', description: 'Optional HA domain filter (light, switch, climate, lock, sensor, camera, etc.)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'control_device',
    description: 'Control a Home Assistant device via the bridge (e.g. turn_on, turn_off, lock, unlock, set_temperature).',
    inputSchema: {
      type: 'object',
      properties: {
        entity_id: { type: 'string', description: 'Home Assistant entity_id (e.g. light.kitchen)' },
        service: { type: 'string', description: 'Service name (e.g. turn_on, turn_off, toggle, lock, unlock, set_temperature)' },
        data: { type: 'object', description: 'Optional extra service data (e.g. { "brightness_pct": 80 })' },
      },
      required: ['entity_id', 'service'],
      additionalProperties: false,
    },
  },
  {
    name: 'sync_rooms',
    description: 'Refresh Home Assistant areas, devices, and entities and reconcile the HomeKit bridge.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'toggle_entity_exposure',
    description: 'Expose or hide a specific entity or room from Apple HomeKit.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_id: { type: 'string', description: 'Entity ID to expose/hide' },
        room_name: { type: 'string', description: 'Room name to expose/hide' },
        exposed: { type: 'boolean', description: 'true to expose to HomeKit, false to exclude' },
      },
      required: ['exposed'],
      additionalProperties: false,
    },
  },
  {
    name: 'reset_pairing',
    description: 'Reset HomeKit bridge pairing credentials and generate a fresh QR code and PIN.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export function createMcpHandler(
  config: ConfigManager,
  ha: HomeAssistantClient,
  bridge: HomeKitAutoBridge
) {
  return async (req: Request, res: Response): Promise<void> => {
    if (req.method === 'GET') {
      res.json({
        name: 'umbrel-homekit-bridge',
        protocolVersion: '2025-03-26',
        transport: 'streamable-http',
        endpoint: '/mcp',
        tools: MCP_TOOLS.map((t) => t.name),
      });
      return;
    }

    const body = req.body as JsonRpcRequest;
    if (!body || body.jsonrpc !== '2.0' || !body.method) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      });
      return;
    }

    const id = body.id ?? null;

    if (body.method === 'notifications/initialized') {
      res.status(204).end();
      return;
    }

    if (body.method === 'initialize') {
      res.json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'umbrel-homekit-bridge',
            version: '1.0.0',
          },
        },
      });
      return;
    }

    if (body.method === 'tools/list') {
      res.json({
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS },
      });
      return;
    }

    if (body.method === 'tools/call') {
      const name = body.params?.name as string;
      const args = (body.params?.arguments || {}) as Record<string, any>;

      try {
        const result = await executeTool(name, args, config, ha, bridge);
        res.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        });
      } catch (err: any) {
        res.json({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err?.message || 'Tool execution failed' }],
          },
        });
      }
      return;
    }

    res.status(404).json({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${body.method}` },
    });
  };
}

async function executeTool(
  name: string,
  args: Record<string, any>,
  config: ConfigManager,
  ha: HomeAssistantClient,
  bridge: HomeKitAutoBridge
): Promise<any> {
  switch (name) {
    case 'get_bridge_status':
      return bridge.getStatus();

    case 'list_devices': {
      let devices = bridge.getDevices();
      if (args.room) {
        const q = String(args.room).toLowerCase();
        devices = devices.filter((d) => d.roomName.toLowerCase().includes(q));
      }
      if (args.domain) {
        const dom = String(args.domain).toLowerCase();
        devices = devices.filter((d) => d.domain === dom);
      }
      return {
        count: devices.length,
        devices: devices.map((d) => ({
          entityId: d.entityId,
          name: d.name,
          domain: d.domain,
          hapService: d.hapService,
          roomName: d.roomName,
          state: d.state,
          exposed: d.exposed,
        })),
      };
    }

    case 'control_device': {
      const entityId = String(args.entity_id || '');
      const service = String(args.service || '');
      if (!entityId.includes('.')) {
        throw new Error('Invalid entity_id');
      }
      const domain = entityId.split('.')[0];
      const data = { ...(args.data || {}), entity_id: entityId };
      await ha.callService(domain, service, data);
      return { ok: true, entityId, service };
    }

    case 'sync_rooms': {
      await ha.syncAll();
      return { ok: true, rooms: bridge.getRooms(), status: bridge.getStatus() };
    }

    case 'toggle_entity_exposure': {
      const exposed = Boolean(args.exposed);
      const cur = config.get();
      const includedEntities = new Set(cur.includedEntities);
      const excludedEntities = new Set(cur.excludedEntities);
      const excludedRooms = new Set(cur.excludedRooms);

      if (args.entity_id) {
        const id = String(args.entity_id);
        if (exposed) {
          includedEntities.add(id);
          excludedEntities.delete(id);
        } else {
          excludedEntities.add(id);
          includedEntities.delete(id);
        }
      }
      if (args.room_name) {
        if (exposed) excludedRooms.delete(String(args.room_name));
        else excludedRooms.add(String(args.room_name));
      }

      config.update({
        includedEntities: Array.from(includedEntities),
        excludedEntities: Array.from(excludedEntities),
        excludedRooms: Array.from(excludedRooms),
      });
      bridge.reconcileAccessories();
      return { ok: true, status: bridge.getStatus() };
    }

    case 'reset_pairing': {
      await bridge.resetPairing();
      return { ok: true, status: bridge.getStatus() };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}
