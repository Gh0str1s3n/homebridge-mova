import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import {
  decodeMovaRooms,
  mergeMovaRoomCleaningSettings,
  withUniqueRoomNames,
} from '../dist/mova-map.js';

function createEncodedMap(metadata) {
  const width = 3;
  const height = 1;
  const buffer = Buffer.alloc(27 + width * height);

  buffer.writeInt16LE(42, 0);
  buffer.writeInt8(73, 4);
  buffer.writeInt16LE(width, 19);
  buffer.writeInt16LE(height, 21);
  buffer.set([1, 2, 3], 27);

  const expanded = Buffer.concat([
    buffer,
    Buffer.from(JSON.stringify(metadata)),
  ]);

  return deflateSync(expanded).toString('base64');
}

test('Standardnamen folgen der Sprache, eigene Namen bleiben', () => {
  const map = createEncodedMap({
    seg_inf: {
      1: { type: 4, index: 0 },
      2: { type: 2, index: 1 },
      3: { type: 0, name: Buffer.from('Kinderzimmer').toString('base64') },
    },
  });
  const names = language => decodeMovaRooms(map, language).map(room => room.name);
  assert.deepEqual(names(undefined), ['Küche', 'Schlafzimmer 2', 'Kinderzimmer']);
  assert.deepEqual(names('en'), ['Kitchen', 'Bedroom 2', 'Kinderzimmer']);
  assert.deepEqual(names('fr'), ['Cuisine', 'Chambre 2', 'Kinderzimmer']);
  const unnamed = createEncodedMap({});
  assert.equal(decodeMovaRooms(unnamed, 'de')[0].name, 'Raum 1');
  assert.equal(decodeMovaRooms(unnamed, 'en')[0].name, 'Room 1');
  assert.equal(decodeMovaRooms(unnamed, 'fr')[0].name, 'Pièce 1');

  const allTypes = language => Array.from({ length: 15 }, (_, index) => decodeMovaRooms(
    createEncodedMap({ seg_inf: { 1: { type: index + 1, index: 0 } } }), language,
  )[0].name);
  for (const language of ['de', 'en', 'fr']) {
    assert.equal(allTypes(language).some(name => / 1$/.test(name)), false);
  }
});

test('in der MOVA-App ausgeblendete Räume werden weggelassen', () => {
  const ids = delsr => decodeMovaRooms(createEncodedMap({ delsr })).map(room => room.id);
  assert.deepEqual(ids([2]), [1, 3]);
  assert.deepEqual(ids(['1', 3]), [2]);
  for (const nothingHidden of [undefined, null, [], 'x']) {
    assert.deepEqual(ids(nothingHidden), [1, 2, 3]);
  }
});

test('gleichnamige Räume werden nummeriert', () => {
  const name = Buffer.from('Bathroom').toString('base64');
  const rooms = decodeMovaRooms(createEncodedMap({
    seg_inf: { 1: { type: 0, name }, 2: { type: 0, name }, 3: { type: 4, index: 0 } },
  }));
  assert.deepEqual(rooms.map(room => [room.id, room.name]), [
    [1, 'Bathroom'], [2, 'Bathroom 2'], [3, 'Küche'],
  ]);

  const unique = names => withUniqueRoomNames(
    names.map((roomName, id) => ({ id, name: roomName })),
  ).map(room => room.name);
  assert.deepEqual(unique(['Bad', 'Bad', 'Bad 2', 'Bad']), ['Bad', 'Bad 3', 'Bad 2', 'Bad 4']);
  assert.deepEqual(unique(['Bad', 'Flur']), ['Bad', 'Flur']);
});

test('liest individuelle Reinigungswerte aus MOVA cleanset', () => {
  const encodedMap = createEncodedMap({
    seg_inf: {
      1: { type: 4, index: 0 },
      2: { type: 12, index: 0 },
      3: { type: 6, index: 0 },
    },
    cleanset: {
      1: [3, 4, 2, 1, 2],
      2: [2, 1, 1, 2, 0],
      3: [1, 3, 1, 3, 1],
    },
  });

  const rooms = decodeMovaRooms(encodedMap);

  assert.deepEqual(
    rooms.map(room => room.cleaningSettings),
    [
      {
        suctionLevel: 3,
        waterVolume: 3,
        cleaningTimes: 2,
        order: 1,
        cleaningMode: 2,
      },
      {
        suctionLevel: 2,
        waterVolume: 0,
        cleaningTimes: 1,
        order: 2,
        cleaningMode: 0,
      },
      {
        suctionLevel: 1,
        waterVolume: 2,
        cleaningTimes: 1,
        order: 3,
        cleaningMode: 1,
      },
    ],
  );
});

test('unterstützt cleanset als JSON-String', () => {
  const encodedMap = createEncodedMap({
    cleanset: JSON.stringify({
      1: [2, 2, 1, 0, 0],
    }),
  });

  const rooms = decodeMovaRooms(encodedMap);

  assert.equal(rooms[0].cleaningSettings?.cleaningMode, 0);
  assert.equal(rooms[0].cleaningSettings?.waterVolume, 1);
});

test('ignoriert beschädigte cleanset-Werte sicher', () => {
  const encodedMap = createEncodedMap({
    cleanset: {
      1: [2, 0, 0, -1, null],
    },
  });

  const rooms = decodeMovaRooms(encodedMap);

  assert.equal(rooms[0].cleaningSettings, undefined);
});

test('führt Namen der gespeicherten Karte mit aktiven Raumwerten zusammen', () => {
  const storedRooms = [
    {
      id: 1,
      name: 'Küche',
      mapId: 42,
      type: 4,
      index: 0,
    },
  ];
  const currentRooms = [
    {
      id: 1,
      name: 'Raum 1',
      mapId: 42,
      type: null,
      index: null,
      cleaningSettings: {
        suctionLevel: 3,
        waterVolume: 2,
        cleaningTimes: 1,
        order: 0,
        cleaningMode: 0,
      },
    },
  ];

  assert.deepEqual(
    mergeMovaRoomCleaningSettings(storedRooms, currentRooms),
    [
      {
        ...storedRooms[0],
        cleaningSettings: currentRooms[0].cleaningSettings,
      },
    ],
  );
});
