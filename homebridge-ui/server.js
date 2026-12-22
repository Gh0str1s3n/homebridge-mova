import {
  HomebridgePluginUiServer,
  RequestError,
} from '@homebridge/plugin-ui-utils';

import { MovaCloud } from '../dist/mova-cloud.js';
import {
  isMovaVacuumModel,
  isTestedMovaModel,
} from '../dist/mova-devices.js';

class MovaUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();

    this.onRequest(
      '/discover-rooms',
      this.discoverRooms.bind(this),
    );

    this.ready();
  }

  async discoverRooms(payload) {
    const username = typeof payload?.username === 'string'
      ? payload.username.trim()
      : '';
    const password = typeof payload?.password === 'string'
      ? payload.password
      : '';

    if (!username || !password) {
      throw new RequestError(
        'Bitte zuerst MOVA-E-Mail-Adresse und Passwort eingeben.',
        { status: 400 },
      );
    }

    try {
      const cloud = new MovaCloud(username, password, {
        region: payload.region,
        country: payload.country,
        language: payload.language,
      });
      await cloud.login();

      const devices = await cloud.getDevices();
      const device = devices.find(candidate =>
        isTestedMovaModel(candidate.model))
        ?? devices.find(candidate => isMovaVacuumModel(candidate.model));

      if (!device) {
        throw new Error(
          'Im MOVA-Konto wurde kein MOVA-Saugroboter gefunden.',
        );
      }

      const rooms = await cloud.getRooms(device);

      return {
        device: {
          did: String(device.did),
          model: device.model,
          name: device.customName?.trim()
            || device.deviceInfo?.displayName?.trim()
            || 'MOVA Saugroboter',
        },
        rooms: rooms.map(room => ({
          id: room.id,
          name: room.name,
          mapId: room.mapId,
        })),
      };
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      throw new RequestError(
        `MOVA-Räume konnten nicht geladen werden: ${message}`,
        { status: 400 },
      );
    }
  }
}

new MovaUiServer();
