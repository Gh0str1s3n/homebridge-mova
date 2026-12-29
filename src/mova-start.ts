import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { MovaRoom } from './mova-map.js';
import { MovaCloudError } from './mova-errors.js';
import { MovaConfigurationError } from './mova-region.js';

export const CONNECT_RETRY_DELAYS_MS = [
  15_000,
  30_000,
  60_000,
  120_000,
  300_000,
  600_000,
  900_000,
] as const;

export function getConnectRetryDelay(attempt: number): number {
  return CONNECT_RETRY_DELAYS_MS[
    Math.min(attempt, CONNECT_RETRY_DELAYS_MS.length - 1)
  ]!;
}

// Failed logins can lock a MOVA account. A login is therefore only repeated
// when MOVA could not be reached or had a server problem, never when it
// answered with a rejection or a rate limit.
export function isRetryableConnectError(error: unknown): boolean {
  if (error instanceof MovaConfigurationError) {
    return false;
  }

  if (!(error instanceof MovaCloudError)) {
    return true;
  }

  if (error.diagnostic.operation !== 'login') {
    return true;
  }

  const status = error.diagnostic.httpStatus;

  if (typeof status === 'number') {
    return status === 408 || status >= 500;
  }

  return error.diagnostic.networkCode !== undefined;
}

export interface MovaRoomStore {
  load(did: string | number): Promise<MovaRoom[]>;
  save(did: string | number, rooms: readonly MovaRoom[]): Promise<void>;
}

// Matter fixes the rooms of a vacuum when it is published. The last known rooms
// keep the room selection in Apple Home when the map is unavailable at startup.
export function createMovaRoomStore(storagePath: string): MovaRoomStore {
  const file = join(storagePath, 'homebridge-mova-rooms.json');

  // Several vacuums can save their rooms at the same time.
  let lastSave: Promise<void> = Promise.resolve();

  const readAll = async (): Promise<Record<string, unknown>> => {
    try {
      const content: unknown = JSON.parse(await readFile(file, 'utf8'));
      return content && typeof content === 'object' && !Array.isArray(content)
        ? content as Record<string, unknown>
        : {};
    } catch {
      return {};
    }
  };

  return {
    async load(did) {
      const rooms = (await readAll())[String(did)];

      return Array.isArray(rooms)
        ? rooms.filter((room): room is MovaRoom =>
          Number.isInteger(room?.id)
          && Number.isInteger(room?.mapId)
          && typeof room?.name === 'string')
        : [];
    },

    save(did, rooms) {
      const saved = lastSave.then(async () => {
        const content = await readAll();
        content[String(did)] = rooms.map(({ id, name, mapId, mapName }) => ({
          id,
          name,
          mapId,
          ...(mapName === undefined ? {} : { mapName }),
        }));
        await writeFile(file, `${JSON.stringify(content, null, 2)}\n`, {
          mode: 0o600,
        });
      });

      lastSave = saved.catch(() => undefined);
      return saved;
    },
  };
}
