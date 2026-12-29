import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import axios, { AxiosError } from 'axios';

import register from '../dist/index.js';
import { registerMovaMatterVacuum } from '../dist/mova-matter.js';
import {
  CONNECT_RETRY_DELAYS_MS,
  createMovaRoomStore,
  getConnectRetryDelay,
} from '../dist/mova-start.js';

const flush = async () => {
  for (let i = 0; i < 50; i += 1) await new Promise(resolve => setImmediate(resolve));
};

function start(t, post) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let logins = 0;
  t.mock.method(axios, 'post', async url => {
    if (url.endsWith('/oauth/token')) logins += 1;
    return post(url, logins);
  });
  let Platform;
  register({ registerPlatform: (_p, _a, constructor) => { Platform = constructor; } });
  const events = {};
  const logs = [];
  const log = Object.fromEntries(['info', 'warn', 'error', 'debug']
    .map(level => [level, message => logs.push(message)]));
  const instance = new Platform(log, {
    platform: 'MovaVacuum', username: 'u', password: 'p',
  }, { on: (name, handler) => { events[name] = handler; } });
  let published = 0;
  instance.publishMatterVacuums = async () => { published += 1; };
  events.didFinishLaunching();
  return {
    events, logs, logins: () => logins, published: () => published,
  };
}

const offline = () => { throw new AxiosError('x', 'ENOTFOUND'); };
const answer = url => url.endsWith('/oauth/token')
  ? { data: { access_token: 'token', expires_in: 3600 } }
  : { data: { data: { page: { records: [{ did: '1', model: 'mova.vacuum.r9504a' }] } } } };

test('verbindet sich nach einem Cloud-Ausfall beim Start von selbst', async t => {
  const run = start(t, (url, logins) => logins <= 2 ? offline() : answer(url));
  await flush();
  assert.equal(run.published(), 0);
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(run.logins(), 2);
  assert.equal(run.published(), 0);
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(run.logins(), 3);
  assert.equal(run.published(), 1);
});

test('wiederholt eine abgelehnte Anmeldung niemals', async t => {
  for (const status of [401, 429]) {
    const run = start(t, () => {
      throw new AxiosError('x', 'ERR_BAD_REQUEST', {}, undefined, { status, data: {} });
    });
    await flush();
    t.mock.timers.tick(3_600_000);
    await flush();
    assert.equal(run.logins(), 1);
    t.mock.reset();
  }
});

test('Herunterfahren beendet die Wiederholungen', async t => {
  const run = start(t, offline);
  await flush();
  run.events.shutdown();
  t.mock.timers.tick(3_600_000);
  await flush();
  assert.equal(run.logins(), 1);
  assert.equal(run.published(), 0);
});

test('gleichzeitiges Speichern verliert keine Räume', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mova-'));
  t.after(() => rm(dir, { recursive: true }));
  const store = createMovaRoomStore(dir);
  await Promise.all(['1', '2', '3'].map(did =>
    store.save(did, [{ id: 3, name: `Küche ${did}`, mapId: 1 }])));
  for (const did of ['1', '2', '3']) {
    assert.equal((await store.load(did))[0].name, `Küche ${did}`);
  }
});

test('Wartezeiten wachsen bis zum Höchstwert', () => {
  assert.equal(getConnectRetryDelay(0), 15_000);
  assert.equal(getConnectRetryDelay(99), CONNECT_RETRY_DELAYS_MS.at(-1));
});

test('merkt sich Räume und verkraftet eine beschädigte Datei', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mova-'));
  t.after(() => rm(dir, { recursive: true }));
  const store = createMovaRoomStore(dir);
  assert.deepEqual(await store.load('1'), []);
  await store.save('1', [{ id: 3, name: 'Küche', mapId: 1 }]);
  assert.deepEqual(await store.load('1'), [{ id: 3, name: 'Küche', mapId: 1 }]);
  assert.deepEqual(await store.load('2'), []);
  await writeFile(join(dir, 'homebridge-mova-rooms.json'), '{kaputt');
  assert.deepEqual(await store.load('1'), []);
});

function matterApi() {
  const published = [];
  const updates = [];
  const events = {};
  return {
    published, updates, events,
    api: {
      isMatterEnabled: () => true,
      on: (name, handler) => { events[name] = handler; },
      matter: {
        uuid: { generate: value => value },
        deviceTypes: {},
        status: {},
        registerPlatformAccessories: async (_p, _n, list) => { published.push(...list); },
        updateAccessoryState: async (_u, cluster, state) => { updates.push([cluster, state]); },
      },
    },
  };
}
const log = { info() {}, warn() {}, error() {}, debug() {} };

test('nutzt die letzten bekannten Räume, wenn die Karte beim Start fehlt', async () => {
  const { api, published, events } = matterApi();
  let attempts = 0;
  await registerMovaMatterVacuum(api, log, {
    getMaps: async () => { attempts += 1; throw new Error('Karte fehlt'); },
    getVacuumStatus: async () => ({ state: 13, errorCode: 0 }),
  }, { did: '1', model: 'm' }, {
    load: async () => [{ id: 3, name: 'Küche', mapId: 1 }], save: async () => {},
  }, [0, 0]);
  events.shutdown();
  assert.equal(attempts, 3);
  assert.equal(published[0].clusters.serviceArea.supportedAreas[0].areaId, 3);
});

test('meldet einen festsitzenden Roboter mit Grund an Matter', async () => {
  const { api, updates, events } = matterApi();
  await registerMovaMatterVacuum(api, log, {
    getMaps: async () => ({ rooms: [] }),
    getVacuumStatus: async () => ({ state: 4, errorCode: 80 }),
  }, { did: '1', model: 'm' }, { load: async () => [], save: async () => {} }, []);
  events.shutdown();
  assert.deepEqual(updates.find(([cluster]) => cluster === 'rvcOperationalState')[1], {
    operationalState: 3, operationalError: { errorStateId: 65 },
  });
});
