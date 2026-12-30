import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import { MovaCloud } from '../dist/mova-cloud.js';
import { MovaFloors } from '../dist/mova-floors.js';
import { combineMovaMaps } from '../dist/mova-map.js';
import { registerMovaMatterVacuum } from '../dist/mova-matter.js';

const room = (id, name, mapId) => ({ id, name, mapId, type: null, index: null });
const ground = { id: 1, name: 'Ground Floor', rooms: [room(2, 'Office', 1), room(5, 'Bathroom', 1)] };
const upstairs = { id: 4, name: '', rooms: [room(1, 'Bedroom', 4), room(2, 'Study', 4), room(3, 'Bathroom', 4)] };
const rooms = combineMovaMaps([ground, upstairs], 'en');

test('Räume mehrerer Karten: gleiche Namen bekommen den Namen der Karte', () => {
  assert.deepEqual(rooms.map(entry => [entry.mapName, entry.name]), [
    ['Ground Floor', 'Office'], ['Ground Floor', 'Bathroom (Ground Floor)'],
    ['Map 2', 'Bedroom'], ['Map 2', 'Study'], ['Map 2', 'Bathroom (Map 2)'],
  ]);
  // MOVA lists the maps in a different order after each change.
  assert.deepEqual(combineMovaMaps([upstairs, ground], 'en'), rooms);
  // One usable map changes nothing.
  assert.deepEqual(combineMovaMaps([ground, { id: 4, name: 'x', rooms: [] }]), ground.rooms);
  assert.deepEqual(combineMovaMaps([ground, ground]), ground.rooms);
  assert.deepEqual(combineMovaMaps([]), []);
  // Matter rejects two maps with the same name.
  const same = combineMovaMaps([ground, { ...upstairs, name: 'Ground Floor' }]);
  assert.deepEqual([...new Set(same.map(entry => entry.mapName))], ['Ground Floor', 'Ground Floor 2']);
});

test('eine einzelne Karte behält die bisherigen Raumnummern', () => {
  const floors = new MovaFloors({}, { did: '1' }, { mapCount: 1, currentMapId: 1, rooms: ground.rooms });
  assert.deepEqual(floors.areas.map(area => area.areaId), [2, 5]);
  assert.deepEqual(floors.maps, [{ mapId: 1, name: 'Zuhause' }]);
  assert.equal(floors.findActiveArea(5), 5);
});

function encodedMap(mapId, roomIds, station = 32767) {
  const buffer = Buffer.alloc(27 + roomIds.length);
  buffer.writeInt16LE(mapId, 0);
  buffer.writeInt8(73, 4);
  buffer.writeInt16LE(station, 11);
  buffer.writeInt16LE(station, 13);
  buffer.writeInt16LE(roomIds.length, 19);
  buffer.writeInt16LE(1, 21);
  buffer.set(roomIds, 27);
  return deflateSync(Buffer.concat([buffer, Buffer.from('{}')])).toString('base64');
}

test('Kartenliste: Nummer in der Karte zählt, defekte Karten werden übergangen', async t => {
  const cloud = new MovaCloud('u', 'p');
  let file;
  t.mock.method(cloud, 'postAuthenticated', async url => (url.endsWith('getDownloadUrl')
    ? { code: 0, data: 'https://maps.example.test/' }
    : { code: 0, data: { result: [{ code: 0, value: { object_name: 'maps' } }] } }));
  t.mock.method(cloud, 'downloadMap', async () => file);
  const mapstr = [
    { id: 1, name: 'Unten', map: encodedMap(1, [2], 50) },
    { id: 0, name: '', map: encodedMap(4, [1, 2]) },
    { id: 9, name: 'Defekt', map: 'x' },
  ];

  for (const [currentId, expected] of [[4, 4], [1, 1], [0, 4], [7, undefined]]) {
    file = { curr_id: currentId, mapstr };
    const maps = await cloud.getMaps({ did: '1', model: 'm' });
    assert.equal(maps.mapCount, 3);
    assert.equal(maps.currentMapId, expected);
    assert.equal(maps.stationMapId, 1);
    assert.deepEqual(maps.rooms.map(entry => [entry.mapId, entry.id, entry.mapName]), [
      [1, 2, 'Unten'], [4, 1, 'Karte 2'], [4, 2, 'Karte 2'],
    ]);
  }

  // Two stations: the floor of a docked vacuum is unknown.
  file = { curr_id: 1, mapstr: [mapstr[0], { id: 2, map: encodedMap(2, [1], 9) }] };
  assert.equal((await cloud.getMaps({ did: '1', model: 'm' })).stationMapId, undefined);

  file = { curr_id: 9, mapstr: [mapstr[2]] };
  await assert.rejects(cloud.getMaps({ did: '1', model: 'm' }), /keine Räume/);
});

