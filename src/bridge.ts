import { spawn } from 'node:child_process';
import path from 'node:path';
import * as hap from 'hap-nodejs';
import { ConfigManager } from './config';
import { HomeAssistantClient } from './ha-client';
import {
  describeHapMapping,
  evaluateSmartFilter,
  fahrenheitToCelsius,
  haBrightnessToPct,
  isSupportedEntity,
  kelvinToMireds,
  miredsToKelvin,
  pctToHaBrightness,
} from './hap-mapper';
import { BridgeStatus, HaEntityState, MappedDevice } from './types';

// Read homebridge version for status reporting
let HOMEBRIDGE_VERSION = '1.11.4';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  HOMEBRIDGE_VERSION = require('homebridge/package.json').version || HOMEBRIDGE_VERSION;
} catch {
  // fallback
}

export interface LogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export class HomeKitAutoBridge {
  private bridge: hap.Bridge | null = null;
  private accessories = new Map<string, hap.Accessory>();
  private logs: LogEntry[] = [];
  private startedAt = Date.now();

  constructor(
    private readonly config: ConfigManager,
    private readonly ha: HomeAssistantClient
  ) {
    hap.HAPStorage.setCustomStoragePath(path.join(this.config.configDir, 'persist'));

    this.ha.on('connected', () => {
      this.log('info', `Connected to Home Assistant at ${this.ha.getUrl()}`);
    });
    this.ha.on('disconnected', () => {
      this.log('warn', 'Disconnected from Home Assistant; reconnecting...');
    });
    this.ha.on('auth_invalid', (msg: string) => {
      this.log('error', `Home Assistant authentication failed: ${msg}`);
    });
    this.ha.on('sync', () => {
      this.reconcileAccessories();
    });
    this.ha.on('state_changed', (state: HaEntityState) => {
      this.updateAccessoryState(state);
    });
    this.ha.on('state_removed', (entityId: string) => {
      this.removeAccessory(entityId);
    });
  }

  public log(level: 'info' | 'warn' | 'error', message: string): void {
    const entry: LogEntry = { ts: new Date().toISOString(), level, message };
    this.logs.unshift(entry);
    if (this.logs.length > 200) {
      this.logs.length = 200;
    }
    const prefix = `[HomeKitBridge:${level.toUpperCase()}]`;
    if (level === 'error') console.error(prefix, message);
    else if (level === 'warn') console.warn(prefix, message);
    else console.log(prefix, message);
  }

  public getLogs(): LogEntry[] {
    return this.logs;
  }

  public async start(): Promise<void> {
    await this.publishBridge();
    const cfg = this.config.get();
    if (cfg.haUrl && cfg.haToken) {
      this.ha.configure(cfg.haUrl, cfg.haToken);
    } else {
      this.log('info', 'Waiting for Home Assistant connection in Dashboard.');
    }
  }

  public async stop(): Promise<void> {
    this.ha.stop();
    if (this.bridge) {
      await this.bridge.unpublish();
      this.bridge = null;
    }
    this.accessories.clear();
  }

  private async publishBridge(): Promise<void> {
    if (this.bridge) {
      await this.bridge.unpublish();
      this.bridge = null;
      this.accessories.clear();
    }

    const cfg = this.config.get();
    const bridgeUuid = hap.uuid.generate(`umbrel-homekit-bridge:${cfg.bridgeUsername}`);
    const bridge = new hap.Bridge(cfg.bridgeName, bridgeUuid);

    bridge
      .getService(hap.Service.AccessoryInformation)!
      .setCharacteristic(hap.Characteristic.Manufacturer, 'Umbrel HomeKit Bridge')
      .setCharacteristic(hap.Characteristic.Model, `Homebridge ${HOMEBRIDGE_VERSION}`)
      .setCharacteristic(hap.Characteristic.SerialNumber, cfg.bridgeUsername);

    await bridge.publish({
      username: cfg.bridgeUsername,
      port: cfg.bridgePort,
      pincode: cfg.bridgePin,
      category: hap.Categories.BRIDGE,
      setupID: cfg.setupId,
      advertiser: hap.MDNSAdvertiser.CIAO,
    });

    this.bridge = bridge;
    this.log('info', `HAP Bridge published as "${cfg.bridgeName}" on port ${cfg.bridgePort} (PIN: ${cfg.bridgePin})`);
    this.reconcileAccessories();
  }

