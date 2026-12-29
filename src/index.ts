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
import { getLogLanguage, setLogLanguage, text } from './mova-text.js';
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
    setLogLanguage(getLogLanguage({
      region: config.region,
      country: config.country,
      language: config.language,
    }));
    this.log.info(text('MOVA-Plugin wird gestartet', 'Starting the MOVA plugin'));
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
      text(
        `Veraltetes HAP-Zubehör wird entfernt: ${accessory.displayName}.`,
        `Removing outdated HAP accessory: ${accessory.displayName}.`,
      ),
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
        text(
          `Nächster Verbindungsversuch zur MOVA-Cloud in ${delay / 1000} Sekunden.`,
          `Next attempt to connect to the MOVA cloud in ${delay / 1000} seconds.`,
        ),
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
        text(
          'MOVA-Login übersprungen: E-Mail-Adresse oder Passwort fehlt.',
          'MOVA login skipped: email address or password is missing.',
        ),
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
      this.log.info(text(
        'Verbindung zur MOVA-Cloud wird hergestellt …',
        'Connecting to the MOVA cloud …',
      ));
      await this.cloud.login();

      if (this.cloud.isAuthenticated()) {
        this.log.info(
          text(
            'Verbindung zur MOVA-Cloud wurde erfolgreich hergestellt.',
            'Connected to the MOVA cloud.',
          ),
        );
      }

      const devices = await this.cloud.getDevices();

      if (devices.length === 0) {
        this.log.warn(
          text(
            'Im MOVA-Konto wurden keine Geräte gefunden.',
            'No devices were found in the MOVA account.',
          ),
        );
        return;
      }

      this.log.info(
        text(
          `${devices.length} MOVA-Gerät(e) im Konto gefunden.`,
          `${devices.length} MOVA device(s) found in the account.`,
        ),
      );

      for (const device of devices) {
        const name =
          device.customName?.trim()
          || device.deviceInfo?.displayName?.trim()
          || text('Unbenanntes Gerät', 'Unnamed device');

        this.log.info(
          text(
            `MOVA-Gerät gefunden: ${name} – Modell ${device.model}`,
            `MOVA device found: ${name} – model ${device.model}`,
          ),
        );
      }

      const vacuums = sortMovaVacuums(devices);

      if (vacuums.length === 0) {
        this.log.warn(
          text(
            'Kein unterstützter MOVA-Saugroboter im Konto gefunden.',
            'No supported MOVA robot vacuum was found in the account.',
          ),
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
          `${text('Ausgewählte MOVA-Saugroboter', 'Selected MOVA vacuums')}: ${
            this.vacuums.map(vacuum => vacuum.name).join(', ')
          }.`,
        );
      }
    } catch (error: unknown) {
      const message =
        error instanceof MovaCloudError || error instanceof MovaConfigurationError
          ? error.message
          : 'Unexpected connection error; private error details omitted.';

      this.log.error(text(`MOVA-Cloud-Fehler: ${message}`, `MOVA cloud error: ${message}`));
      this.connectRetryNeeded = isRetryableConnectError(error);

      if (!this.connectRetryNeeded) {
        this.log.error(
          text(
            'MOVA hat die Anmeldung oder Einstellung abgelehnt. Es folgt kein '
            + 'weiterer Versuch, damit das Konto nicht gesperrt wird. Bitte die '
            + 'Plugin-Einstellungen prüfen und Homebridge neu starten.',
            'MOVA rejected the login or a setting. There will be no further '
            + 'attempt, so that the account does not get locked. Please check the '
            + 'plugin settings and restart Homebridge.',
          ),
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
          ? text(
            'Bekanntes, aber mit diesem Plugin noch nicht getestetes '
            + `MOVA-Modell erkannt: ${candidate.name} (${model}).`,
            'Known MOVA model that has not been tested with this plugin yet: '
            + `${candidate.name} (${model}).`,
          )
          : text(
            `Nicht getestetes MOVA-Modell erkannt: ${model}.`,
            `Untested MOVA model detected: ${model}.`,
          ),
      );
    }

    this.log.warn(
      text(
        `Unterstützung für dieses Modell anfragen: ${MODEL_SUPPORT_REQUEST_URL}`,
        `Request support for this model: ${MODEL_SUPPORT_REQUEST_URL}`,
      ),
    );

    if (this.experimentalModelMode === 'off') {
      this.log.warn(
        text(
          'Experimentelle Modellunterstützung ist deaktiviert. '
          + 'Nicht getestete Saugroboter werden nicht veröffentlicht.',
          'Experimental model support is disabled. '
          + 'Untested vacuums are not published.',
        ),
      );
    }
  }

  private async publishMatterVacuums(): Promise<void> {
    await this.cloudReady;

    if (!this.cloud) {
      this.log.warn(
        text(
          'Matter-Saugroboter kann ohne MOVA-Verbindung nicht veröffentlicht werden.',
          'The Matter vacuum cannot be published without a MOVA connection.',
        ),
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
          text(
            `Bereinigter MOVA-Diagnosebericht: ${JSON.stringify(report)}`,
            `Sanitized MOVA diagnostic report: ${JSON.stringify(report)}`,
          ),
        );
        this.log.warn(
          text(
            'Der Bericht enthält keine Zugangsdaten, Geräte-ID oder Raumnamen.',
            'The report contains no credentials, device ID or room names.',
          ),
        );

        if (this.experimentalModelMode === 'diagnostic') {
          log.warn(
            text(
              'Der sichere Diagnosemodus sendet keine Steuerbefehle und '
              + 'veröffentlicht kein Matter-Gerät.',
              'The safe diagnostic mode sends no control commands and '
              + 'publishes no Matter device.',
            ),
          );
          return;
        }

        if (!status.readable) {
          log.error(
            text(
              'Das experimentelle Modell liefert keinen kompatiblen Status. '
              + 'Die Matter-Veröffentlichung wird aus Sicherheitsgründen abgebrochen.',
              'The experimental model returns no compatible status. '
              + 'For safety, it is not published in Matter.',
            ),
          );
          return;
        }

        log.warn(
          text(
            'Experimentelle Vollfreigabe ist aktiv. Steuerbefehle für dieses '
            + 'Modell wurden vom Plugin-Autor nicht mit echter Hardware geprüft.',
            'Experimental full access is active. The plugin author has not '
            + 'tested control commands for this model on real hardware.',
          ),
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
        text(
          `Matter-Saugroboter konnte nicht veröffentlicht werden: ${message}`,
          `The Matter vacuum could not be published: ${message}`,
        ),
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
        text(
          'Der Schalter „Raumeinstellungen“ braucht HAP für die MOVA-Child-Bridge und wird nicht angezeigt.',
          'The room settings switch ("Raumeinstellungen") needs HAP on the MOVA child bridge and is not shown.',
        ),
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
          text(
            `Raumeinstellungen aus der MOVA-App ${active ? 'eingeschaltet' : 'ausgeschaltet'}.`,
            `Room settings from the MOVA app turned ${active ? 'on' : 'off'}.`,
          ),
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);

        log.error(text(
          `Raumeinstellungen konnten nicht umgeschaltet werden: ${message}`,
          `Room settings could not be switched: ${message}`,
        ));
        throw new this.api.hap.HapStatusError(
          this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
        );
      }
    });
    roomSettings.onChange(active => {
      on.updateValue(active);
    });
    log.info(text(
      'Schalter „Raumeinstellungen“ für Apple Home bereitgestellt.',
      'Room settings switch ("Raumeinstellungen") is available in Apple Home.',
    ));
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
        text(
          'Reinigungspresets können ohne MOVA-Verbindung nicht bereitgestellt werden.',
          'Cleaning presets are not available without a MOVA connection.',
        ),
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
          text(
            `Preset „${preset.name}“ gehört zu einem Saugroboter, der nicht verfügbar ist.`,
            `Preset "${preset.name}" belongs to a vacuum that is not available.`,
          ),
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
          `${text(
            `Preset „${preset.name}“ enthält nicht mehr vorhandene Räume`,
            `Preset "${preset.name}" contains rooms that no longer exist`,
          )}: ${missingRoomNames.join(', ')}.`,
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
      text(
        `${configuredPresets.length} MOVA-Reinigungspreset(s) für Apple Home bereitgestellt.`,
        `${configuredPresets.length} MOVA cleaning preset(s) available in Apple Home.`,
      ),
    );

    if (this.isHapDisabled()) {
      this.log.warn(
        text(
          'Die Preset-Taster benötigen HAP. Aktiviere HAP für die MOVA-Child-Bridge und kopple deren HomeKit-Code zusätzlich zum Matter-Saugroboter.',
          'The preset buttons need HAP. Enable HAP for the MOVA child bridge and pair its HomeKit code in addition to the Matter vacuum.',
        ),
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
          text(
            `Preset-Räume konnten beim Start nicht geprüft werden: ${message}`,
            `Preset rooms could not be checked at startup: ${message}`,
          ),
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
        text(
          'Ein anderes MOVA-Reinigungspreset wird bereits gestartet.',
          'Another MOVA cleaning preset is already being started.',
        ),
      );
    }

    this.presetCommandsRunning.add(deviceId);

    const roomNames = preset.rooms
      .map(room => room.roomName)
      .join(', ');

    try {
      log.info(
        `${text(
          `Preset-Befehl: „${preset.name}“`,
          `Preset command: "${preset.name}"`,
        )} (${roomNames}; ${getPresetModeLabel(preset.mode)}) …`,
      );

      // The maps are missing when they could not be read at startup.
      const floors = knownFloors
        ?? new MovaFloors(cloud, device, await cloud.getMaps(device));
      const newMapName = await floors.prepareRooms(
        preset.rooms.map(room => room.roomId),
        preset.mapId,
      );

      if (newMapName) {
        log.info(text(`Karte gewechselt: ${newMapName}.`, `Map changed: ${newMapName}.`));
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
        text(
          `Preset-Befehl erfolgreich: „${preset.name}“.`,
          `Preset command succeeded: "${preset.name}".`,
        ),
      );
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      log.error(
        text(
          `Preset-Befehl fehlgeschlagen: „${preset.name}“ – ${message}`,
          `Preset command failed: "${preset.name}" – ${message}`,
        ),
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
