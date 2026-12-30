import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import { findMovaLiveMapFile } from '../dist/mova-cloud.js';
import { decodeMovaRobotLocation } from '../dist/mova-map.js';
import {
  getLiveOperationalState,
  getRunMode,
  registerMovaMatterVacuum,
} from '../dist/mova-matter.js';

// 2 x 1 pixels of 50 mm, room 2 on the left and room 3 (carpet bits) on the right.
function liveMap({ x = -90, y = 10, meta = {} } = {}) {
  const head = Buffer.alloc(29);
  head.writeInt8(73, 4);
  for (const [offset, value] of [[5, x], [7, y], [17, 50], [19, 2], [21, 1], [23, -100], [25, 0]]) {
    head.writeInt16LE(value, offset);
  }
  head[27] = 2 << 2;
  head[28] = (3 << 2) | 3;
  return deflateSync(Buffer.concat([head, Buffer.from(JSON.stringify(meta))]))
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
}

test('findet den Raum unter dem Roboter', () => {
  assert.deepEqual(decodeMovaRobotLocation(liveMap()), { roomId: 2 });
  assert.deepEqual(
    decodeMovaRobotLocation(liveMap({ x: -40, meta: { timestamp_ms: 5, sa: [[3, 1]] } })),
    { roomId: 3, timestamp: 5 },
  );
});

test('ignoriert Positionen außerhalb und nur durchquerte Räume', () => {
  assert.equal(decodeMovaRobotLocation(liveMap({ x: 500 })), undefined);
  assert.equal(decodeMovaRobotLocation(liveMap({ x: -101 })), undefined);
  assert.equal(decodeMovaRobotLocation(liveMap({ meta: { sa: [[3, 1]] } })), undefined);
});

test('liest den Kartenverweis an der Station und während der Fahrt', () => {
  assert.equal(findMovaLiveMapFile([{ piid: 3, value: 'ali/a/1' }]), 'ali/a/1');
  assert.equal(
    findMovaLiveMapFile([{ piid: 3, value: '' }, { piid: 13, value: '1,ali/b/2' }]),
    'ali/b/2',
  );
  assert.equal(findMovaLiveMapFile([{ piid: 5, value: '123' }]), undefined);
});

test('Abbruch über Apple Home beendet die Reinigung auch bei offener Aufgabe', () => {
  assert.equal(getRunMode({ state: 6, taskStatus: 3 }, 65, true), 0);
});

// Values recorded from a real MOVA E40 Ultra on 2026-12-22.
test('ordnet die Zustände der echten Testfahrt richtig ein', () => {
  for (const [status, operationalState, runMode] of [
    [{ state: 21, status: 6, taskStatus: 3, chargingStatus: 1, battery: 100 }, 2, 1],
    [{ state: 9, status: 18, taskStatus: 3, chargingStatus: 1, battery: 100 }, 68, 1],
    [{ state: 20, status: 18, taskStatus: 3, chargingStatus: 1, battery: 100 }, 69, 1],
    [{ state: 12, status: 18, taskStatus: 3, chargingStatus: 2, battery: 99 }, 1, 1],
    [{ state: 5, status: 3, taskStatus: 3, chargingStatus: 5, battery: 98 }, 64, 0],
    [{ state: 28, status: 3, taskStatus: 3, battery: 92 }, 64, 1],
    [{ state: 6, status: 6, taskStatus: 3, chargingStatus: 1, battery: 92 }, 65, 1],
    [{ state: 22, status: 18, taskStatus: 3, chargingStatus: 1, battery: 92 }, 67, 1],
    [{ state: 10, status: 3, taskStatus: 3, chargingStatus: 5, battery: 90 }, 64, 1],
    [{ state: 22, status: 6, taskStatus: 0, chargingStatus: 1, battery: 98 }, 67, 0],
    [{ state: 9, status: 6, taskStatus: 0, chargingStatus: 1, battery: 97 }, 68, 0],
    [{ state: 20, status: 6, taskStatus: 0, chargingStatus: 1, battery: 97 }, 69, 0],
    [{ state: 13, status: 14, taskStatus: 0, chargingStatus: 1, battery: 100 }, 0, 0],
  ]) {
    assert.equal(getLiveOperationalState(status), operationalState, JSON.stringify(status));
    assert.equal(getRunMode(status, operationalState), runMode, JSON.stringify(status));
  }
});

async function currentAreas(location, status = { state: 12, taskStatus: 3 }) {
  const updates = [];
  const events = {};
  await registerMovaMatterVacuum({
    isMatterEnabled: () => true,
    on: (name, handler) => { events[name] = handler; },
    matter: {
      uuid: { generate: value => value }, deviceTypes: {}, status: {},
      registerPlatformAccessories: async () => {},
      updateAccessoryState: async (_u, cluster, state) => {
        if ('currentArea' in state) updates.push(state.currentArea);
      },
    },
  }, { info() {}, warn() {}, error() {}, debug() {} }, {
    getMaps: async () => ({ mapCount: 1, currentMapId: 1, rooms: [{ id: 2, name: 'Flur', mapId: 1 }] }),
    getVacuumStatus: async () => status,
    getRobotLocation: location,
  }, { did: '1', model: 'm' }, { load: async () => [], save: async () => {} });
  await new Promise(resolve => setImmediate(resolve));
  events.shutdown();
  return updates;
}

test('meldet den Raum nur bei laufender Reinigung und frischer Karte', async () => {
  assert.deepEqual(await currentAreas(async () => ({ roomId: 2, timestamp: Date.now() })), [2]);
  assert.deepEqual(await currentAreas(async () => ({ roomId: 2, timestamp: Date.now() - 120_000 })), []);
  assert.deepEqual(await currentAreas(async () => ({ roomId: 9 })), []);
  assert.deepEqual(await currentAreas(async () => { throw new Error('Karte'); }), []);
  assert.deepEqual(await currentAreas(() => assert.fail(), { state: 13 }), []);
});
