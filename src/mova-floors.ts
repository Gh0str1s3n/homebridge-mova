import type { MovaCloud, MovaDevice, MovaMaps, MovaRoom } from './mova-cloud.js';
import { text } from './mova-text.js';

const AREAS_PER_MAP = 100;
const MAP_CHECK_ATTEMPTS = 8;
const MAP_CHECK_DELAY_MS = 2_000;

// Charging, or fully charged in the station.
const STATION_CHARGING_STATUSES = [1, 3];

export interface MovaArea {
  // The room in Matter; the room numbers of MOVA repeat on every map.
  areaId: number;
  room: MovaRoom;
}

type LoadedMaps = Pick<MovaMaps, 'rooms'> & Partial<MovaMaps>;

// Connects the rooms in Apple Home with the maps of the vacuum, and makes sure
// that a cleaning uses the right map.
export class MovaFloors {
  readonly areas: readonly MovaArea[];
  readonly maps: ReadonlyArray<{ mapId: number; name: string }>;
  // Is also true when only one of the maps has rooms.
  readonly hasSeveralMaps: boolean;
  private activeMapId?: number;
  private stationMapId?: number;

  constructor(
    private readonly cloud: Pick<
      MovaCloud, 'getMaps' | 'getVacuumStatus' | 'selectMap'
    >,
    private readonly device: MovaDevice,
    { rooms, mapCount = 0, currentMapId, stationMapId }: LoadedMaps,
    private readonly checkDelayMs = MAP_CHECK_DELAY_MS,
  ) {
    const names = new Map(
      rooms.map(room => [room.mapId, room.mapName ?? 'Zuhause']),
    );

    this.maps = [...names].map(([mapId, name]) => ({ mapId, name }));
    this.hasSeveralMaps = Math.max(mapCount, names.size) > 1;
    this.activeMapId = this.hasSeveralMaps ? currentMapId : rooms[0]?.mapId;
    this.stationMapId = stationMapId;
    // With rooms on one map the numbers stay as they were in earlier versions.
    this.areas = rooms.map(room => ({
      areaId: names.size > 1
        ? room.mapId * AREAS_PER_MAP + room.id
        : room.id,
      room,
    }));
  }

  get activeMapName(): string {
    return this.getMapName(this.activeMapId);
  }

  getArea(areaId: number): MovaArea | undefined {
    return this.areas.find(area => area.areaId === areaId);
  }

  getRooms(areaIds: readonly number[]): MovaRoom[] {
    return areaIds.flatMap(areaId => this.getArea(areaId)?.room ?? []);
  }

  areOnOneMap(areaIds: readonly number[]): boolean {
    return new Set(this.getRooms(areaIds).map(room => room.mapId)).size <= 1;
  }

  // The area of a room the vacuum reports, which is always on the active map.
  findActiveArea(roomId: number): number | undefined {
    return this.areas.find(({ room }) =>
      room.id === roomId && room.mapId === this.activeMapId)?.areaId;
  }

  getActiveAreaIds(): number[] {
    return this.areas
      .filter(({ room }) => room.mapId === this.activeMapId)
      .map(({ areaId }) => areaId);
  }

  // The map can be changed in the MOVA app at any time.
  async refresh(): Promise<void> {
    if (!this.hasSeveralMaps) {
      return;
    }

    this.activeMapId = undefined;
    const { currentMapId, stationMapId } = await this.cloud.getMaps(this.device);

    this.activeMapId = currentMapId;
    this.stationMapId = stationMapId;
  }

  // Must run before every start. Room numbers repeat on every map, so with the
  // wrong one the vacuum cleans a different room, or gets lost and does not
  // find its station. Returns the name of the map if it was not active before.
  prepare(areaIds: readonly number[]): Promise<string | undefined> {
    return this.prepareMap(this.getRooms(areaIds)[0]?.mapId);
  }

