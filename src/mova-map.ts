import { inflateSync } from 'node:zlib';

import type { MovaLanguage } from './mova-region.js';
import { text } from './mova-text.js';

export interface MovaRoom {
  id: number;
  name: string;
  mapId: number;
  // Only set when the rooms of several maps are combined.
  mapName?: string;
  type: number | null;
  index: number | null;
  cleaningSettings?: MovaRoomCleaningSettings;
}

export interface MovaRoomCleaningSettings {
  suctionLevel: number;
  waterVolume: number;
  cleaningTimes: number;
  order: number;
  cleaningMode?: number;
}

interface RoomNames {
  // Room types of the MOVA app, starting with type 1.
  types: readonly string[];
  unnamed: string;
  unnamedMap: string;
}

const ROOM_NAMES: Readonly<Record<MovaLanguage, RoomNames>> = {
  de: {
    types: [
      'Wohnzimmer', 'Schlafzimmer', 'Arbeitszimmer', 'Küche', 'Esszimmer',
      'Badezimmer', 'Balkon', 'Flur', 'Hauswirtschaftsraum',
      'Ankleidezimmer', 'Besprechungsraum', 'Büro', 'Fitnessbereich',
      'Freizeitbereich', 'Schlafzimmer',
    ],
    unnamed: 'Raum',
    unnamedMap: 'Karte',
  },
  en: {
    types: [
      'Living Room', 'Bedroom', 'Study', 'Kitchen', 'Dining Room',
      'Bathroom', 'Balcony', 'Corridor', 'Utility Room',
      'Walk-in Closet', 'Meeting Room', 'Office', 'Fitness Area',
      'Recreation Area', 'Bedroom',
    ],
    unnamed: 'Room',
    unnamedMap: 'Map',
  },
  fr: {
    types: [
      'Salon', 'Chambre', 'Bureau', 'Cuisine', 'Salle à manger',
      'Salle de bain', 'Balcon', 'Couloir', 'Buanderie',
      'Dressing', 'Salle de réunion', 'Espace de travail', 'Espace fitness',
      'Espace de loisirs', 'Chambre',
    ],
    unnamed: 'Pièce',
    unnamedMap: 'Carte',
  },
};

interface SegmentInformation {
  type?: unknown;
  index?: unknown;
  name?: unknown;
}

interface ExpandedMapData {
  seg_inf?: Record<string, SegmentInformation>;
  cleanset?: unknown;
  delsr?: unknown;
}

type MovaCleanset = Readonly<Record<string, unknown>>;

function decodeCustomRoomName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }

  try {
    return Buffer.from(value, 'base64').toString('utf8').trim();
  } catch {
    return '';
  }
}

function getRoomName(
  roomId: number,
  type: number | null,
  index: number | null,
  customName: string,
  language: MovaLanguage,
): string {
  if (type === 0 && customName) {
    return customName;
  }

  const predefinedName =
    type === null ? undefined : ROOM_NAMES[language].types[type - 1];

  if (!predefinedName) {
    return `${ROOM_NAMES[language].unnamed} ${roomId}`;
  }

  return index !== null && index > 0
    ? `${predefinedName} ${index + 1}`
    : predefinedName;
}

function decodeCleanset(value: unknown): MovaCleanset {
  let decoded = value;

  if (typeof decoded === 'string') {
    try {
      decoded = JSON.parse(decoded) as unknown;
    } catch {
      return {};
    }
  }

  if (
    !decoded
    || typeof decoded !== 'object'
    || Array.isArray(decoded)
  ) {
    return {};
  }

  return decoded as MovaCleanset;
}

function decodeRoomCleaningSettings(
  value: unknown,
): MovaRoomCleaningSettings | undefined {
  if (!Array.isArray(value) || value.length < 4) {
    return undefined;
  }

  const suctionLevel = value[0];
  const encodedWaterVolume = value[1];
  const cleaningTimes = value[2];
  const order = value[3];
  const cleaningMode = value.length > 4
    ? value[4]
    : undefined;

  if (
    typeof suctionLevel !== 'number'
    || !Number.isInteger(suctionLevel)
    || suctionLevel < 0
    || typeof encodedWaterVolume !== 'number'
    || !Number.isInteger(encodedWaterVolume)
    || encodedWaterVolume < 1
    || typeof cleaningTimes !== 'number'
    || !Number.isInteger(cleaningTimes)
    || cleaningTimes < 1
    || typeof order !== 'number'
    || !Number.isInteger(order)
    || order < 0
    || (
      cleaningMode !== undefined
      && (
        typeof cleaningMode !== 'number'
        || !Number.isInteger(cleaningMode)
        || cleaningMode < 0
        || cleaningMode > 3
      )
    )
  ) {
    return undefined;
  }

  return {
    suctionLevel,
    waterVolume: encodedWaterVolume - 1,
    cleaningTimes,
    order,
    ...(cleaningMode === undefined ? {} : { cleaningMode }),
  };
}

