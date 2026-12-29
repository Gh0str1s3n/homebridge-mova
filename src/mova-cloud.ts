import axios from 'axios';
import { createCipheriv, createHash } from 'node:crypto';
import { MovaCloudError, type MovaCloudOperation } from './mova-errors.js';
import {
  resolveMovaRegion,
  type MovaRegionOptions,
  type MovaRegionSettings,
} from './mova-region.js';
import { text } from './mova-text.js';

import {
  combineMovaMaps,
  decodeMovaMap,
  decodeMovaRobotLocation,
  decodeMovaRooms,
  mergeMovaRoomCleaningSettings,
  type MovaRobotLocation,
  type MovaRoom,
} from './mova-map.js';
import {
  createStandardRoomCleaningSelections,
  type MovaRoomCleaningSelection,
} from './mova-cleaning.js';

export type { MovaRoom } from './mova-map.js';

const MOVA_CLOUD = {
  tenantId: '000002',
  authorization: 'Basic bW92YV9hcHA6VjdLb0NoTFc4dkhBQ3FHYg==',
  meta: 'cv=i_829',
  rlcKey: 'gigxlmqwZ]7oWZUF',
  iotComPrefix: '20000',
} as const;

const REQUEST_TIMEOUT_MS = 15_000;
const FALLBACK_SESSION_LIFETIME_MS = 60 * 60 * 1000;
const SESSION_REFRESH_MARGIN_MS = 60_000;
const CUSTOMIZED_CLEANING_CONFIRM_ATTEMPTS = 5;
const CUSTOMIZED_CLEANING_CONFIRM_DELAY_MS = 500;

interface MovaSession {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface MovaDevice {
  id?: string;
  did: string | number;
  model: string;
  customName?: string;
  online?: boolean;
  battery?: number;
  latestStatus?: number;
  deviceInfo?: {
    displayName?: string;
  };
}

export interface MovaVacuumStatus {
  state?: number;
  errorCode?: number;
  battery?: number;
  chargingStatus?: number;
  status?: number;
  taskStatus?: number;
  cleaningModeRaw?: number;
  customizedCleaning?: number;
  selfWashBaseStatus?: number;
  suctionLevel?: number;
  waterVolume?: number;
}

interface MovaDeviceListResponse {
  code?: string | number;
  success?: boolean;
  data?: {
    page?: {
      records?: MovaDevice[];
    };
    data?: {
      page?: {
        records?: MovaDevice[];
      };
    };
  };
}

interface MovaPropertyResult {
  siid?: number;
  piid?: number;
  code?: number;
  value?: unknown;
  out?: { piid?: number; value?: unknown }[];
}

interface MovaCommandResponse {
  code?: number;
  msg?: string;
  data?: {
    result?: MovaPropertyResult[];
  };
}

interface MovaMapRequestResponse {
  code?: number;
  msg?: string;
  data?: {
    result?: MovaPropertyResult | MovaPropertyResult[];
  };
}

interface MovaActionInput {
  piid: number;
  value: unknown;
}

interface MovaMapDescriptor {
  object_name?: string;
}

interface MovaDownloadUrlResponse {
  code?: number;
  msg?: string;
  data?: string;
}

interface MovaStoredMapEntry {
  id?: number;
  name?: string;
  first?: number;
  map?: string;
  thb?: string;
}

export interface MovaMaps {
  // Also counts maps without rooms.
  mapCount: number;
  // Unknown when MOVA names a map that is not in the list.
  currentMapId?: number;
  // Unknown when no map, or more than one, contains a station.
  stationMapId?: number;
  rooms: MovaRoom[];
}

interface MovaStoredMapFile {
  curr_id?: number;
  mapstr?: MovaStoredMapEntry[];
}

export function decodeMovaMapObjectName(
  value: unknown,
): string | undefined {
  if (typeof value === 'string') {
    const trimmedValue = value.trim();

    if (!trimmedValue) {
      return undefined;
    }

    try {
      const decoded = JSON.parse(trimmedValue) as unknown;
      return decodeMovaMapObjectName(decoded);
    } catch {
      return trimmedValue;
    }
  }

  if (Array.isArray(value)) {
    return decodeMovaMapObjectName(value[0]);
  }

  if (value && typeof value === 'object') {
    const descriptor = value as Record<string, unknown>;
    return decodeMovaMapObjectName(
      descriptor.object_name ?? descriptor.obj_name,
    );
  }

  return undefined;
}

// The answer to a map request names the map file in property 3 at the station
// and in property 13, prefixed with a number, while the vacuum is moving.
export function findMovaLiveMapFile(
  output: readonly { piid?: number; value?: unknown }[],
): string | undefined {
  for (const piid of [3, 13]) {
    const file = decodeMovaMapObjectName(
      output.find(entry => entry.piid === piid)?.value,
    )
      ?.split(',')
      .map(part => part.trim())
      .find(part => part.includes('/'));

    if (file) {
      return file;
    }
  }

  return undefined;
}

export function decodeMovaMapPayload(
  value: unknown,
): string | undefined {
  if (Buffer.isBuffer(value)) {
    return value.toString('utf8').trim() || undefined;
  }

  if (typeof value === 'string') {
    const trimmedValue = value.trim();

    if (!trimmedValue) {
      return undefined;
    }

    if (
      trimmedValue.startsWith('"')
      || trimmedValue.startsWith('{')
    ) {
      try {
        const decoded = JSON.parse(trimmedValue) as unknown;
        return decodeMovaMapPayload(decoded);
      } catch {
        return trimmedValue;
      }
    }

    return trimmedValue;
  }

  if (value && typeof value === 'object') {
    const payload = value as Record<string, unknown>;
    return decodeMovaMapPayload(payload.map ?? payload.data);
  }

  return undefined;
}

export class MovaCloud {
  private session: MovaSession = {};
  private sessionRefreshAt = 0;
  private loginInFlight?: Promise<void>;
  private readonly rlcHeader: string;
  readonly regionSettings: MovaRegionSettings;

