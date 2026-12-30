import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import register from '../dist/index.js';
import { MovaCloud } from '../dist/mova-cloud.js';
import { selectMovaVacuums } from '../dist/mova-vacuums.js';

const TESTED = 'mova.vacuum.r9504a';
const CANDIDATE = 'mova.vacuum.r9540u';
const room = (id, name) => ({ id, name, mapId: 1 });

test('wählt alle freigegebenen Saugroboter und behält die bisherige Reihenfolge', () => {
  const devices = [
    { did: 1, model: 'mova.vacuum.unbekannt' },
    { did: 2, model: CANDIDATE },
    { did: 3, model: 'mova.mower.x' },
    { did: 4, model: TESTED },
    { did: 5, model: TESTED },
  ];
  const ids = mode => selectMovaVacuums(devices, mode).map(device => device.did);
  assert.deepEqual(ids('off'), [4, 5]);
  assert.deepEqual(ids('enabled'), [4, 5, 2, 1]);
  assert.deepEqual(selectMovaVacuums(devices.slice(0, 3), 'off'), []);
});

class Characteristic {
  on = {};
  onGet(handler) { this.on.get = handler; return this; }
  onSet(handler) { this.on.set = handler; return this; }
  updateValue(value) { this.value = value; }
}
class Service {
  characteristics = new Map();
  getCharacteristic(name) {
    if (!this.characteristics.has(name)) this.characteristics.set(name, new Characteristic());
    return this.characteristics.get(name);
  }
  setCharacteristic() { return this; }
  updateCharacteristic() { return this; }
}
class Accessory {
  services = new Map([['info', new Service()]]);
  context = {};
  constructor(displayName, UUID) { Object.assign(this, { displayName, UUID }); }
  getService(name) { return this.services.get(name); }
  addService(name) { this.services.set(name, new Service()); return this.services.get(name); }
}

// Runs the whole platform with a fake cloud. Nothing contacts MOVA or a robot.
async function run(t, { devices, config = {}, cached = [], rooms = {}, brokenStatus = [], maps }) {
  const dir = await mkdtemp(join(tmpdir(), 'mova-'));
  const commands = [];
  const logs = [];
  const events = { shutdown: [], didFinishLaunching: [] };
  const hap = [];
  const removed = [];
  const vacuums = [];
  const stub = (name, handler) => t.mock.method(MovaCloud.prototype, name, handler);

  stub('login', async () => {});
  stub('isAuthenticated', () => true);
  stub('getDevices', async () => devices);
  const getRooms = async device => rooms[device.did] ?? [room(1, `Raum von ${device.did}`)];
  stub('getRooms', getRooms);
  stub('getMaps', async device => maps?.()
    ?? { mapCount: 1, currentMapId: 1, rooms: await getRooms(device) });
  stub('getVacuumStatus', async did => {
    if (brokenStatus.includes(did)) throw new Error('kein Status');
    return { state: 13, errorCode: 0, battery: 80 };
  });
  for (const name of [
    'setCustomizedCleaning', 'waitForCustomizedCleaning', 'setCleaningMode',
    'startCleaning', 'startRoomCleaning', 'pauseCleaning', 'returnToDock', 'setSuctionLevel', 'selectMap',
  ]) {
    stub(name, async (...args) => { commands.push([name, ...args]); });
  }

  let Platform;
  register({ registerPlatform: (_p, _a, constructor) => { Platform = constructor; } });
  const log = Object.fromEntries(['info', 'warn', 'error', 'debug']
    .map(level => [level, message => logs.push(message)]));
  const platform = new Platform(log, {
    platform: 'MovaVacuum', username: 'u', password: 'p', ...config,
  }, {
    on: (name, handler) => events[name].push(handler),
    user: { storagePath: () => dir },
    platformAccessory: Accessory,
    registerPlatformAccessories: (_p, _n, list) => hap.push(...list),
    unregisterPlatformAccessories: (_p, _n, list) => removed.push(...list),
    updatePlatformAccessories() {},
    hap: {
      uuid: { generate: value => value },
      Service: { Switch: 'switch', AccessoryInformation: 'info' },
      Characteristic: { On: 'on' },
      Categories: {},
    },
    isMatterEnabled: () => true,
    matter: {
      uuid: { generate: value => value },
      deviceTypes: {},
      status: { Failure: Error, ConstraintError: Error },
      registerPlatformAccessories: async (_p, _n, list) => { vacuums.push(...list); },
      updateAccessoryState: async () => {},
    },
  });
  cached.forEach(accessory => platform.configureAccessory(accessory));
  await platform.launchAccessories();
  t.after(async () => {
    events.shutdown.forEach(handler => handler());
    await rm(dir, { recursive: true });
  });
  return { commands, logs, hap, removed, vacuums };
}