export interface MovaStoredMap {
  id: number;
  // Only the map of the floor with the station contains its position.
  hasStation: boolean;
  rooms: MovaRoom[];
}

export function decodeMovaRooms(
  encodedMap: string,
  language: MovaLanguage = 'de',
): MovaRoom[] {
  return decodeMovaMap(encodedMap, language).rooms;
}

const UNKNOWN_POSITION = 32767;

export function decodeMovaMap(
  encodedMap: string,
  language: MovaLanguage = 'de',
): MovaStoredMap {
  if (!encodedMap || encodedMap.includes(',')) {
    throw new Error(
      text(
        'Das Format der gespeicherten MOVA-Karte wird nicht unterstützt.',
        'The format of the saved MOVA map is not supported.',
      ),
    );
  }

  const normalized = encodedMap
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const compressed = Buffer.from(normalized, 'base64');
  const map = inflateSync(compressed);

  if (map.length < 27) {
    throw new Error(text('Die MOVA-Karte ist unvollständig.', 'The MOVA map is incomplete.'));
  }

  const mapId = map.readInt16LE(0);
  const frameType = map.readInt8(4);
  const width = map.readInt16LE(19);
  const height = map.readInt16LE(21);
  const pixelCount = width * height;
  const metadataOffset = 27 + pixelCount;

  if (
    frameType !== 73
    || width <= 0
    || height <= 0
    || map.length < metadataOffset
  ) {
    throw new Error(
      text(
        'Die MOVA-Karte enthält kein vollständiges Raumabbild.',
        'The MOVA map contains no complete room image.',
      ),
    );
  }

  let expandedData: ExpandedMapData = {};
  const metadataText = map
    .subarray(metadataOffset)
    .toString('utf8')
    .replace(/\0+$/u, '')
    .trim();

  if (metadataText) {
    try {
      expandedData = JSON.parse(metadataText) as ExpandedMapData;
    } catch {
      expandedData = {};
    }
  }

  const roomIds = new Set<number>();
  const cleanset = decodeCleanset(expandedData.cleanset);
  // Rooms that are hidden in the MOVA app.
  const hiddenRoomIds = new Set(
    Array.isArray(expandedData.delsr) ? expandedData.delsr.map(Number) : [],
  );

  for (let offset = 27; offset < metadataOffset; offset += 1) {
    const roomId = map[offset] & 0x3f;

    if (roomId > 0 && roomId < 62 && !hiddenRoomIds.has(roomId)) {
      roomIds.add(roomId);
    }
  }

  const rooms = withUniqueRoomNames([...roomIds]
    .sort((a, b) => a - b)
    .map((roomId): MovaRoom => {
      const segment = expandedData.seg_inf?.[String(roomId)];
      const numericType = Number(segment?.type);
      const numericIndex = Number(segment?.index);
      const type = Number.isInteger(numericType)
        ? numericType
        : null;
      const index = Number.isInteger(numericIndex)
        ? numericIndex
        : null;
      const customName = decodeCustomRoomName(segment?.name);
      const cleaningSettings = decodeRoomCleaningSettings(
        cleanset[String(roomId)],
      );

      return {
        id: roomId,
        name: getRoomName(
          roomId,
          type,
          index,
          customName,
          language,
        ),
        mapId,
        type,
        index,
        ...(cleaningSettings ? { cleaningSettings } : {}),
      };
    }));

  return {
    id: mapId,
    hasStation: map.readInt16LE(11) !== UNKNOWN_POSITION
      && map.readInt16LE(13) !== UNKNOWN_POSITION,
    rooms,
  };
}

// Matter rejects the whole vacuum when two rooms have the same name.
export function withUniqueRoomNames(rooms: readonly MovaRoom[]): MovaRoom[] {
  const takenNames = new Set(rooms.map(room => room.name));
  const usedNames = new Set<string>();

  return rooms.map(room => {
    let name = room.name;

    for (let number = 2; usedNames.has(name); number += 1) {
      const numberedName = `${room.name} ${number}`;

      if (!takenNames.has(numberedName)) {
        name = numberedName;
        takenNames.add(name);
      }
    }

    usedNames.add(name);
    return name === room.name ? room : { ...room, name };
  });
}

const MAX_MAP_NAME_LENGTH = 60;

