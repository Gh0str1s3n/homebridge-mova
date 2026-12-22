import assert from 'node:assert/strict';
import test from 'node:test';

import { getReportedMode, modeUsesMop, MOVA_CLEANING_MODES } from '../dist/mova-modes.js';
import { MovaRunProgress } from '../dist/mova-progress.js';
import { registerMovaMatterVacuum } from '../dist/mova-matter.js';

test('jeder Modus ist eindeutig und enthält Saugen oder Wischen', () => {
  const signature = ({ modeTags }) => modeTags.map(tag => tag.value).sort().join();
  assert.equal(new Set(MOVA_CLEANING_MODES.map(signature)).size, 8);
  assert.equal(new Set(MOVA_CLEANING_MODES.map(entry => entry.label)).size, 8);
  assert.ok(MOVA_CLEANING_MODES.every(entry => entry.modeTags.some(tag => tag.value > 16384)));
});

test('erkennt Raumeinstellungen und Saugstufen am Roboterstatus', () => {
  for (const [status, mode] of [
    [{ cleaningModeRaw: 5120, suctionLevel: 2, customizedCleaning: 0 }, 2],
    [{ cleaningModeRaw: 5120, suctionLevel: 0 }, 6],
    [{ cleaningModeRaw: 5120, suctionLevel: 3 }, 7],
    [{ cleaningModeRaw: 5122, suctionLevel: 1 }, 0],
    [{ cleaningModeRaw: 5122, suctionLevel: 0 }, 4],
    [{ cleaningModeRaw: 5122, suctionLevel: 3 }, 5],
    [{ cleaningModeRaw: 5121, suctionLevel: 0 }, 1],
    [{ cleaningModeRaw: 5120, suctionLevel: 0, customizedCleaning: 1 }, 3],
    [{ suctionLevel: 0 }, undefined],
  ]) {
    assert.equal(getReportedMode(status), mode, JSON.stringify(status));
  }
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].filter(modeUsesMop), [1, 2, 3, 6, 7]);
});

test('Raumfortschritt: durchquert, erledigt, übersprungen', () => {
  const run = new MovaRunProgress();
  run.start([2, 3, 4]);
  run.visit(2);
  run.visit(3);
  assert.deepEqual(run.list().map(entry => entry.status), [0, 1, 0]);
  run.visit(3);
  run.visit(2);
  assert.deepEqual(run.list().map(entry => entry.status), [1, 3, 0]);
  run.finish(false);
  assert.deepEqual(run.list().map(entry => entry.status), [3, 3, 2]);

  run.start([2, 3]);
  run.visit(2);
  run.finish(true);
  assert.deepEqual(run.list().map(entry => entry.status), [2, 2]);

  run.start([2]);
  run.finish(false);
  assert.deepEqual(run.list(), []);
});

async function setup(first) {
  const calls = [];
  const state = {};
  const events = {};
  let status = first;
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
    getRooms: async () => [{ id: 2, name: 'Flur', mapId: 1 }, { id: 3, name: 'Küche', mapId: 1 }],
    getVacuumStatus: async () => status,
    getRobotLocation: async () => ({ roomId: 2 }),
    setCustomizedCleaning: record('custom'),
    waitForCustomizedCleaning: record('wait'),
    setCleaningMode: record('mode'),
    setSuctionLevel: record('suction'),
    startRoomCleaning: record('rooms'),
    startCleaning: record('all'),
    returnToDock: record('dock'),
  }, { did: '1', model: 'm' }, { load: async () => [], save: async () => {} });
  events.shutdown();
  return {
    calls, state, accessory,
    setStatus: next => { status = next; },
    handlers: accessory.handlers,
    changeMode: newMode => accessory.handlers.rvcCleanMode.changeToMode({ newMode }),
  };
}

const idle = { state: 13, taskStatus: 0, cleaningModeRaw: 5120, suctionLevel: 2, waterVolume: 2, customizedCleaning: 0 };

test('Raummodus schaltet die Raumeinstellungen ein und lässt den Rest unberührt', async () => {
  const { calls, state, handlers, changeMode, accessory } = await setup(idle);
  assert.deepEqual(accessory.clusters.serviceArea.progress, []);
  await changeMode(3);
  assert.deepEqual(calls, [['custom', true]]);
  assert.equal(state.rvcCleanMode.currentMode, 3);
  await handlers.serviceArea.selectAreas({ newAreas: [2, 3] });
  await handlers.rvcRunMode.changeToMode({ newMode: 1 });
  assert.deepEqual(calls.slice(1), [
    ['custom', true], ['wait', true], ['rooms', [2, 3], [[2, 1, 2, 2, 1], [3, 1, 2, 2, 2]]],
  ]);
  assert.deepEqual(state.serviceArea.progress, [{ areaId: 2, status: 0 }, { areaId: 3, status: 0 }]);
  await handlers.rvcOperationalState.goHome();
});

test('Saugstufen werden gesetzt und danach auf den vorherigen Wert zurückgestellt', async () => {
  const { calls, changeMode, handlers } = await setup(idle);
  await changeMode(0);
  assert.deepEqual(calls.splice(0), [['custom', false], ['mode', 0]]);
  await changeMode(5);
  assert.deepEqual(calls.splice(0), [['custom', false], ['mode', 0], ['suction', 3]]);
  await changeMode(2);
  assert.deepEqual(calls.splice(0), [['custom', false], ['mode', 2], ['suction', 2]]);
  await changeMode(6);
  await handlers.serviceArea.selectAreas({ newAreas: [2] });
  calls.length = 0;
  await handlers.rvcRunMode.changeToMode({ newMode: 1 });
  assert.deepEqual(calls.at(-1), ['rooms', [2], [[2, 1, 0, 2, 1]]]);
  await assert.rejects(changeMode(8), RangeError);
});