const twoRobots = [
  { did: 'unten', model: TESTED, customName: 'Unten' },
  { did: 'oben', model: TESTED, customName: 'Oben' },
];
const preset = (id, deviceId) => ({
  id, name: id, mode: 0, ...(deviceId ? { deviceId } : {}),
  rooms: [{ roomId: 1, roomName: 'Küche', cleaningTimes: 1, suctionLevel: 1, waterVolume: 0 }],
});

test('ein einzelner Saugroboter behält alle Kennungen und Namen', async t => {
  const { vacuums, hap, logs } = await run(t, {
    devices: [{ did: '7', model: TESTED, customName: 'Dobby' }],
    config: { presets: [preset('alt')] },
  });
  assert.deepEqual(vacuums.map(vacuum => [vacuum.UUID, vacuum.displayName]), [
    ['homebridge-mova:7', 'Dobby'],
  ]);
  assert.deepEqual(hap.map(accessory => [accessory.UUID, accessory.displayName]), [
    ['homebridge-mova:7:preset:alt', 'alt'],
    ['homebridge-mova:7:room-settings', 'Raumeinstellungen'],
  ]);
  assert.equal(logs.some(message => message.startsWith('[')), false);
});

test('veröffentlicht zwei Saugroboter mit eigenen Räumen und Schaltern', async t => {
  const { vacuums, hap, logs, commands } = await run(t, {
    devices: twoRobots,
    rooms: { unten: [room(1, 'Küche')], oben: [room(1, 'Bad'), room(2, 'Büro')] },
  });
  assert.deepEqual(vacuums.map(vacuum => vacuum.displayName).sort(), ['Oben', 'Unten']);
  const upstairs = vacuums.find(vacuum => vacuum.displayName === 'Oben');
  assert.equal(upstairs.clusters.serviceArea.supportedAreas.length, 2);
  assert.deepEqual(hap.map(accessory => accessory.displayName).sort(), [
    'Raumeinstellungen Oben', 'Raumeinstellungen Unten',
  ]);
  assert.ok(logs.some(message => message.startsWith('[Oben] ')));

  const roomSwitch = hap.find(accessory => accessory.displayName.endsWith('Oben'));
  await roomSwitch.getService('switch').getCharacteristic('on').on.set(true);
  await upstairs.handlers.rvcOperationalState.goHome();
  assert.deepEqual(commands, [
    ['setCustomizedCleaning', 'oben', true],
    ['returnToDock', 'oben'],
  ]);
});

test('Presets starten nur den zugeordneten Saugroboter', async t => {
  const { hap, removed, commands, logs } = await run(t, {
    devices: twoRobots,
    config: { presets: [preset('alt'), preset('neu', 'oben'), preset('weg', 'fehlt')] },
  });
  const start = id => hap.find(accessory => accessory.context.movaPresetId === id)
    .getService('switch').getCharacteristic('on').on.set(true);
  const started = () => commands.filter(([name]) => name === 'startRoomCleaning')
    .map(([, did]) => did);
  await start('alt');
  assert.deepEqual(started(), ['unten']);
  await start('neu');
  assert.deepEqual(started(), ['unten', 'oben']);
  assert.equal(hap.some(accessory => accessory.context.movaPresetId === 'weg'), false);
  assert.ok(logs.some(message => message.includes('„weg“') && message.includes('nicht verfügbar')));
  assert.deepEqual(removed, []);
});