  constructor(
    private readonly username: string,
    private readonly password: string,
    options: MovaRegionOptions = {},
  ) {
    this.regionSettings = resolveMovaRegion(options);
    this.rlcHeader = this.computeRlc();
  }

  private computeRlc(): string {
    const cipher = createCipheriv(
      'aes-128-ecb',
      MOVA_CLOUD.rlcKey,
      null,
    );

    const { region, rlcLanguage, country } = this.regionSettings;
    let encrypted = cipher.update(`${region}|${rlcLanguage}|${country}`, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    return encrypted;
  }

  private getHeaders(): Record<string, string> {
    return {
      'user-agent': 'Dart/3.2 (dart:io)',
      'dreame-meta': MOVA_CLOUD.meta,
      'dreame-rlc': this.rlcHeader,
      'tenant-id': MOVA_CLOUD.tenantId,
      host: this.regionSettings.domain,
      authorization: MOVA_CLOUD.authorization,
      'content-type': 'application/json',
      ...(this.session.access_token
        ? { 'dreame-auth': `bearer ${this.session.access_token}` }
        : {}),
    };
  }

  private getCommandEndpoint(): string {
    return `https://${this.regionSettings.domain}/dreame-iot-com-${
      MOVA_CLOUD.iotComPrefix
    }/device/sendCommand`;
  }

  private operationForUrl(url: string): MovaCloudOperation {
    if (url.endsWith('/device/listV2')) {
      return 'device-list';
    }
    if (url.endsWith('/iotfile/getDownloadUrl')) {
      return 'map-url';
    }
    return 'device-command';
  }

  private responseError(
    description: string,
    body: unknown,
    operation: MovaCloudOperation = 'device-command',
    resultCode?: unknown,
  ): MovaCloudError {
    return new MovaCloudError(description, operation, this.regionSettings, {
      body,
      resultCode,
    });
  }

  private async downloadMap<T>(url: string): Promise<T> {
    try {
      const response = await axios.get<T>(url, { timeout: REQUEST_TIMEOUT_MS });
      return response.data;
    } catch (error: unknown) {
      throw new MovaCloudError(
        'MOVA map download failed.', 'map-download', this.regionSettings, { error },
      );
    }
  }

  private isAuthenticationError(error: unknown): boolean {
    if (!axios.isAxiosError(error)) {
      return false;
    }

    const statusCode = error.response?.status;
    return statusCode === 401 || statusCode === 403;
  }

  private async performLogin(): Promise<void> {
    const passwordHash = createHash('md5')
      .update(`${this.password}RAylYC%fmSKp7%Tq`)
      .digest('hex');

    const formData = new URLSearchParams({
      grant_type: 'password',
      scope: 'all',
      platform: 'IOS',
      type: 'account',
      username: this.username,
      password: passwordHash,
      country: this.regionSettings.country,
      lang: this.regionSettings.language,
    });

    let session: MovaSession;
    try {
      const response = await axios.post<MovaSession>(
        `https://${this.regionSettings.domain}/dreame-auth/oauth/token`,
        formData,
        {
          headers: {
            ...this.getHeaders(),
            'content-type': 'application/x-www-form-urlencoded',
            'dreame-auth': 'bearer',
          },
          timeout: REQUEST_TIMEOUT_MS,
          // Do not forward credentials to an unexpected redirect target.
          maxRedirects: 0,
        },
      );
      session = response.data;
    } catch (error: unknown) {
      throw new MovaCloudError(
        'MOVA login failed.', 'login', this.regionSettings, { error },
      );
    }

    if (typeof session?.access_token !== 'string' || !session.access_token.trim()) {
      throw this.responseError(
        'MOVA login returned no access token.', session, 'login',
      );
    }

    const expiresInSeconds = Number(session.expires_in);
    const sessionLifetime =
      Number.isFinite(expiresInSeconds)
      && expiresInSeconds > 0
        ? expiresInSeconds * 1000
        : FALLBACK_SESSION_LIFETIME_MS;

    const refreshMargin = Math.min(
      SESSION_REFRESH_MARGIN_MS,
      Math.floor(sessionLifetime / 10),
    );

    this.session = session;
    this.sessionRefreshAt =
      Date.now() + sessionLifetime - refreshMargin;
  }

  async login(): Promise<void> {
    if (this.loginInFlight) {
      await this.loginInFlight;
      return;
    }

    const loginAttempt = this.performLogin();
    this.loginInFlight = loginAttempt;

    try {
      await loginAttempt;
    } finally {
      if (this.loginInFlight === loginAttempt) {
        this.loginInFlight = undefined;
      }
    }
  }

  private async ensureAuthenticated(): Promise<void> {
    if (
      this.session.access_token
      && Date.now() < this.sessionRefreshAt
    ) {
      return;
    }

    await this.login();
  }

  private async postAuthenticated<T>(
    url: string,
    data: unknown,
    retryAuthentication = true,
  ): Promise<T> {
    await this.ensureAuthenticated();

    try {
      const response = await axios.post<T>(
        url,
        data,
        {
          headers: this.getHeaders(),
          timeout: REQUEST_TIMEOUT_MS,
          maxRedirects: 0,
        },
      );

      return response.data;
    } catch (error: unknown) {
      if (
        retryAuthentication
        && this.isAuthenticationError(error)
      ) {
        this.session = {};
        this.sessionRefreshAt = 0;

        await this.login();

        return this.postAuthenticated<T>(
          url,
          data,
          false,
        );
      }

      throw new MovaCloudError(
        'MOVA cloud request failed.', this.operationForUrl(url), this.regionSettings, { error },
      );
    }
  }

  async getDevices(): Promise<MovaDevice[]> {
    const response =
      await this.postAuthenticated<MovaDeviceListResponse>(
        `https://${this.regionSettings.domain}/dreame-user-iot/iotuserbind/device/listV2`,
        {
          sharedStatus: 1,
          current: 1,
          size: 100,
          lang: this.regionSettings.language,
          timestamp: Date.now(),
        },
      );

    const records =
      response?.data?.page?.records
      ?? response?.data?.data?.page?.records;

    if (!Array.isArray(records)) {
      throw this.responseError(
        text(
          'Die MOVA-Cloud hat keine Geräteliste geliefert.',
          'The MOVA cloud returned no device list.',
        ), response, 'device-list',
      );
    }

    return records;
  }

  async getVacuumStatus(
    did: string | number,
  ): Promise<MovaVacuumStatus> {
    const requestId = Math.floor(Math.random() * 9000) + 1000;
    const requestedProperties = [
      { siid: 2, piid: 1 },
      { siid: 2, piid: 2 },
      { siid: 3, piid: 1 },
      { siid: 3, piid: 2 },
      { siid: 4, piid: 1 },
      { siid: 4, piid: 4 },
      { siid: 4, piid: 5 },
      { siid: 4, piid: 7 },
      { siid: 4, piid: 23 },
      { siid: 4, piid: 25 },
      { siid: 4, piid: 26 },
    ];

    const response =
      await this.postAuthenticated<MovaCommandResponse>(
        this.getCommandEndpoint(),
        {
          did,
          id: requestId,
          data: {
            did,
            id: requestId,
            method: 'get_properties',
            params: requestedProperties.map(
              ({ siid, piid }) => ({
                did,
                siid,
                piid,
                code: 0,
                updateTime: 0,
              }),
            ),
            from: 'XXXXXX',
          },
        },
      );

    if (response?.code !== 0) {
      throw this.responseError(
        text('MOVA-Statusabruf fehlgeschlagen.', 'MOVA status request failed.'), response,
      );
    }

    const results = response.data?.result;

    if (!Array.isArray(results)) {
      throw new Error(
        text(
          'Die MOVA-Cloud hat keine Statuswerte geliefert.',
          'The MOVA cloud returned no status values.',
        ),
      );
    }

    const readNumber = (
      siid: number,
      piid: number,
    ): number | undefined => {
      const property = results.find(
        result => result.siid === siid && result.piid === piid,
      );

      if (
        !property
        || (
          property.code !== undefined
          && property.code !== 0
        )
      ) {
        return undefined;
      }

      const value = Number(property.value);
      return Number.isFinite(value) ? value : undefined;
    };

    const statusSnapshot: MovaVacuumStatus = {
      state: readNumber(2, 1),
      errorCode: readNumber(2, 2),
      battery: readNumber(3, 1),
      chargingStatus: readNumber(3, 2),
      status: readNumber(4, 1),
      taskStatus: readNumber(4, 7),
      cleaningModeRaw: readNumber(4, 23),
      selfWashBaseStatus: readNumber(4, 25),
      customizedCleaning: readNumber(4, 26),
      suctionLevel: readNumber(4, 4),
      waterVolume: readNumber(4, 5),
    };

    if (
      statusSnapshot.state === undefined
      && statusSnapshot.status === undefined
      && statusSnapshot.chargingStatus === undefined
    ) {
      throw new Error(
        text(
          'Die MOVA-Cloud hat keinen verwertbaren Betriebszustand geliefert.',
          'The MOVA cloud returned no usable operating state.',
        ),
      );
    }

    return statusSnapshot;
  }

  private async getStoredMaps(device: MovaDevice): Promise<{
    file: MovaStoredMapFile;
    entries: MovaStoredMapEntry[];
  }> {
    const requestId = Math.floor(Math.random() * 9000) + 1000;
    const response =
      await this.postAuthenticated<MovaCommandResponse>(
        this.getCommandEndpoint(),
        {
          did: device.did,
          id: requestId,
          data: {
            did: device.did,
            id: requestId,
            method: 'get_properties',
            params: [
              {
                did: device.did,
                siid: 6,
                piid: 8,
                code: 0,
                updateTime: 0,
              },
            ],
            from: 'XXXXXX',
          },
        },
      );

    const mapProperty = response?.data?.result?.[0];

    if (
      response?.code !== 0
      || (
        mapProperty?.code !== undefined
        && mapProperty.code !== 0
      )
    ) {
      throw this.responseError(
        text(
          'MOVA-Kartenliste konnte nicht gelesen werden.',
          'The MOVA map list could not be read.',
        ), response,
        'device-command', mapProperty?.code,
      );
    }

    let mapDescriptor: MovaMapDescriptor;

    try {
      mapDescriptor =
        typeof mapProperty?.value === 'string'
          ? JSON.parse(mapProperty.value) as MovaMapDescriptor
          : mapProperty?.value as MovaMapDescriptor;
    } catch {
      throw new Error(
        text(
          'Die MOVA-Kartenliste enthält ungültige Daten.',
          'The MOVA map list contains invalid data.',
        ),
      );
    }

    if (!mapDescriptor?.object_name) {
      throw new Error(
        text(
          'Die MOVA-Kartenliste enthält keinen Dateiverweis.',
          'The MOVA map list contains no file reference.',
        ),
      );
    }

    const downloadUrl =
      await this.postAuthenticated<MovaDownloadUrlResponse>(
        `https://${this.regionSettings.domain}/dreame-user-iot/iotfile/getDownloadUrl`,
        {
          did: device.did,
          model: device.model,
          filename: mapDescriptor.object_name,
          region: this.regionSettings.region,
        },
      );

    if (downloadUrl?.code !== 0 || typeof downloadUrl.data !== 'string' || !downloadUrl.data) {
      throw this.responseError(
        text(
          'MOVA-Karten-Download konnte nicht vorbereitet werden.',
          'The MOVA map download could not be prepared.',
        ), downloadUrl, 'map-url',
      );
    }

    const downloaded = await this.downloadMap<MovaStoredMapFile | string>(
      downloadUrl.data,
    );

    let mapFile: MovaStoredMapFile;

    try {
      mapFile = typeof downloaded === 'string'
        ? JSON.parse(downloaded) as MovaStoredMapFile
        : downloaded;
    } catch {
      throw new Error(
        text(
          'Die gespeicherte MOVA-Karte enthält ungültige Daten.',
          'The saved MOVA map contains invalid data.',
        ),
      );
    }

    const mapEntries = mapFile.mapstr;

    if (!Array.isArray(mapEntries) || mapEntries.length === 0) {
      throw new Error(
        text(
          'Die gespeicherte MOVA-Karte enthält keine Karteneinträge.',
          'The saved MOVA map contains no map entries.',
        ),
      );
    }

    return { file: mapFile, entries: mapEntries };
  }

  // Reads the rooms of the active map.
  async getRooms(device: MovaDevice): Promise<MovaRoom[]> {
    const { file: mapFile, entries: mapEntries } =
      await this.getStoredMaps(device);
    const preferredMap = mapEntries.find(
      entry => entry.id === mapFile.curr_id,
    ) ?? mapEntries.find(
      entry => entry.first === 0 || entry.id === 0,
    ) ?? mapEntries[0];
    const encodedMap = preferredMap.thb ?? preferredMap.map;

    if (!encodedMap) {
      throw new Error(
        text(
          'Die gespeicherte MOVA-Karte enthält kein Raumabbild.',
          'The saved MOVA map contains no room image.',
        ),
      );
    }

    const rooms = decodeMovaRooms(
      encodedMap,
      this.regionSettings.language,
    );

    if (rooms.length === 0) {
      throw new Error(
        text(
          'In der MOVA-Karte wurden keine Räume erkannt.',
          'No rooms were found in the MOVA map.',
        ),
      );
    }

    return rooms;
  }

  // Reads the rooms of every saved map. The list entry of a map can have the
  // number 0; the number inside the map is the one commands need.
  async getMaps(device: MovaDevice): Promise<MovaMaps> {
    const { file, entries } = await this.getStoredMaps(device);
    const { language } = this.regionSettings;
    const maps = entries.flatMap(entry => {
      try {
        return [{
          ...decodeMovaMap(entry.thb ?? entry.map ?? '', language),
          listId: entry.id,
          name: entry.name,
        }];
      } catch {
        // One broken map must not hide the others.
        return [];
      }
    });
    const rooms = combineMovaMaps(maps, language);

    if (rooms.length === 0) {
      throw new Error(
        text(
          'In den gespeicherten MOVA-Karten wurden keine Räume erkannt.',
          'No rooms were found in the saved MOVA maps.',
        ),
      );
    }

    const currentMap = maps.find(map => map.id === file.curr_id)
      ?? maps.find(map => map.listId === file.curr_id);
    const stationMaps = maps.filter(map => map.hasStation);

    return {
      mapCount: entries.length,
      currentMapId: currentMap?.id,
      stationMapId: stationMaps.length === 1 ? stationMaps[0]!.id : undefined,
      rooms,
    };
  }

  // Makes another saved map the active one. The vacuum does not move.
  async selectMap(did: string | number, mapId: number): Promise<void> {
    await this.sendAction(did, 6, 2, [
      { piid: 4, value: JSON.stringify({ sm: {}, mapid: mapId }) },
    ]);
  }

  async getRoomsWithCleaningSettings(
    device: MovaDevice,
  ): Promise<MovaRoom[]> {
    const storedRooms = await this.getRooms(device);
    const requestId = Math.floor(Math.random() * 9000) + 1000;
    const response =
      await this.postAuthenticated<MovaCommandResponse>(
        this.getCommandEndpoint(),
        {
          did: device.did,
          id: requestId,
          data: {
            did: device.did,
            id: requestId,
            method: 'get_properties',
            params: [
              {
                did: device.did,
                siid: 6,
                piid: 3,
                code: 0,
                updateTime: 0,
              },
            ],
            from: 'XXXXXX',
          },
        },
      );

    const currentMapProperty = response?.data?.result?.find(
      result => result.siid === 6 && result.piid === 3,
    ) ?? response?.data?.result?.[0];

    if (
      response?.code !== 0
      || (
        currentMapProperty?.code !== undefined
        && currentMapProperty.code !== 0
      )
    ) {
      throw this.responseError(
        text(
          'Aktive MOVA-Karte konnte nicht gelesen werden.',
          'The active MOVA map could not be read.',
        ), response,
        'device-command', currentMapProperty?.code,
      );
    }

    const mapObjectReference = decodeMovaMapObjectName(
      currentMapProperty?.value,
    );
    const mapObjectName = mapObjectReference
      ?.split(',', 1)[0]
      ?.trim();

    if (!mapObjectName) {
      throw new Error(
        text(
          'Die aktive MOVA-Karte enthält keinen Dateiverweis.',
          'The active MOVA map contains no file reference.',
        ),
      );
    }

    const downloadUrl =
      await this.postAuthenticated<MovaDownloadUrlResponse>(
        `https://${this.regionSettings.domain}/dreame-user-iot/iotfile/getDownloadUrl`,
        {
          did: device.did,
          model: device.model,
          filename: mapObjectName,
          region: this.regionSettings.region,
        },
      );

    if (downloadUrl?.code !== 0 || typeof downloadUrl.data !== 'string' || !downloadUrl.data) {
      throw this.responseError(
        text(
          'Download der aktiven MOVA-Karte konnte nicht vorbereitet werden.',
          'The download of the active MOVA map could not be prepared.',
        ), downloadUrl, 'map-url',
      );
    }

    const downloaded = await this.downloadMap<unknown>(
      downloadUrl.data,
    );
    const encodedMap = decodeMovaMapPayload(downloaded);

    if (!encodedMap) {
      throw new Error(
        text(
          'Die aktive MOVA-Karte enthält kein Raumabbild.',
          'The active MOVA map contains no room image.',
        ),
      );
    }

    let currentRooms: MovaRoom[];

    try {
      currentRooms = decodeMovaRooms(
        encodedMap,
        this.regionSettings.language,
      );
    } catch {
      throw new Error(
        text(
          'Die aktive MOVA-Karte konnte nicht ausgewertet werden.',
          'The active MOVA map could not be processed.',
        ),
      );
    }

    if (currentRooms.length === 0) {
      throw new Error(
        text(
          'In der aktiven MOVA-Karte wurden keine Räume erkannt.',
          'No rooms were found in the active MOVA map.',
        ),
      );
    }

    return mergeMovaRoomCleaningSettings(
      storedRooms,
      currentRooms,
    );
  }

  // Asks the vacuum for its current map. This does not change the cleaning run.
  async getRobotLocation(
    device: MovaDevice,
  ): Promise<MovaRobotLocation | undefined> {
    const { did } = device;
    const requestId = Math.floor(Math.random() * 9000) + 1000;
    const response =
      await this.postAuthenticated<MovaMapRequestResponse>(
        this.getCommandEndpoint(),
        {
          did,
          id: requestId,
          data: {
            did,
            id: requestId,
            method: 'action',
            params: {
              did,
              siid: 6,
              aiid: 1,
              in: [{
                piid: 2,
                value: '{"req_type":1,"frame_type":"I","force_type":1}',
              }],
            },
            from: 'XXXXXX',
          },
        },
      );

    if (response?.code !== 0) {
      throw this.responseError(
        text(
          'Live-Karte konnte nicht angefragt werden.',
          'The live map could not be requested.',
        ), response, 'device-command',
      );
    }

    const result = response.data?.result;
    const output = (Array.isArray(result) ? result[0] : result)?.out;
    const file = Array.isArray(output)
      ? findMovaLiveMapFile(output)
      : undefined;

    if (!file) {
      return undefined;
    }

    const downloadUrl =
      await this.postAuthenticated<MovaDownloadUrlResponse>(
        `https://${this.regionSettings.domain}/dreame-user-iot/iotfile/getDownloadUrl`,
        {
          did,
          model: device.model,
          filename: file,
          region: this.regionSettings.region,
        },
      );

    if (downloadUrl?.code !== 0 || typeof downloadUrl.data !== 'string' || !downloadUrl.data) {
      throw this.responseError(
        text(
          'Download der Live-Karte konnte nicht vorbereitet werden.',
          'The live map download could not be prepared.',
        ), downloadUrl, 'map-url',
      );
    }

    const encodedMap = decodeMovaMapPayload(
      await this.downloadMap<unknown>(downloadUrl.data),
    );

    return encodedMap ? decodeMovaRobotLocation(encodedMap) : undefined;
  }

  private async sendAction(
    did: string | number,
    siid: number,
    aiid: number,
    input: MovaActionInput[] = [],
  ): Promise<void> {
    const requestId = Math.floor(Math.random() * 9000) + 1000;

    const response =
      await this.postAuthenticated<MovaCommandResponse>(
        this.getCommandEndpoint(),
        {
          did,
          id: requestId,
          data: {
            did,
            id: requestId,
            method: 'action',
            params: {
              did,
              siid,
              aiid,
              in: input,
            },
            from: 'XXXXXX',
          },
        },
      );

    const resultCode = response?.data?.result?.[0]?.code;

    if (
      response?.code !== 0
      || (resultCode !== undefined && resultCode !== 0)
    ) {
      throw this.responseError(
        text(
          'MOVA-Befehl fehlgeschlagen.',
          'MOVA command failed.',
        ), response, 'device-command', resultCode,
      );
    }
  }

  private async setDeviceProperty(
    did: string | number,
    siid: number,
    piid: number,
    value: unknown,
    errorDescription: string,
  ): Promise<void> {
    const requestId = Math.floor(Math.random() * 9000) + 1000;

    const response =
      await this.postAuthenticated<MovaCommandResponse>(
        this.getCommandEndpoint(),
        {
          did,
          id: requestId,
          data: {
            did,
            id: requestId,
            method: 'set_properties',
            params: [
              {
                did,
                siid,
                piid,
                value,
              },
            ],
            from: 'XXXXXX',
          },
        },
      );

    const resultCode = response?.data?.result?.[0]?.code;

    if (
      response?.code !== 0
      || (resultCode !== undefined && resultCode !== 0)
    ) {
      throw this.responseError(
        `${errorDescription}.`, response, 'device-command', resultCode,
      );
    }
  }

  async startCleaning(did: string | number): Promise<void> {
    await this.sendAction(did, 2, 1);
  }

  async startRoomCleaning(
    did: string | number,
    roomIds: readonly number[],
    selections?: readonly MovaRoomCleaningSelection[],
  ): Promise<void> {
    const selects = selections
      ? selections.map(selection => [...selection])
      : createStandardRoomCleaningSelections(roomIds)
        .map(selection => [...selection]);

    await this.sendAction(
      did,
      4,
      1,
      [
        { piid: 1, value: 18 },
        {
          piid: 10,
          value: JSON.stringify({ selects }),
        },
      ],
    );
  }

  async pauseCleaning(did: string | number): Promise<void> {
    await this.sendAction(did, 2, 2);
  }

  async returnToDock(did: string | number): Promise<void> {
    await this.sendAction(did, 3, 1);
  }

  async setSuctionLevel(
    did: string | number,
    level: number,
  ): Promise<void> {
    await this.setDeviceProperty(
      did,
      4,
      4,
      level,
      text('Saugstufe konnte nicht gesetzt werden', 'The suction level could not be set'),
    );
  }

  async setCustomizedCleaning(
    did: string | number,
    enabled: boolean,
  ): Promise<void> {
    await this.setDeviceProperty(
      did,
      4,
      26,
      enabled ? 1 : 0,
      text(
        'Angepasste Raumreinigung konnte nicht umgeschaltet werden',
        'Customized room cleaning could not be switched',
      ),
    );
  }

  async waitForCustomizedCleaning(
    did: string | number,
    enabled: boolean,
  ): Promise<void> {
    const expectedValue = enabled ? 1 : 0;

    for (
      let attempt = 1;
      attempt <= CUSTOMIZED_CLEANING_CONFIRM_ATTEMPTS;
      attempt += 1
    ) {
      if (attempt > 1) {
        await new Promise<void>(resolve => {
          setTimeout(resolve, CUSTOMIZED_CLEANING_CONFIRM_DELAY_MS);
        });
      }

      const status = await this.getVacuumStatus(did);

      if (status.customizedCleaning === expectedValue) {
        return;
      }
    }

    throw new Error(
      enabled
        ? text(
          'Der Roboter hat die automatische Raumreinigung nicht rechtzeitig übernommen.',
          'The vacuum did not apply the customized room cleaning in time.',
        )
        : text(
          'Der Roboter hat den einheitlichen Reinigungsmodus nicht rechtzeitig übernommen.',
          'The vacuum did not apply the uniform cleaning mode in time.',
        ),
    );
  }

  async setCleaningMode(
    did: string | number,
    mode: number,
  ): Promise<void> {
    // Mode 3 (mop after vacuuming) is used by cleaning presets only.
    if (![0, 1, 2, 3].includes(mode)) {
      throw new Error(
        text(
          `Nicht unterstützter Reinigungsmodus: ${mode}`,
          `Unsupported cleaning mode: ${mode}`,
        ),
      );
    }

    const getRequestId =
      Math.floor(Math.random() * 9000) + 1000;

    const getResponse =
      await this.postAuthenticated<MovaCommandResponse>(
        this.getCommandEndpoint(),
        {
          did,
          id: getRequestId,
          data: {
            did,
            id: getRequestId,
            method: 'get_properties',
            params: [
              {
                did,
                siid: 4,
                piid: 23,
                code: 0,
                updateTime: 0,
              },
            ],
            from: 'XXXXXX',
          },
        },
      );

    const currentProperty =
      getResponse?.data?.result?.find(
        result => result.siid === 4 && result.piid === 23,
      )
      ?? getResponse?.data?.result?.[0];

    if (
      getResponse?.code !== 0
      || (
        currentProperty?.code !== undefined
        && currentProperty.code !== 0
      )
    ) {
      throw this.responseError(
        text(
          'Aktueller Reinigungsmodus konnte nicht gelesen werden.',
          'The current cleaning mode could not be read.',
        ), getResponse,
        'device-command', currentProperty?.code,
      );
    }

    const rawValue = Number(currentProperty?.value);

    if (!Number.isInteger(rawValue)) {
      throw new Error(
        text(
          'Die MOVA-Cloud hat keinen gültigen Reinigungsmodus geliefert.',
          'The MOVA cloud returned no valid cleaning mode.',
        ),
      );
    }

    const wireMode =
      mode === 0
        ? 2
        : mode === 1
          ? 1
          : mode === 2
            ? 0
            : 3;

    const encodedValue =
      ((rawValue & ~3) | (wireMode & 3)) >>> 0;

    await this.setDeviceProperty(
      did,
      4,
      23,
      encodedValue,
      text(
        'Reinigungsmodus konnte nicht gesetzt werden',
        'The cleaning mode could not be set',
      ),
    );
  }

  isAuthenticated(): boolean {
    return Boolean(
      this.session.access_token
      && Date.now() < this.sessionRefreshAt,
    );
  }
}
