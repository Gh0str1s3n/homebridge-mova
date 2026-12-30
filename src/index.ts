import type {
  API,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
} from 'homebridge';

import type { MovaDevice } from './mova-cloud.js';
import { MovaCloud } from './mova-cloud.js';
import { MovaCloudError } from './mova-errors.js';
import { MovaConfigurationError } from './mova-region.js';
import {
  createMovaDiagnosticReport,
  getExperimentalModelMode,
  getKnownUntestedMovaModel,
  isTestedMovaModel,
  MODEL_SUPPORT_REQUEST_URL,
  type ExperimentalModelMode,
} from './mova-devices.js';
import { MovaFloors } from './mova-floors.js';
import { registerMovaMatterVacuum } from './mova-matter.js';
import {
  createPresetRoomCleaningSelections,
  getPresetModeLabel,
  parseMovaCleaningPresets,
  type MovaCleaningPreset,
} from './mova-presets.js';
import { MovaRoomSettings } from './mova-room-settings.js';
import {
  createMovaRoomStore,
  getConnectRetryDelay,
  isRetryableConnectError,
  type MovaRoomStore,
} from './mova-start.js';
import {
  createVacuumLog,
  getMovaVacuumName,
  selectMovaVacuums,
  sortMovaVacuums,
} from './mova-vacuums.js';

const PLUGIN_NAME = 'homebridge-mova';
const PLATFORM_NAME = 'MovaVacuum';

interface MovaVacuum {
  device: MovaDevice;
  name: string;
  experimental: boolean;
  log: Logging;
}

class MovaVacuumPlatform implements DynamicPlatformPlugin {
  private readonly cloudReady: Promise<void>;
  private readonly cachedPresetAccessories: PlatformAccessory[] = [];
  private readonly cachedRoomSettingsAccessories: PlatformAccessory[] = [];
  private cloud?: MovaCloud;
  private vacuums: MovaVacuum[] = [];
  private experimentalModelMode: ExperimentalModelMode = 'off';
  private readonly presetCommandsRunning = new Set<string>();
  private connectRetryNeeded = false;
  private stopped = false;
  private wakeRetryTimer?: () => void;

