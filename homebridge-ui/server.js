import {
  HomebridgePluginUiServer,
  RequestError,
} from '@homebridge/plugin-ui-utils';

import { MovaCloud } from '../dist/mova-cloud.js';
import { getExperimentalModelMode } from '../dist/mova-devices.js';
import { setLogLanguage } from '../dist/mova-text.js';
import {
  getMovaVacuumName,
  selectMovaVacuums,
  sortMovaVacuums,
} from '../dist/mova-vacuums.js';

const texts = {
  de: {
    credentials: 'Bitte zuerst MOVA-E-Mail-Adresse und Passwort eingeben.',
    noVacuum: 'Im MOVA-Konto wurde kein MOVA-Saugroboter gefunden.',
    vacuum: 'MOVA Saugroboter',
    failed: 'MOVA-Räume konnten nicht geladen werden',
  },
  en: {
    credentials: 'Please enter your MOVA email address and password first.',
    noVacuum: 'No MOVA robot vacuum was found in this MOVA account.',
    vacuum: 'MOVA robot vacuum',
    failed: 'MOVA rooms could not be loaded',
  },
};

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
    const text = payload?.uiLanguage === 'de' ? texts.de : texts.en;
    setLogLanguage(payload?.uiLanguage === 'de' ? 'de' : 'en');

    const username = typeof payload?.username === 'string'
      ? payload.username.trim()
      : '';
    const password = typeof payload?.password === 'string'
      ? payload.password
      : '';

    if (!username || !password) {
      throw new RequestError(
        text.credentials,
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
      const published = selectMovaVacuums(
        devices,
        getExperimentalModelMode(payload.experimentalModelSupport),
      );
      const vacuums = published.length > 0
        ? published
        : sortMovaVacuums(devices);

      if (vacuums.length === 0) {
        throw new Error(text.noVacuum);
      }

      const results = await Promise.allSettled(
        vacuums.map(vacuum => cloud.getRooms(vacuum)),
      );

      if (results.every(result => result.status === 'rejected')) {
        throw results[0].reason;
      }

      // rooms is null for a vacuum whose map could not be read.
      return {
        devices: vacuums.map((vacuum, index) => ({
          did: String(vacuum.did),
          name: getMovaVacuumName(vacuum, text.vacuum),
          rooms: results[index].status === 'fulfilled'
            ? results[index].value.map(room => ({
              id: room.id,
              name: room.name,
              mapId: room.mapId,
            }))
            : null,
        })),
      };
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      throw new RequestError(
        `${text.failed}: ${message}`,
        { status: 400 },
      );
    }
  }
}

new MovaUiServer();