// Nothing contacts MOVA or a robot.
function createFloors({ active, docked = false, running = false, fails = false, ignores = false, maps = rooms }) {
  const selected = [];
  const getMaps = async () => {
    if (fails) throw new Error('offline');
    return { mapCount: 2, currentMapId: active, stationMapId: 1, rooms: maps };
  };
  const floors = new MovaFloors({
    getMaps,
    getVacuumStatus: async () => ({ chargingStatus: docked ? 1 : 2, taskStatus: running ? 1 : 0 }),
    selectMap: async (_did, mapId) => { selected.push(mapId); if (!ignores) active = mapId; },
  }, { did: '1' }, { mapCount: 2, currentMapId: active, stationMapId: 1, rooms: maps }, 0);
  return { floors, selected };
}

test('Karte vor dem Start: Auswahl, Station und laufende Reinigung', async () => {
  // The map is also sent when it seems to be active: the list can be outdated.
  for (const [options, areas, sent, isNew = sent !== undefined] of [
    [{ active: 4 }, [402], 4, false],
    [{ active: 1 }, [402], 4],
    [{ active: 4 }, [], undefined],
    [{ active: 4, docked: true }, [], 1],
    [{ active: 4, docked: true }, [102], 1],
    [{ active: 1, docked: true }, [102], 1, false],
    [{ active: 1, docked: true }, [], 1, false],
    [{ active: 4, running: true }, [402], undefined],
    // Washing the mop during a run: the vacuum is in the station as well.
    [{ active: 4, docked: true, running: true }, [], undefined],
    [{ active: undefined, running: true }, [], undefined],
    // Without rooms and away from the station, nothing depends on the map.
    [{ active: 4, fails: true }, [], undefined],
  ]) {
    const { floors, selected } = createFloors(options);
    const name = await floors.prepare(areas);
    const label = JSON.stringify([options, areas]);
    assert.deepEqual(selected, sent === undefined ? [] : [sent], label);
    assert.equal(name !== undefined, isNew, label);
  }

  for (const [options, areas, error] of [
    [{ active: 1, docked: true }, [402], /Station.*getragen/],
    [{ active: 4, docked: true }, [402], /Station.*getragen/],
    [{ active: 1, running: true }, [402], /Während einer Reinigung/],
    [{ active: 4, fails: true }, [402], /offline/],
    [{ active: 4, docked: true, fails: true }, [], /offline/],
  ]) {
    const { floors, selected } = createFloors(options);
    await assert.rejects(floors.prepare(areas), error, JSON.stringify([options, areas]));
    assert.deepEqual(selected, []);
  }

  await assert.rejects(createFloors({ active: 4, ignores: true }).floors.prepare([102]), /nicht gestartet/);
});

test('eine zweite Karte ohne Räume schaltet die Prüfung nicht ab', async () => {
  const { floors, selected } = createFloors({ active: 4, maps: ground.rooms });
  assert.deepEqual(floors.areas.map(area => area.areaId), [2, 5]);
  assert.equal(floors.findActiveArea(2), undefined);
  await floors.prepare([5]);
  assert.deepEqual(selected, [1]);
  assert.equal(floors.findActiveArea(2), 2);
});

test('Räume eines Presets: Karte wird aktiviert oder bei Unklarheit abgelehnt', async () => {
  for (const [roomIds, mapId, sent] of [
    [[2], 1, 1], [[2], 4, 4],
    // Without a map: only map 1 has room 5, only map 4 has room 3.
    [[2, 5], undefined, 1], [[3], undefined, 4],
  ]) {
    const { floors, selected } = createFloors({ active: 4 });
    await floors.prepareRooms(roomIds, mapId);
    assert.deepEqual(selected, [sent]);
  }

  for (const [roomIds, mapId] of [[[2], undefined], [[1, 5], undefined], [[2], 9]]) {
    const { floors, selected } = createFloors({ active: 4 });
    await assert.rejects(floors.prepareRooms(roomIds, mapId), /nicht eindeutig/);
    assert.deepEqual(selected, []);
  }

  const { floors, selected } = createFloors({ active: 4, docked: true });
  await assert.rejects(floors.prepareRooms([2], 4), /Station.*getragen/);
  assert.deepEqual(selected, []);

  // One map: nothing is checked or sent, as in earlier versions.
  const single = new MovaFloors({}, { did: '1' }, { mapCount: 1, rooms: ground.rooms });
  assert.equal(await single.prepareRooms([9], 7), undefined);
});