  constructor(
    private readonly log: Logging,
    private readonly config: PlatformConfig,
    private readonly api: API,
  ) {
    this.log.info('MOVA-Plugin wird gestartet');
    this.cloudReady = this.connectToCloud();

    this.api.on('didFinishLaunching', () => {
      void this.launchAccessories();
    });

    this.api.on('shutdown', () => {
      this.stopped = true;
      this.wakeRetryTimer?.();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    if (typeof accessory.context.movaPresetId === 'string') {
      this.cachedPresetAccessories.push(accessory);
      return;
    }

    if (accessory.context.movaRoomSettings === true) {
      this.cachedRoomSettingsAccessories.push(accessory);
      return;
    }

    this.log.debug(
      `Veraltetes HAP-Zubehör wird entfernt: ${accessory.displayName}.`,
    );

    this.api.unregisterPlatformAccessories(
      PLUGIN_NAME,
      PLATFORM_NAME,
      [accessory],
    );
  }

  private async launchAccessories(): Promise<void> {
    await this.cloudReady;

    for (let attempt = 0; this.connectRetryNeeded; attempt += 1) {
      const delay = getConnectRetryDelay(attempt);

      this.log.warn(
        `Nächster Verbindungsversuch zur MOVA-Cloud in ${delay / 1000} Sekunden.`,
      );
      await this.waitForRetry(delay);

      if (this.stopped) {
        return;
      }

      await this.connectToCloud();
    }

    if (this.stopped) {
      return;
    }

    await this.synchronizePresetAccessories();
    await this.publishMatterVacuums();
  }

  private waitForRetry(delay: number): Promise<void> {
    if (this.stopped) {
      return Promise.resolve();
    }

    return new Promise(resolve => {
      const finish = (): void => {
        clearTimeout(timer);
        this.wakeRetryTimer = undefined;
        resolve();
      };
      const timer = setTimeout(finish, delay);

      this.wakeRetryTimer = finish;
    });
  }

  private async connectToCloud(): Promise<void> {
    this.connectRetryNeeded = false;

    const username =
      typeof this.config.username === 'string'
        ? this.config.username.trim()
        : '';

    const password =
      typeof this.config.password === 'string'
        ? this.config.password
        : '';

    this.experimentalModelMode = getExperimentalModelMode(
      this.config.experimentalModelSupport,
    );

    if (!username || !password) {
      this.log.warn(
        'MOVA-Login übersprungen: E-Mail-Adresse oder Passwort fehlt.',
      );
      return;
    }

    try {
      this.cloud = new MovaCloud(username, password, {
        region: this.config.region,
        country: this.config.country,
        language: this.config.language,
      });
      const { region, country, language, rlcLanguage } = this.cloud.regionSettings;
      this.log.info(
        `MOVA cloud settings: region=${region}, country=${country}, `
        + `language=${language}, rlcLanguage=${rlcLanguage}.`,
      );
      this.log.info('Verbindung zur MOVA-Cloud wird hergestellt …');
      await this.cloud.login();

      if (this.cloud.isAuthenticated()) {
        this.log.info(
          'Verbindung zur MOVA-Cloud wurde erfolgreich hergestellt.',
        );
      }

      const devices = await this.cloud.getDevices();

      if (devices.length === 0) {
        this.log.warn(
          'Im MOVA-Konto wurden keine Geräte gefunden.',
        );
        return;
      }

      this.log.info(
        `${devices.length} MOVA-Gerät(e) im Konto gefunden.`,
      );

      for (const device of devices) {
        const name =
          device.customName?.trim()
          || device.deviceInfo?.displayName?.trim()
          || 'Unbenanntes Gerät';

        this.log.info(
          `MOVA-Gerät gefunden: ${name} – Modell ${device.model}`,
        );
      }

      const vacuums = sortMovaVacuums(devices);

      if (vacuums.length === 0) {
        this.log.warn(
          'Kein unterstützter MOVA-Saugroboter im Konto gefunden.',
        );
        return;
      }

      this.logUntestedModels(vacuums);

      const selected = selectMovaVacuums(devices, this.experimentalModelMode);

      this.vacuums = selected.map(device => {
        const name = getMovaVacuumName(device);

        return {
          device,
          name,
          experimental: !isTestedMovaModel(device.model),
          log: selected.length > 1
            ? createVacuumLog(this.log, name)
            : this.log,
        };
      });

      if (this.vacuums.length > 0) {
        this.log.info(
          `Ausgewählte MOVA-Saugroboter: ${
            this.vacuums.map(vacuum => vacuum.name).join(', ')
          }.`,
        );
      }
    } catch (error: unknown) {
      const message =
        error instanceof MovaCloudError || error instanceof MovaConfigurationError
          ? error.message
          : 'Unexpected connection error; private error details omitted.';

      this.log.error(`MOVA-Cloud-Fehler: ${message}`);
      this.connectRetryNeeded = isRetryableConnectError(error);

      if (!this.connectRetryNeeded) {
        this.log.error(
          'MOVA hat die Anmeldung oder Einstellung abgelehnt. Es folgt kein '
          + 'weiterer Versuch, damit das Konto nicht gesperrt wird. Bitte die '
          + 'Plugin-Einstellungen prüfen und Homebridge neu starten.',
        );
      }
    }
  }

  private logUntestedModels(vacuums: readonly MovaDevice[]): void {
    const models = new Set(
      vacuums
        .map(vacuum => vacuum.model)
        .filter(model => !isTestedMovaModel(model)),
    );

    if (models.size === 0) {
      return;
    }

    for (const model of models) {
      const candidate = getKnownUntestedMovaModel(model);

      this.log.warn(
        candidate
          ? 'Bekanntes, aber mit diesem Plugin noch nicht getestetes '
            + `MOVA-Modell erkannt: ${candidate.name} (${model}).`
          : `Nicht getestetes MOVA-Modell erkannt: ${model}.`,
      );
    }

    this.log.warn(
      `Unterstützung für dieses Modell anfragen: ${MODEL_SUPPORT_REQUEST_URL}`,
    );

    if (this.experimentalModelMode === 'off') {
      this.log.warn(
        'Experimentelle Modellunterstützung ist deaktiviert. '
        + 'Nicht getestete Saugroboter werden nicht veröffentlicht.',
      );
    }
  }

  private async publishMatterVacuums(): Promise<void> {
    await this.cloudReady;

    if (!this.cloud) {
      this.log.warn(
        'Matter-Saugroboter kann ohne MOVA-Verbindung nicht veröffentlicht werden.',
      );
      return;
    }

    const cloud = this.cloud;
    const roomStore = createMovaRoomStore(this.api.user.storagePath());

    // One vacuum that cannot be reached must not hold up the others.
    await Promise.all(
      this.vacuums.map(vacuum =>
        this.publishMatterVacuum(cloud, vacuum, roomStore)),
    );
  }

  private async publishMatterVacuum(
    cloud: MovaCloud,
    vacuum: MovaVacuum,
    roomStore: MovaRoomStore,
  ): Promise<void> {
    const { device, log } = vacuum;

    try {
      if (vacuum.experimental) {
        const status = await this.readExperimentalStatus(cloud, vacuum);
        const rooms = await this.readExperimentalRooms(cloud, vacuum);
        const report = createMovaDiagnosticReport(
          device,
          status.value,
          status.readable,
          rooms.readable,
          rooms.count,
        );

        this.log.warn(
          `Bereinigter MOVA-Diagnosebericht: ${JSON.stringify(report)}`,
        );
        this.log.warn(
          'Der Bericht enthält keine Zugangsdaten, Geräte-ID oder Raumnamen.',
        );

        if (this.experimentalModelMode === 'diagnostic') {
          log.warn(
            'Der sichere Diagnosemodus sendet keine Steuerbefehle und '
            + 'veröffentlicht kein Matter-Gerät.',
          );
          return;
        }

        if (!status.readable) {
          log.error(
            'Das experimentelle Modell liefert keinen kompatiblen Status. '
            + 'Die Matter-Veröffentlichung wird aus Sicherheitsgründen abgebrochen.',
          );
          return;
        }

        log.warn(
          'Experimentelle Vollfreigabe ist aktiv. Steuerbefehle für dieses '
          + 'Modell wurden vom Plugin-Autor nicht mit echter Hardware geprüft.',
        );
      }

      const roomSettings = new MovaRoomSettings(
        cloud,
        device.did,
      );

      this.publishRoomSettingsSwitch(vacuum, roomSettings);
      await registerMovaMatterVacuum(
        this.api,
        log,
        cloud,
        device,
        roomStore,
        undefined,
        roomSettings,
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      log.error(
        `Matter-Saugroboter konnte nicht veröffentlicht werden: ${message}`,
      );
    }
  }

  private isHapDisabled(): boolean {
    const bridge = this.config._bridge as { hap?: unknown } | undefined;
    const hap = bridge?.hap;

    return hap === false
      || (
        typeof hap === 'object'
        && hap !== null
        && (hap as { enabled?: unknown }).enabled === false
      );
  }

  // Turns the settings saved for every room in the MOVA app on or off.
  private publishRoomSettingsSwitch(
    { device, name: vacuumName, log }: MovaVacuum,
    roomSettings: MovaRoomSettings,
  ): void {
    if (this.isHapDisabled()) {
      log.info(
        'Der Schalter „Raumeinstellungen“ braucht HAP für die MOVA-Child-Bridge und wird nicht angezeigt.',
      );
      return;
    }

    const { Service, Characteristic, Categories, uuid } = this.api.hap;
    const name = this.vacuums.length > 1
      ? `Raumeinstellungen ${vacuumName}`
      : 'Raumeinstellungen';
    const accessoryUuid = uuid.generate(
      `${PLUGIN_NAME}:${String(device.did)}:room-settings`,
    );
    let accessory = this.cachedRoomSettingsAccessories.find(
      cachedAccessory => cachedAccessory.UUID === accessoryUuid,
    );

    // A replaced vacuum keeps the switch and its place in Apple Home.
    if (
      !accessory
      && this.vacuums.length === 1
      && this.cachedRoomSettingsAccessories.length === 1
    ) {
      accessory = this.cachedRoomSettingsAccessories[0];
    }

    if (!accessory) {
      accessory = new this.api.platformAccessory(
        name,
        accessoryUuid,
        Categories.SWITCH,
      );
      accessory.context.movaRoomSettings = true;
      this.api.registerPlatformAccessories(
        PLUGIN_NAME,
        PLATFORM_NAME,
        [accessory],
      );
    }

    accessory
      .getService(Service.AccessoryInformation)
      ?.setCharacteristic(Characteristic.Manufacturer, 'MOVA')
      .setCharacteristic(Characteristic.Model, `${device.model} Raumeinstellungen`)
      .setCharacteristic(
        Characteristic.SerialNumber,
        `${String(device.did)}-room-settings`,
      );

    const on = (
      accessory.getService(Service.Switch)
      ?? accessory.addService(Service.Switch, name)
    ).getCharacteristic(Characteristic.On);

    on.onGet(() => roomSettings.isActive());
    on.onSet(async value => {
      const active = Boolean(value);

      try {
        await roomSettings.runInOrder(() => roomSettings.write(active));
        log.info(
          `Raumeinstellungen aus der MOVA-App ${active ? 'eingeschaltet' : 'ausgeschaltet'}.`,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);

        log.error(`Raumeinstellungen konnten nicht umgeschaltet werden: ${message}`);
        throw new this.api.hap.HapStatusError(
          this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
        );
      }
    });
    roomSettings.onChange(active => {
      on.updateValue(active);
    });
    log.info('Schalter „Raumeinstellungen“ für Apple Home bereitgestellt.');
  }

  private async synchronizePresetAccessories(): Promise<void> {
    const configuredPresets = parseMovaCleaningPresets(
      this.config.presets,
    );

    if (configuredPresets.length === 0) {
      if (this.cachedPresetAccessories.length > 0) {
        this.api.unregisterPlatformAccessories(
          PLUGIN_NAME,
          PLATFORM_NAME,
          this.cachedPresetAccessories,
        );
      }

      return;
    }

    const cloud = this.cloud;
    const primaryVacuum = this.vacuums[0];

    if (!cloud || !primaryVacuum) {
      this.log.warn(
        'Reinigungspresets können ohne MOVA-Verbindung nicht bereitgestellt werden.',
      );
      return;
    }

    const presetVacuums = new Map<MovaCleaningPreset, MovaVacuum | undefined>(
      configuredPresets.map(preset => [
        preset,
        preset.deviceId === undefined
          ? primaryVacuum
          : this.vacuums.find(
            vacuum => String(vacuum.device.did) === preset.deviceId,
          ),
      ]),
    );
    const floorsByVacuum = await this.loadPresetFloors(
      cloud,
      new Set(presetVacuums.values()),
    );

    const activeAccessoryUuids = new Set<string>();

    for (const [preset, vacuum] of presetVacuums) {
      const uuid = this.api.hap.uuid.generate(
        `${PLUGIN_NAME}:${
          preset.deviceId ?? String(primaryVacuum.device.did)
        }:preset:${preset.id}`,
      );

      activeAccessoryUuids.add(uuid);

      if (!vacuum) {
        this.log.warn(
          `Preset „${preset.name}“ gehört zu einem Saugroboter, der nicht verfügbar ist.`,
        );
        continue;
      }

      // The diagnostic mode must never be able to send a command.
      if (
        vacuum.experimental
        && this.experimentalModelMode !== 'enabled'
      ) {
        continue;
      }

      const { device } = vacuum;
      const floors = floorsByVacuum.get(vacuum);
      const missingRoomNames = floors
        ? preset.rooms
          .filter(({ roomId }) => !floors.areas.some(({ room }) =>
            room.id === roomId
            && (!floors.hasSeveralMaps
              || preset.mapId === undefined
              || preset.mapId === room.mapId)))
          .map(room => room.roomName)
        : [];

      if (missingRoomNames.length > 0) {
        this.log.warn(
          `Preset „${preset.name}“ enthält nicht mehr vorhandene Räume: ${
            missingRoomNames.join(', ')
          }.`,
        );
      }

      let accessory = this.cachedPresetAccessories.find(
        cachedAccessory => cachedAccessory.UUID === uuid,
      );

      if (!accessory) {
        accessory = new this.api.platformAccessory(
          preset.name,
          uuid,
          this.api.hap.Categories.SWITCH,
        );
        accessory.context.movaPresetId = preset.id;

        this.api.registerPlatformAccessories(
          PLUGIN_NAME,
          PLATFORM_NAME,
          [accessory],
        );
      }

      accessory.displayName = preset.name;
      accessory.context.movaPresetId = preset.id;

      accessory
        .getService(this.api.hap.Service.AccessoryInformation)
        ?.setCharacteristic(
          this.api.hap.Characteristic.Manufacturer,
          'MOVA',
        )
        .setCharacteristic(
          this.api.hap.Characteristic.Model,
          `${device.model} Preset`,
        )
        .setCharacteristic(
          this.api.hap.Characteristic.SerialNumber,
          `${String(device.did)}-${preset.id}`,
        );

      const switchService = accessory.getService(
        this.api.hap.Service.Switch,
      ) ?? accessory.addService(
        this.api.hap.Service.Switch,
        preset.name,
      );

      switchService.setCharacteristic(
        this.api.hap.Characteristic.Name,
        preset.name,
      );

      switchService
        .getCharacteristic(this.api.hap.Characteristic.On)
        .onGet(() => false)
        .onSet(async value => {
          if (!value) {
            return;
          }

          try {
            await this.runCleaningPreset(
              cloud,
              vacuum,
              preset,
              floors,
            );
          } finally {
            switchService.updateCharacteristic(
              this.api.hap.Characteristic.On,
              false,
            );
          }
        });

      this.api.updatePlatformAccessories([accessory]);
    }

    const staleAccessories = this.cachedPresetAccessories.filter(
      accessory => !activeAccessoryUuids.has(accessory.UUID),
    );

    if (staleAccessories.length > 0) {
      this.api.unregisterPlatformAccessories(
        PLUGIN_NAME,
        PLATFORM_NAME,
        staleAccessories,
      );
    }

    this.log.info(
      `${configuredPresets.length} MOVA-Reinigungspreset(s) für Apple Home bereitgestellt.`,
    );

    if (this.isHapDisabled()) {
      this.log.warn(
        'Die Preset-Taster benötigen HAP. Aktiviere HAP für die MOVA-Child-Bridge und kopple deren HomeKit-Code zusätzlich zum Matter-Saugroboter.',
      );
    }
  }

  private async loadPresetFloors(
    cloud: MovaCloud,
    vacuums: ReadonlySet<MovaVacuum | undefined>,
  ): Promise<Map<MovaVacuum, MovaFloors>> {
    const floors = new Map<MovaVacuum, MovaFloors>();

    await Promise.all([...vacuums].map(async vacuum => {
      if (!vacuum) {
        return;
      }

      try {
        const maps = await cloud.getMaps(vacuum.device);

        floors.set(vacuum, new MovaFloors(cloud, vacuum.device, maps));
      } catch (error: unknown) {
        const message = error instanceof Error
          ? error.message
          : String(error);

        vacuum.log.warn(
          `Preset-Räume konnten beim Start nicht geprüft werden: ${message}`,
        );
      }
    }));

    return floors;
  }

  private async runCleaningPreset(
    cloud: MovaCloud,
    { device, log }: MovaVacuum,
    preset: MovaCleaningPreset,
    knownFloors: MovaFloors | undefined,
  ): Promise<void> {
    const { did } = device;
    const deviceId = String(did);

    if (this.presetCommandsRunning.has(deviceId)) {
      throw new Error(
        'Ein anderes MOVA-Reinigungspreset wird bereits gestartet.',
      );
    }

    this.presetCommandsRunning.add(deviceId);

    const roomNames = preset.rooms
      .map(room => room.roomName)
      .join(', ');

    try {
      log.info(
        `Preset-Befehl: „${preset.name}“ (${roomNames}; ${
          getPresetModeLabel(preset.mode)
        }) …`,
      );

      // The maps are missing when they could not be read at startup.
      const floors = knownFloors
        ?? new MovaFloors(cloud, device, await cloud.getMaps(device));
      const newMapName = await floors.prepareRooms(
        preset.rooms.map(room => room.roomId),
        preset.mapId,
      );

      if (newMapName) {
        log.info(`Karte gewechselt: ${newMapName}.`);
      }

      if (preset.mode === 'automatic') {
        await cloud.setCustomizedCleaning(
          did,
          true,
        );
        await cloud.waitForCustomizedCleaning(
          did,
          true,
        );
      } else {
        await cloud.setCustomizedCleaning(
          did,
          false,
        );
        await cloud.setCleaningMode(
          did,
          preset.mode,
        );
        await cloud.waitForCustomizedCleaning(
          did,
          false,
        );
      }

      await cloud.startRoomCleaning(
        did,
        preset.rooms.map(room => room.roomId),
        createPresetRoomCleaningSelections(preset),
      );

      log.info(
        `Preset-Befehl erfolgreich: „${preset.name}“.`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      log.error(
        `Preset-Befehl fehlgeschlagen: „${preset.name}“ – ${message}`,
      );
      throw error;
    } finally {
      this.presetCommandsRunning.delete(deviceId);
    }
  }

  private async readExperimentalStatus(
    cloud: MovaCloud,
    { device, log }: MovaVacuum,
  ): Promise<{
    readable: boolean;
    value?: Awaited<ReturnType<MovaCloud['getVacuumStatus']>>;
  }> {
    try {
      return {
        readable: true,
        value: await cloud.getVacuumStatus(
          device.did,
        ),
      };
    } catch (error: unknown) {
      log.warn(error instanceof MovaCloudError
        ? error.message
        : 'MOVA diagnostic status could not be read; private error details omitted.');
      return { readable: false };
    }
  }

  private async readExperimentalRooms(
    cloud: MovaCloud,
    { device, log }: MovaVacuum,
  ): Promise<{
    readable: boolean;
    count?: number;
  }> {
    try {
      const rooms = await cloud.getRooms(
        device,
      );

      return {
        readable: true,
        count: rooms.length,
      };
    } catch (error: unknown) {
      log.warn(error instanceof MovaCloudError
        ? error.message
        : 'MOVA diagnostic rooms could not be read; private error details omitted.');
      return { readable: false };
    }
  }
}

export default (api: API): void => {
  api.registerPlatform(
    PLUGIN_NAME,
    PLATFORM_NAME,
    MovaVacuumPlatform,
  );
};