// Combines the rooms of several floors. Rooms with the same name on different
// maps get the name of their map, so they can be told apart in every app.
export function combineMovaMaps(
  maps: ReadonlyArray<Pick<MovaStoredMap, 'id' | 'rooms'> & { name?: string }>,
  language: MovaLanguage = 'de',
): MovaRoom[] {
  // MOVA changes the order of the list with the active map.
  const usableMaps = [...new Map(
    maps
      .filter(map => map.rooms.length > 0)
      .map(map => [map.id, map]),
  ).values()].sort((a, b) => a.id - b.id);

  if (usableMaps.length < 2) {
    return usableMaps[0]?.rooms ?? [];
  }

  const mapCountByRoomName = new Map<string, number>();

  for (const { name } of usableMaps.flatMap(map => map.rooms)) {
    mapCountByRoomName.set(name, (mapCountByRoomName.get(name) ?? 0) + 1);
  }

  const usedMapNames = new Set<string>();

  return withUniqueRoomNames(usableMaps.flatMap(({ name, rooms }, index) => {
    const baseName = name?.trim().slice(0, MAX_MAP_NAME_LENGTH).trim()
      || `${ROOM_NAMES[language].unnamedMap} ${index + 1}`;
    let mapName = baseName;

    for (let number = 2; usedMapNames.has(mapName); number += 1) {
      mapName = `${baseName} ${number}`;
    }

    usedMapNames.add(mapName);

    return rooms.map(room => ({
      ...room,
      mapName,
      name: mapCountByRoomName.get(room.name)! > 1
        ? `${room.name} (${mapName})`
        : room.name,
    }));
  }));
}

export interface MovaRobotLocation {
  roomId: number;
  timestamp?: number;
}

// Reads the room below the vacuum from a live map. Unlike a saved map, a live
// map stores the room number in the upper six bits of each pixel.
export function decodeMovaRobotLocation(
  encodedMap: string,
): MovaRobotLocation | undefined {
  const map = inflateSync(Buffer.from(
    encodedMap.replace(/-/g, '+').replace(/_/g, '/'),
    'base64',
  ));

  if (map.length < 27 || map.readInt8(4) !== 73) {
    return undefined;
  }

  const gridSize = map.readInt16LE(17);
  const width = map.readInt16LE(19);
  const height = map.readInt16LE(21);
  const metadataOffset = 27 + width * height;

  if (
    gridSize <= 0
    || width <= 0
    || height <= 0
    || map.length < metadataOffset
  ) {
    return undefined;
  }

  const column = Math.floor(
    (map.readInt16LE(5) - map.readInt16LE(23)) / gridSize,
  );
  const row = Math.floor(
    (map.readInt16LE(7) - map.readInt16LE(25)) / gridSize,
  );

  if (column < 0 || row < 0 || column >= width || row >= height) {
    return undefined;
  }

  const roomId = map[27 + row * width + column]! >> 2;

  if (roomId < 1 || roomId > 61) {
    return undefined;
  }

  let metadata: { sa?: unknown; timestamp_ms?: unknown } = {};

  try {
    metadata = JSON.parse(
      map.subarray(metadataOffset).toString('utf8').replace(/\0+$/u, ''),
    ) as typeof metadata;
  } catch {
    // The position is still usable without the additional data.
  }

  // Rooms that are only crossed on the way are not being cleaned.
  const orderedRoomIds = Array.isArray(metadata.sa)
    ? metadata.sa.map(entry => Number(Array.isArray(entry) ? entry[0] : entry))
    : [];

  if (orderedRoomIds.length > 0 && !orderedRoomIds.includes(roomId)) {
    return undefined;
  }

  const timestamp = Number(metadata.timestamp_ms);

  return {
    roomId,
    ...(Number.isFinite(timestamp) && timestamp > 0 ? { timestamp } : {}),
  };
}

export function mergeMovaRoomCleaningSettings(
  storedRooms: readonly MovaRoom[],
  currentRooms: readonly MovaRoom[],
): MovaRoom[] {
  const currentRoomById = new Map(
    currentRooms.map(room => [room.id, room]),
  );

  const mergedRooms = storedRooms.map(room => {
    const currentRoom = currentRoomById.get(room.id);

    return {
      ...room,
      ...(currentRoom?.cleaningSettings
        ? { cleaningSettings: currentRoom.cleaningSettings }
        : {}),
    };
  });

  const storedRoomIds = new Set(
    storedRooms.map(room => room.id),
  );

  for (const currentRoom of currentRooms) {
    if (!storedRoomIds.has(currentRoom.id)) {
      mergedRooms.push(currentRoom);
    }
  }

  return mergedRooms;
}