async function publish(t) {
  const calls = [];
  const state = {};
  const events = {};
  const cloudState = { active: 4, mapsFail: false };
  let accessory;
  const record = name => async (_did, ...args) => { calls.push([name, ...args]); };
  await registerMovaMatterVacuum({
    isMatterEnabled: () => true,
    on: (name, handler) => { events[name] = handler; },
    matter: {
      uuid: { generate: value => value }, deviceTypes: {},
      status: { Failure: Error, ConstraintError: RangeError },
      registerPlatformAccessories: async (_p, _n, [entry]) => { accessory = entry; },
      updateAccessoryState: async (_u, cluster, value) => {
        state[cluster] = { ...state[cluster], ...value };
      },
    },
  }, { info() {}, warn() {}, error() {}, debug() {} }, {
    getMaps: async () => {
      if (cloudState.mapsFail) throw new Error('offline');
      return { mapCount: 2, currentMapId: cloudState.active, stationMapId: 1, rooms };
    },
    selectMap: async (_did, mapId) => { calls.push(['map', mapId]); cloudState.active = mapId; },
    getVacuumStatus: async () => ({ state: 2, taskStatus: 0, chargingStatus: 2, suctionLevel: 1, waterVolume: 2 }),
    getRobotLocation: async () => undefined,
    setCustomizedCleaning: async () => {},
    waitForCustomizedCleaning: async () => {},
    setCleaningMode: async () => {},
    setSuctionLevel: async () => {},
    startRoomCleaning: record('rooms'),
    startCleaning: record('all'),
  }, { did: '1', model: 'm' }, { load: async () => [], save: async () => {} }, []);
  events.shutdown();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const start = async () => {
    let done = false;
    const result = accessory.handlers.rvcRunMode.changeToMode({ newMode: 1 })
      .finally(() => { done = true; });
    result.catch(() => undefined);
    while (!done) {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(2_000);
    }
    return result;
  };
  return {
    calls, state, cloudState, start,
    serviceArea: accessory.clusters.serviceArea,
    select: newAreas => accessory.handlers.serviceArea.selectAreas({ newAreas }),
  };
}

test('Apple Home: alle Karten, richtige Raumnummern und Kartenwechsel beim Start', async t => {
  const home = await publish(t);
  assert.deepEqual(home.serviceArea.supportedMaps, [
    { mapId: 1, name: 'Ground Floor' }, { mapId: 4, name: 'Map 2' },
  ]);
  assert.deepEqual(home.serviceArea.supportedAreas.map(area => area.areaId), [102, 105, 401, 402, 403]);

  await home.select([402]);
  await home.start();
  assert.deepEqual(home.calls.splice(0).map(call => call.slice(0, 2)), [['map', 4], ['rooms', [2]]]);

  await home.select([102, 105]);
  await home.start();
  assert.deepEqual(home.calls.splice(0).map(call => call.slice(0, 2)), [['map', 1], ['rooms', [2, 5]]]);
  assert.deepEqual(home.state.serviceArea.progress.map(entry => entry.areaId), [102, 105]);
});

test('Räume verschiedener Karten werden abgelehnt, alle Räume reinigen die aktive Karte', async t => {
  const home = await publish(t);
  await home.select([401]);
  await assert.rejects(home.select([102, 401]), RangeError);
  await home.select([102, 105, 401, 402, 403]);
  await home.start();
  assert.deepEqual(home.calls, [['all']]);
  assert.deepEqual(home.state.serviceArea.progress.map(entry => entry.areaId), [401, 402, 403]);
});

test('ohne lesbare Karte startet keine Raumreinigung', async t => {
  const home = await publish(t);
  await home.select([102]);
  home.cloudState.mapsFail = true;
  await assert.rejects(home.start(), /offline/);
  assert.deepEqual(home.calls, []);
});
