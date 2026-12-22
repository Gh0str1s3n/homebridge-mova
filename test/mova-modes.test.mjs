import assert from 'node:assert/strict';
import test from 'node:test';

import { getReportedMode, modeUsesMop, MOVA_CLEANING_MODES } from '../dist/mova-modes.js';
import { MovaRunProgress } from '../dist/mova-progress.js';
import { MovaRoomSettings } from '../dist/mova-room-settings.js';
import { registerMovaMatterVacuum } from '../dist/mova-matter.js';

test('jeder Modus ist eindeutig und enthält Saugen oder Wischen', () => {
  const signature = ({ modeTags }) => modeTags.map(tag => tag.value).sort().join();
  assert.equal(new Set(MOVA_CLEANING_MODES.map(signature)).size, 7);
  assert.equal(new Set(MOVA_CLEANING_MODES.map(entry => entry.label)).size, 7);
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
    [{ cleaningModeRaw: 5120, suctionLevel: 0, customizedCleaning: 1 }, 2],
    [{ suctionLevel: 0 }, undefined],
  ]) {
    assert.equal(getReportedMode(status), mode, JSON.stringify(status));
  }
  assert.deepEqual([0, 1, 2, 4, 5, 6, 7].filter(modeUsesMop), [1, 2, 6, 7]);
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
  const cloud = {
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
  };
  const settings = new MovaRoomSettings(cloud, '1');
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
  }, { info() {}, warn() {}, error() {}, debug() {} }, cloud, { did: '1', model: 'm' }, { load: async () => [], save: async () => {} }, [], settings);
  events.shutdown();
  return {
    calls, state, accessory, settings,
    setStatus: next => { status = next; },
    handlers: accessory.handlers,
    changeMode: newMode => accessory.handlers.rvcCleanMode.changeToMode({ newMode }),
  };
}

const idle = { state: 13, taskStatus: 0, cleaningModeRaw: 5120, suctionLevel: 2, waterVolume: 2, customizedCleaning: 0 };

test('Schalter: Start nutzt die Raumeinstellungen, eine Moduswahl schaltet sie aus', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { calls, state, handlers, changeMode, settings } = await setup(idle);
  const seen = [];
  settings.onChange(active => seen.push(active));
  await settings.runInOrder(() => settings.write(true));
  await handlers.serviceArea.selectAreas({ newAreas: [2, 3] });
  t.mock.timers.tick(10_000);
  await handlers.rvcRunMode.changeToMode({ newMode: 1 });
  assert.deepEqual(calls.splice(0), [
    ['custom', true], ['custom', true], ['wait', true],
    ['rooms', [2, 3], [[2, 1, 2, 2, 1], [3, 1, 2, 2, 2]]],
  ]);
  assert.deepEqual(state.serviceArea.progress, [{ areaId: 2, status: 0 }, { areaId: 3, status: 0 }]);
  t.mock.timers.tick(10_000);
  await changeMode(0);
  assert.deepEqual(calls.splice(0), [['custom', false], ['mode', 0]]);
  assert.deepEqual(seen, [true, false]);
});

test('Szene: Schalter gewinnt, egal in welcher Reihenfolge', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  for (const switchFirst of [true, false]) {
    const { settings, changeMode } = await setup(idle);
    const steps = [() => settings.runInOrder(() => settings.write(true)), () => changeMode(2)];
    await Promise.all((switchFirst ? steps : steps.reverse()).map(step => step()));
    assert.equal(settings.isActive(), true);
  }
});

test('übernimmt Änderungen aus der MOVA-App, aber keine veralteten Werte', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { settings } = await setup({ ...idle, customizedCleaning: 1 });
  assert.equal(settings.isActive(), true);
  await settings.runInOrder(() => settings.write(false));
  settings.report(1);
  assert.equal(settings.isActive(), false);
  t.mock.timers.tick(20_000);
  settings.report(1);
  assert.equal(settings.isActive(), true);
  settings.report(undefined);
  assert.equal(settings.isActive(), true);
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
  await assert.rejects(changeMode(3), RangeError);
});