  public async resetPairing(): Promise<void> {
    this.log('warn', 'Resetting HomeKit pairing credentials...');
    this.config.resetPairing();
    await this.publishBridge();
  }

  public getStatus(): BridgeStatus {
    const cfg = this.config.get();
    const devices = this.getDevices();
    const rooms = new Set(devices.map((d) => d.roomName));
    const setupUri = this.bridge ? this.bridge.setupURI() : null;
    const paired = Boolean((this.bridge as any)?._accessoryInfo?.paired?.());

    return {
      bridgeName: cfg.bridgeName,
      bridgeUsername: cfg.bridgeUsername,
      bridgePin: cfg.bridgePin,
      bridgePort: cfg.bridgePort,
      setupUri,
      paired,
      haConnected: this.ha.connected,
      haUrl: cfg.haUrl,
      haHasToken: Boolean(cfg.haToken),
      deviceCount: devices.length,
      exposedCount: devices.filter((d) => d.exposed).length,
      roomCount: rooms.size,
      homebridgeVersion: HOMEBRIDGE_VERSION,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }

  public getDevices(): MappedDevice[] {
    const cfg = this.config.get();
    const includedEntities = new Set(cfg.includedEntities);
    const excludedEntities = new Set(cfg.excludedEntities);
    const excludedRooms = new Set(cfg.excludedRooms);
    const out: MappedDevice[] = [];

    for (const state of this.ha.snapshot.states.values()) {
      if (!isSupportedEntity(state, cfg.includeDomains)) continue;
      const desc = describeHapMapping(state);
      if (!desc) continue;

      const room = this.ha.resolveRoom(state.entity_id);
      const reg = this.ha.snapshot.entities.get(state.entity_id);
      const smart = evaluateSmartFilter(state, reg);
      const name = String(state.attributes?.friendly_name || state.entity_id);

      const roomExcluded = Boolean((room.roomId && excludedRooms.has(room.roomId)) || excludedRooms.has(room.roomName));
      let exposed: boolean;
      if (excludedEntities.has(state.entity_id) || roomExcluded) {
        exposed = false;
      } else if (includedEntities.has(state.entity_id)) {
        exposed = true;
      } else if (cfg.smartFilter && smart.filtered) {
        exposed = false;
      } else {
        exposed = true;
      }

      out.push({
        entityId: state.entity_id,
        domain: desc.domain,
        name,
        hapCategory: desc.hapCategory,
        hapService: desc.hapService,
        roomId: room.roomId,
        roomName: room.roomName,
        manufacturer: room.manufacturer,
        model: room.model,
        exposed,
        filteredByDefault: smart.filtered,
        filterReason: smart.reason,
        state: state.state,
        attributes: state.attributes || {},
      });
    }

    return out.sort((a, b) => a.roomName.localeCompare(b.roomName) || a.name.localeCompare(b.name));
  }

  public getRooms(): Array<{ roomId: string | null; roomName: string; total: number; exposed: number; excluded: boolean }> {
    const cfg = this.config.get();
    const excludedRooms = new Set(cfg.excludedRooms);
    const map = new Map<string, { roomId: string | null; roomName: string; total: number; exposed: number }>();

    for (const d of this.getDevices()) {
      const key = d.roomId || d.roomName;
      const existing = map.get(key) || { roomId: d.roomId, roomName: d.roomName, total: 0, exposed: 0 };
      existing.total += 1;
      if (d.exposed) existing.exposed += 1;
      map.set(key, existing);
    }

    return Array.from(map.values())
      .map((r) => ({
        ...r,
        excluded: Boolean((r.roomId && excludedRooms.has(r.roomId)) || excludedRooms.has(r.roomName)),
      }))
      .sort((a, b) => a.roomName.localeCompare(b.roomName));
  }

  public reconcileAccessories(): void {
    if (!this.bridge) return;
    const devices = this.getDevices();
    const wantedIds = new Set(devices.filter((d) => d.exposed).map((d) => d.entityId));

    // Remove accessories no longer exposed
    for (const existingId of Array.from(this.accessories.keys())) {
      if (!wantedIds.has(existingId)) {
        this.removeAccessory(existingId);
      }
    }

    // Add or update exposed accessories
    const toAdd: hap.Accessory[] = [];
    for (const dev of devices) {
      if (!dev.exposed) continue;
      if (!this.accessories.has(dev.entityId)) {
        const acc = this.buildAccessory(dev);
        if (acc) {
          this.accessories.set(dev.entityId, acc as any);
          toAdd.push(acc);
        }
      }
      const state = this.ha.snapshot.states.get(dev.entityId);
      if (state) {
        this.updateAccessoryState(state);
      }
    }

    if (toAdd.length > 0) {
      this.bridge.addBridgedAccessories(toAdd);
      this.log('info', `Added ${toAdd.length} Home Assistant accessories to HomeKit bridge`);
    }
  }

  private removeAccessory(entityId: string): void {
    const acc = this.accessories.get(entityId);
    if (!acc || !this.bridge) return;
    try {
      this.bridge.removeBridgedAccessory(acc as any);
    } catch {
      // ignore if already removed
    }
    this.accessories.delete(entityId);
  }

  private buildAccessory(dev: MappedDevice): hap.Accessory | null {
    const state = this.ha.snapshot.states.get(dev.entityId);
    if (!state) return null;
    const desc = describeHapMapping(state);
    if (!desc) return null;

    const accUuid = hap.uuid.generate(`ha-entity:${dev.entityId}`);
    const displayName = dev.roomName !== 'Unassigned' ? `${dev.roomName} ${dev.name}` : dev.name;
    const accessory = new hap.Accessory(displayName.slice(0, 64), accUuid);

    accessory
      .getService(hap.Service.AccessoryInformation)!
      .setCharacteristic(hap.Characteristic.Manufacturer, dev.manufacturer)
      .setCharacteristic(hap.Characteristic.Model, dev.model)
      .setCharacteristic(hap.Characteristic.SerialNumber, dev.entityId);

    const { Service, Characteristic } = hap;

    switch (dev.domain) {
      case 'light': {
        const svc = accessory.addService(Service.Lightbulb, dev.name);
        svc.getCharacteristic(Characteristic.On).onSet(async (val) => {
          await this.ha.callService('light', val ? 'turn_on' : 'turn_off', { entity_id: dev.entityId });
        });
        if (desc.supportedFeatures.brightness) {
          svc.getCharacteristic(Characteristic.Brightness).onSet(async (val) => {
            const pct = Number(val);
            if (pct <= 0) {
              await this.ha.callService('light', 'turn_off', { entity_id: dev.entityId });
            } else {
              await this.ha.callService('light', 'turn_on', {
                entity_id: dev.entityId,
                brightness: pctToHaBrightness(pct),
              });
            }
          });
        }
        if (desc.supportedFeatures.colorTemp) {
          svc.getCharacteristic(Characteristic.ColorTemperature).onSet(async (val) => {
            await this.ha.callService('light', 'turn_on', {
              entity_id: dev.entityId,
              color_temp_kelvin: miredsToKelvin(Number(val)),
            });
          });
        }
        if (desc.supportedFeatures.colorHs) {
          let pendingHue: number | null = null;
          let pendingSat: number | null = null;
          const flushHs = async () => {
            if (pendingHue === null && pendingSat === null) return;
            const current = this.ha.snapshot.states.get(dev.entityId)?.attributes?.hs_color || [0, 100];
            const h = pendingHue ?? current[0] ?? 0;
            const s = pendingSat ?? current[1] ?? 100;
            pendingHue = null;
            pendingSat = null;
            await this.ha.callService('light', 'turn_on', {
              entity_id: dev.entityId,
              hs_color: [h, s],
            });
          };
          svc.getCharacteristic(Characteristic.Hue).onSet(async (val) => {
            pendingHue = Number(val);
            await flushHs();
          });
          svc.getCharacteristic(Characteristic.Saturation).onSet(async (val) => {
            pendingSat = Number(val);
            await flushHs();
          });
        }
        break;
      }

      case 'switch':
      case 'input_boolean': {
        const isOutlet = desc.hapService === 'Outlet';
        const svc = accessory.addService(isOutlet ? Service.Outlet : Service.Switch, dev.name);
        svc.getCharacteristic(Characteristic.On).onSet(async (val) => {
          await this.ha.callService(dev.domain, val ? 'turn_on' : 'turn_off', { entity_id: dev.entityId });
        });
        break;
      }

      case 'fan': {
        const svc = accessory.addService(Service.Fanv2, dev.name);
        svc.getCharacteristic(Characteristic.Active).onSet(async (val) => {
          await this.ha.callService('fan', val ? 'turn_on' : 'turn_off', { entity_id: dev.entityId });
        });
        svc.getCharacteristic(Characteristic.RotationSpeed).onSet(async (val) => {
          const pct = Number(val);
          if (pct <= 0) {
            await this.ha.callService('fan', 'turn_off', { entity_id: dev.entityId });
          } else {
            await this.ha.callService('fan', 'set_percentage', { entity_id: dev.entityId, percentage: pct });
          }
        });
        break;
      }

      case 'climate': {
        const svc = accessory.addService(Service.Thermostat, dev.name);
        svc.getCharacteristic(Characteristic.TargetHeatingCoolingState).onSet(async (val) => {
          const modeMap: Record<number, string> = {
            0: 'off',
            1: 'heat',
            2: 'cool',
            3: 'auto',
          };
          await this.ha.callService('climate', 'set_hvac_mode', {
            entity_id: dev.entityId,
            hvac_mode: modeMap[Number(val)] || 'auto',
          });
        });
        svc.getCharacteristic(Characteristic.TargetTemperature).onSet(async (val) => {
          await this.ha.callService('climate', 'set_temperature', {
            entity_id: dev.entityId,
            temperature: Number(val),
          });
        });
        break;
      }

      case 'lock': {
        const svc = accessory.addService(Service.LockMechanism, dev.name);
        svc.getCharacteristic(Characteristic.LockTargetState).onSet(async (val) => {
          const secured = Number(val) === Characteristic.LockTargetState.SECURED;
          await this.ha.callService('lock', secured ? 'lock' : 'unlock', { entity_id: dev.entityId });
        });
        break;
      }

      case 'cover': {
        if (desc.hapService === 'GarageDoorOpener') {
          const svc = accessory.addService(Service.GarageDoorOpener, dev.name);
          svc.getCharacteristic(Characteristic.TargetDoorState).onSet(async (val) => {
            const open = Number(val) === Characteristic.TargetDoorState.OPEN;
            await this.ha.callService('cover', open ? 'open_cover' : 'close_cover', { entity_id: dev.entityId });
          });
        } else {
          const svc = accessory.addService(Service.WindowCovering, dev.name);
          svc.getCharacteristic(Characteristic.TargetPosition).onSet(async (val) => {
            await this.ha.callService('cover', 'set_cover_position', {
              entity_id: dev.entityId,
              position: Number(val),
            });
          });
        }
        break;
      }

      case 'sensor': {
        if (desc.hapService === 'TemperatureSensor') accessory.addService(Service.TemperatureSensor, dev.name);
        else if (desc.hapService === 'HumiditySensor') accessory.addService(Service.HumiditySensor, dev.name);
        else if (desc.hapService === 'LightSensor') accessory.addService(Service.LightSensor, dev.name);
        else if (desc.hapService === 'Battery') accessory.addService(Service.Battery, dev.name);
        break;
      }

      case 'binary_sensor': {
        if (desc.hapService === 'MotionSensor') accessory.addService(Service.MotionSensor, dev.name);
        else if (desc.hapService === 'OccupancySensor') accessory.addService(Service.OccupancySensor, dev.name);
        else if (desc.hapService === 'SmokeSensor') accessory.addService(Service.SmokeSensor, dev.name);
        else if (desc.hapService === 'LeakSensor') accessory.addService(Service.LeakSensor, dev.name);
        else if (desc.hapService === 'CarbonMonoxideSensor') accessory.addService(Service.CarbonMonoxideSensor, dev.name);
        else accessory.addService(Service.ContactSensor, dev.name);
        break;
      }

      case 'camera': {
        this.configureCameraAccessory(accessory, dev.entityId);
        break;
      }
    }

    return accessory;
  }

  private configureCameraAccessory(accessory: hap.Accessory, entityId: string): void {
    const activeStreams = new Map<string, ReturnType<typeof spawn>>();
    const pendingSessions = new Map<string, { address: string; videoPort: number; srtpKey: Buffer; srtpSalt: Buffer }>();

    const controller = new hap.CameraController({
      cameraStreamCount: 2,
      delegate: {
        handleSnapshotRequest: async (_req, callback) => {
          try {
            const buf = await this.ha.getCameraSnapshot(entityId);
            callback(undefined, buf);
          } catch (err: any) {
            callback(err);
          }
        },
        prepareStream: (req, callback) => {
          const sessionId = req.sessionID;
          const video = req.video;
          const srtpKey = video.srtp_key;
          const srtpSalt = video.srtp_salt;
          pendingSessions.set(sessionId, {
            address: req.targetAddress,
            videoPort: video.port,
            srtpKey,
            srtpSalt,
          });
          callback(undefined, {
            video: {
              port: video.port,
              ssrc: 1,
              srtp_key: srtpKey,
              srtp_salt: srtpSalt,
            },
          });
        },
        handleStreamRequest: (req, callback) => {
          const sessionId = req.sessionID;
          if (req.type === hap.StreamRequestTypes.STOP) {
            const proc = activeStreams.get(sessionId);
            if (proc) {
              proc.kill('SIGKILL');
              activeStreams.delete(sessionId);
            }
            pendingSessions.delete(sessionId);
            callback();
            return;
          }

          if (req.type === hap.StreamRequestTypes.START) {
            const session = pendingSessions.get(sessionId);
            if (!session) {
              callback(new Error('Missing camera session'));
              return;
            }
            const streamUrl = this.ha.getMjpegStreamUrl(entityId);
            const srtpB64 = Buffer.concat([session.srtpKey, session.srtpSalt]).toString('base64');
            const args = [
              '-headers',
              `Authorization: Bearer ${this.ha.getToken()}\r\n`,
              '-i',
              streamUrl,
              '-an',
              '-sn',
              '-dn',
              '-vcodec',
              'libx264',
              '-preset',
              'ultrafast',
              '-tune',
              'zerolatency',
              '-pix_fmt',
              'yuv420p',
              '-r',
              String(req.video.fps || 15),
              '-vf',
              `scale=${req.video.width}:${req.video.height}`,
              '-b:v',
              `${req.video.max_bit_rate || 300}k`,
              '-payload_type',
              String(req.video.pt),
              '-ssrc',
              '1',
              '-f',
              'rtp',
              '-srtp_out_suite',
              'AES_CM_128_HMAC_SHA1_80',
              '-srtp_out_params',
              srtpB64,
              `srtp://${session.address}:${session.videoPort}?rtcpport=${session.videoPort}&pkt_size=${req.video.mtu || 1316}`,
            ];
            const proc = spawn('ffmpeg', args, { stdio: 'ignore' });
            activeStreams.set(sessionId, proc);
            proc.on('exit', () => activeStreams.delete(sessionId));
          }
          callback();
        },
      },
      streamingOptions: {
        supportedCryptoSuites: [hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
        video: {
          resolutions: [
            [1280, 720, 30],
            [640, 480, 30],
            [320, 240, 15],
          ],
          codec: {
            profiles: [hap.H264Profile.BASELINE, hap.H264Profile.MAIN],
            levels: [hap.H264Level.LEVEL3_1, hap.H264Level.LEVEL3_2],
          },
        },
      },
    });

    accessory.configureController(controller);
  }

  private updateAccessoryState(state: HaEntityState): void {
    const acc = this.accessories.get(state.entity_id);
    if (!acc) return;

    const domain = state.entity_id.split('.')[0];
    const attrs = state.attributes || {};
    const { Service, Characteristic } = hap;

    switch (domain) {
      case 'light': {
        const svc = acc.getService(Service.Lightbulb);
        if (!svc) break;
        const isOn = state.state === 'on';
        svc.updateCharacteristic(Characteristic.On, isOn);
        if (svc.testCharacteristic(Characteristic.Brightness) && typeof attrs.brightness === 'number') {
          svc.updateCharacteristic(Characteristic.Brightness, haBrightnessToPct(attrs.brightness));
        }
        if (svc.testCharacteristic(Characteristic.ColorTemperature) && typeof attrs.color_temp_kelvin === 'number') {
          svc.updateCharacteristic(Characteristic.ColorTemperature, kelvinToMireds(attrs.color_temp_kelvin));
        }
        if (svc.testCharacteristic(Characteristic.Hue) && Array.isArray(attrs.hs_color)) {
          svc.updateCharacteristic(Characteristic.Hue, Number(attrs.hs_color[0]) || 0);
          svc.updateCharacteristic(Characteristic.Saturation, Number(attrs.hs_color[1]) || 0);
        }
        break;
      }

      case 'switch':
      case 'input_boolean': {
        const svc = acc.getService(Service.Outlet) || acc.getService(Service.Switch);
        svc?.updateCharacteristic(Characteristic.On, state.state === 'on');
        break;
      }

      case 'fan': {
        const svc = acc.getService(Service.Fanv2);
        if (!svc) break;
        svc.updateCharacteristic(Characteristic.Active, state.state === 'on' ? 1 : 0);
        if (typeof attrs.percentage === 'number') {
          svc.updateCharacteristic(Characteristic.RotationSpeed, attrs.percentage);
        }
        break;
      }

      case 'climate': {
        const svc = acc.getService(Service.Thermostat);
        if (!svc) break;
        const modeMap: Record<string, number> = { off: 0, heat: 1, cool: 2, heat_cool: 3, auto: 3 };
        const actionMap: Record<string, number> = { idle: 0, off: 0, heating: 1, cooling: 2 };
        const isF = attrs.unit_of_measurement === '°F';
        const curTemp = Number(attrs.current_temperature);
        const tgtTemp = Number(attrs.temperature);
        if (Number.isFinite(curTemp)) {
          svc.updateCharacteristic(Characteristic.CurrentTemperature, isF ? fahrenheitToCelsius(curTemp) : curTemp);
        }
        if (Number.isFinite(tgtTemp)) {
          svc.updateCharacteristic(Characteristic.TargetTemperature, isF ? fahrenheitToCelsius(tgtTemp) : tgtTemp);
        }
        svc.updateCharacteristic(Characteristic.TargetHeatingCoolingState, modeMap[state.state] ?? 0);
        svc.updateCharacteristic(
          Characteristic.CurrentHeatingCoolingState,
          actionMap[String(attrs.hvac_action || '')] ?? (modeMap[state.state] === 1 || modeMap[state.state] === 2 ? modeMap[state.state] : 0)
        );
        svc.updateCharacteristic(Characteristic.TemperatureDisplayUnits, isF ? 1 : 0);
        break;
      }

      case 'lock': {
        const svc = acc.getService(Service.LockMechanism);
        if (!svc) break;
        const curMap: Record<string, number> = {
          unlocked: Characteristic.LockCurrentState.UNSECURED,
          unlocking: Characteristic.LockCurrentState.UNSECURED,
          locked: Characteristic.LockCurrentState.SECURED,
          locking: Characteristic.LockCurrentState.SECURED,
          jammed: Characteristic.LockCurrentState.JAMMED,
        };
        const cur = curMap[state.state] ?? Characteristic.LockCurrentState.UNKNOWN;
        const tgt = state.state === 'locked' || state.state === 'locking'
          ? Characteristic.LockTargetState.SECURED
          : Characteristic.LockTargetState.UNSECURED;
        svc.updateCharacteristic(Characteristic.LockCurrentState, cur);
        svc.updateCharacteristic(Characteristic.LockTargetState, tgt);
        break;
      }

      case 'cover': {
        const garage = acc.getService(Service.GarageDoorOpener);
        if (garage) {
          const map: Record<string, number> = {
            open: Characteristic.CurrentDoorState.OPEN,
            closed: Characteristic.CurrentDoorState.CLOSED,
            opening: Characteristic.CurrentDoorState.OPENING,
            closing: Characteristic.CurrentDoorState.CLOSING,
          };
          garage.updateCharacteristic(Characteristic.CurrentDoorState, map[state.state] ?? Characteristic.CurrentDoorState.CLOSED);
          garage.updateCharacteristic(
            Characteristic.TargetDoorState,
            state.state === 'open' || state.state === 'opening'
              ? Characteristic.TargetDoorState.OPEN
              : Characteristic.TargetDoorState.CLOSED
          );
          break;
        }
        const blind = acc.getService(Service.WindowCovering);
        if (blind) {
          const pos = typeof attrs.current_position === 'number' ? attrs.current_position : state.state === 'open' ? 100 : 0;
          blind.updateCharacteristic(Characteristic.CurrentPosition, pos);
          blind.updateCharacteristic(Characteristic.TargetPosition, pos);
          blind.updateCharacteristic(Characteristic.PositionState, Characteristic.PositionState.STOPPED);
        }
        break;
      }

      case 'sensor': {
        const val = Number(state.state);
        if (!Number.isFinite(val)) break;
        const dc = attrs.device_class;
        if (dc === 'temperature') {
          const c = attrs.unit_of_measurement === '°F' ? fahrenheitToCelsius(val) : val;
          acc.getService(Service.TemperatureSensor)?.updateCharacteristic(Characteristic.CurrentTemperature, c);
        } else if (dc === 'humidity') {
          acc.getService(Service.HumiditySensor)?.updateCharacteristic(Characteristic.CurrentRelativeHumidity, Math.max(0, Math.min(100, val)));
        } else if (dc === 'illuminance') {
          acc.getService(Service.LightSensor)?.updateCharacteristic(Characteristic.CurrentAmbientLightLevel, Math.max(0.0001, val));
        } else if (dc === 'battery') {
          acc.getService(Service.Battery)?.updateCharacteristic(Characteristic.BatteryLevel, Math.max(0, Math.min(100, val)));
        }
        break;
      }

      case 'binary_sensor': {
        const active = state.state === 'on';
        const motion = acc.getService(Service.MotionSensor);
        if (motion) motion.updateCharacteristic(Characteristic.MotionDetected, active);
        const occ = acc.getService(Service.OccupancySensor);
        if (occ) occ.updateCharacteristic(Characteristic.OccupancyDetected, active ? 1 : 0);
        const smoke = acc.getService(Service.SmokeSensor);
        if (smoke) smoke.updateCharacteristic(Characteristic.SmokeDetected, active ? 1 : 0);
        const leak = acc.getService(Service.LeakSensor);
        if (leak) leak.updateCharacteristic(Characteristic.LeakDetected, active ? 1 : 0);
        const co = acc.getService(Service.CarbonMonoxideSensor);
        if (co) co.updateCharacteristic(Characteristic.CarbonMonoxideDetected, active ? 1 : 0);
        const contact = acc.getService(Service.ContactSensor);
        if (contact) contact.updateCharacteristic(Characteristic.ContactSensorState, active ? 1 : 0);
        break;
      }
    }
  }
}