  // The same for the rooms of a preset, which have the numbers of MOVA.
  async prepareRooms(
    roomIds: readonly number[],
    mapId?: number,
  ): Promise<string | undefined> {
    if (!this.hasSeveralMaps) {
      return undefined;
    }

    // Presets of earlier versions do not name their map. It is only certain
    // when no other map has the same room numbers.
    const matches = this.maps.filter(map => (mapId === undefined
      ? roomIds.every(roomId => this.areas.some(({ room }) =>
        room.id === roomId && room.mapId === map.mapId))
      : map.mapId === mapId));

    if (matches.length !== 1) {
      throw new Error(
        text(
          'Die Karte dieser Räume ist nicht eindeutig oder nicht mehr vorhanden. '
          + 'Bitte die Räume in den Plugin-Einstellungen neu laden, aus dem '
          + 'Preset entfernen und wieder hinzufügen.',
          'The map of these rooms is not clear or no longer exists. Please load '
          + 'the rooms again in the plugin settings, remove them from the preset '
          + 'and add them again.',
        ),
      );
    }

    return this.prepareMap(matches[0]!.mapId);
  }

  private async prepareMap(
    selectedMapId: number | undefined,
  ): Promise<string | undefined> {
    if (!this.hasSeveralMaps) {
      return undefined;
    }

    const { chargingStatus, taskStatus } =
      await this.cloud.getVacuumStatus(this.device.did);
    const isRunning = (taskStatus ?? 0) > 0;
    const isInStation = !isRunning
      && STATION_CHARGING_STATUSES.includes(chargingStatus ?? 0);

    try {
      await this.refresh();
    } catch (error: unknown) {
      // Without rooms and away from the station, nothing depends on the map.
      if (selectedMapId === undefined && !isInStation) {
        return undefined;
      }

      throw error;
    }

    // In the station the vacuum is on that floor, whatever map is active.
    const stationMapId = isInStation ? this.stationMapId : undefined;
    const mapId = selectedMapId ?? stationMapId;

    if (mapId === undefined) {
      return undefined;
    }

    const wasActive = mapId === this.activeMapId;

    if (isRunning) {
      if (wasActive) {
        return undefined;
      }

      throw new Error(
        text(
          'Während einer Reinigung kann die Karte nicht gewechselt werden.',
          'The map cannot be changed during a cleaning.',
        ),
      );
    }

    if (stationMapId !== undefined && mapId !== stationMapId) {
      throw new Error(
        text(
          'Der Saugroboter steht in der Station auf einer anderen Karte. '
          + `Für „${this.getMapName(mapId)}“ muss er zuerst dorthin getragen werden.`,
          'The vacuum is in its station on another map. '
          + `To clean "${this.getMapName(mapId)}", carry it there first.`,
        ),
      );
    }

    // The active map in the list of MOVA can be outdated. The map is therefore
    // also selected when it already seems to be active, which changes nothing
    // in the vacuum if it is.
    await this.activate(mapId);
    return wasActive ? undefined : this.getMapName(mapId);
  }

  private async activate(mapId: number): Promise<void> {
    await this.cloud.selectMap(this.device.did, mapId);

    for (let attempt = 0; attempt < MAP_CHECK_ATTEMPTS; attempt += 1) {
      await new Promise<void>(resolve => {
        setTimeout(resolve, this.checkDelayMs);
      });
      await this.refresh().catch(() => undefined);

      if (this.activeMapId === mapId) {
        return;
      }
    }

    throw new Error(
      text(
        `Die Karte „${this.getMapName(mapId)}“ konnte nicht aktiviert werden. `
        + 'Die Reinigung wurde nicht gestartet.',
        `The map "${this.getMapName(mapId)}" could not be activated. `
        + 'The cleaning was not started.',
      ),
    );
  }

  private getMapName(mapId: number | undefined): string {
    return this.maps.find(map => map.mapId === mapId)?.name
      ?? (mapId === undefined ? text('unbekannt', 'unknown') : text(
        `Karte ${mapId}`,
        `map ${mapId}`,
      ));
  }
}
