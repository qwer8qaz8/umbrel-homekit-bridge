import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  describeHapMapping,
  evaluateSmartFilter,
  fahrenheitToCelsius,
  haBrightnessToPct,
  isSupportedEntity,
  kelvinToMireds,
  miredsToKelvin,
  pctToHaBrightness,
} from '../src/hap-mapper';
import { ConfigManager } from '../src/config';

test('maps light with brightness, color_temp, and hs_color', () => {
  const desc = describeHapMapping({
    entity_id: 'light.living_room',
    state: 'on',
    attributes: {
      supported_color_modes: ['color_temp', 'hs'],
      brightness: 128,
    },
  });
  assert.ok(desc);
  assert.equal(desc.hapService, 'Lightbulb');
  assert.equal(desc.supportedFeatures.brightness, true);
  assert.equal(desc.supportedFeatures.colorTemp, true);
  assert.equal(desc.supportedFeatures.colorHs, true);
});

test('maps thermostat, lock, garage cover, camera, and sensors', () => {
  assert.equal(
    describeHapMapping({ entity_id: 'climate.hallway', state: 'heat', attributes: {} })?.hapService,
    'Thermostat'
  );
  assert.equal(
    describeHapMapping({ entity_id: 'lock.front_door', state: 'locked', attributes: {} })?.hapService,
    'LockMechanism'
  );
  assert.equal(
    describeHapMapping({ entity_id: 'cover.garage', state: 'closed', attributes: { device_class: 'garage' } })?.hapService,
    'GarageDoorOpener'
  );
  assert.equal(
    describeHapMapping({ entity_id: 'camera.driveway', state: 'idle', attributes: {} })?.hapService,
    'CameraRTPStreamManagement'
  );
  assert.equal(
    describeHapMapping({ entity_id: 'binary_sensor.hall_motion', state: 'off', attributes: { device_class: 'motion' } })?.hapService,
    'MotionSensor'
  );
  assert.equal(
    isSupportedEntity({ entity_id: 'sensor.uptime', state: '10', attributes: { device_class: 'duration' } }),
    false
  );
  assert.equal(
    isSupportedEntity({ entity_id: 'sensor.office_temp', state: '22.5', attributes: { device_class: 'temperature' } }),
    true
  );
});

test('converts brightness, color temperature, and Fahrenheit accurately', () => {
  assert.equal(haBrightnessToPct(255), 100);
  assert.equal(haBrightnessToPct(0), 0);
  assert.equal(pctToHaBrightness(100), 255);
  assert.equal(kelvinToMireds(4000), 250);
  assert.equal(miredsToKelvin(250), 4000);
  assert.ok(Math.abs(fahrenheitToCelsius(68) - 20) < 0.001);
});

test('ConfigManager generates Homebridge config.json and supports resetPairing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uhb-test-'));
  try {
    const cfg = new ConfigManager(tmp);
    const initial = cfg.get();
    assert.match(initial.bridgePin, /^\d{3}-\d{2}-\d{3}$/);
    assert.equal(fs.existsSync(cfg.homebridgeConfigPath), true);

    const hb = JSON.parse(fs.readFileSync(cfg.homebridgeConfigPath, 'utf8'));
    assert.equal(hb.bridge.pin, initial.bridgePin);
    assert.equal(hb.platforms[0].platform, 'HomeAssistantAutoBridge');

    const reset = cfg.resetPairing();
    assert.notEqual(reset.bridgeUsername, initial.bridgeUsername);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('evaluateSmartFilter hides auxiliary/diagnostic/coil sensors by default and keeps room sensors', () => {
  assert.equal(
    evaluateSmartFilter({
      entity_id: 'sensor.living_room_ac_indoor_coil_temperature',
      state: '21.0',
      attributes: { device_class: 'temperature', friendly_name: 'Indoor Coil Temperature' },
    }).filtered,
    true
  );
  assert.equal(
    evaluateSmartFilter({
      entity_id: 'sensor.living_room_ac_indoor_temperature',
      state: '22.0',
      attributes: { device_class: 'temperature', friendly_name: 'Indoor Temperature' },
    }).filtered,
    true
  );
  assert.equal(
    evaluateSmartFilter(
      {
        entity_id: 'sensor.router_cpu_temp',
        state: '45.0',
        attributes: { device_class: 'temperature', friendly_name: 'Router CPU Temp' },
      },
      { entity_id: 'sensor.router_cpu_temp', device_id: null, area_id: null, name: null, disabled_by: null, entity_category: 'diagnostic' }
    ).filtered,
    true
  );
  assert.equal(
    evaluateSmartFilter({
      entity_id: 'sensor.bedroom_temperature',
      state: '21.5',
      attributes: { device_class: 'temperature', friendly_name: 'Bedroom Temperature' },
    }).filtered,
    false
  );
});