test('Presets aktivieren die Karte ihrer Räume vor dem Start', async t => {
  let readable = false;
  const { hap, commands, logs } = await run(t, {
    devices: [twoRobots[0]],
    config: { presets: [{ ...preset('oben'), mapId: 4 }, preset('unklar')] },
    maps: () => {
      if (!readable) throw new Error('offline');
      return {
        mapCount: 2, currentMapId: 4,
        rooms: [room(1, 'Küche'), { ...room(1, 'Bad'), mapId: 4 }],
      };
    },
  });
  const start = id => hap.find(accessory => accessory.context.movaPresetId === id)
    .getService('switch').getCharacteristic('on').on.set(true);
  // Without readable maps nothing starts.
  await assert.rejects(start('oben'), /offline/);
  assert.deepEqual(commands, []);

  readable = true;
  await start('oben');
  assert.deepEqual(commands[0], ['selectMap', 'unten', 4]);
  assert.equal(commands.at(-1)[0], 'startRoomCleaning');

  commands.length = 0;
  await assert.rejects(start('unklar'), /nicht eindeutig/);
  assert.deepEqual(commands, []);
  assert.ok(logs.some(message => message.includes('Preset-Befehl fehlgeschlagen: „unklar“')));
});

test('ein nicht lesbarer Saugroboter hält den anderen nicht auf', async t => {
  const { vacuums } = await run(t, {
    devices: twoRobots.map(device => ({ ...device, model: CANDIDATE })),
    config: { experimentalModelSupport: 'enabled' },
    brokenStatus: ['unten'],
  });
  assert.deepEqual(vacuums.map(vacuum => vacuum.displayName), ['Oben']);
});

test('nicht getestete Modelle bleiben ohne Freigabe unveröffentlicht', async t => {
  for (const experimentalModelSupport of ['off', 'diagnostic']) {
    const { vacuums, hap, commands } = await run(t, {
      devices: [twoRobots[0], { ...twoRobots[1], model: CANDIDATE }],
      config: { experimentalModelSupport, presets: [preset('neu', 'oben')] },
    });
    assert.deepEqual(vacuums.map(vacuum => vacuum.displayName), ['Unten']);
    assert.equal(hap.some(accessory => accessory.UUID.includes('oben')), false);
    assert.deepEqual(commands, []);
    t.mock.restoreAll();
  }
});

test('vorhandene Schalter werden wiederverwendet', async t => {
  const cached = new Accessory('Raumeinstellungen', 'homebridge-mova:unten:room-settings');
  cached.context.movaRoomSettings = true;
  const { hap, removed } = await run(t, { devices: twoRobots, cached: [cached] });
  assert.deepEqual(hap.map(accessory => accessory.UUID), ['homebridge-mova:oben:room-settings']);
  assert.ok(cached.getService('switch'));
  assert.deepEqual(removed, []);
});

test('ein Start während des Moduswechsels verwendet den neuen Modus', async t => {
  const { vacuums, commands } = await run(t, { devices: twoRobots });
  const upstairs = vacuums.find(vacuum => vacuum.displayName === 'Oben').handlers;
  for (const mode of [0, 1, 2]) {
    commands.length = 0;
    await Promise.all([
      upstairs.rvcCleanMode.changeToMode({ newMode: mode }),
      upstairs.rvcRunMode.changeToMode({ newMode: 1 }),
    ]);
    assert.deepEqual(
      commands.filter(([name]) => name === 'setCleaningMode'),
      [['setCleaningMode', 'oben', mode], ['setCleaningMode', 'oben', mode]],
    );
    assert.deepEqual(commands.at(-1), ['startCleaning', 'oben']);
  }
});
