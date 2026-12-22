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
  isMovaVacuumModel,
  isTestedMovaModel,
  MODEL_SUPPORT_REQUEST_URL,
  type ExperimentalModelMode,
} from './mova-devices.js';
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
} from './mova-start.js';

const PLUGIN_NAME = 'homebridge-mova';
const PLATFORM_NAME = 'MovaVacuum';

class MovaVacuumPlatform implements DynamicPlatformPlugin {
  private readonly cloudReady: Promise<void>;
  private readonly cachedPresetAccessories: PlatformAccessory[] = [];
  private cachedRoomSettingsAccessory?: PlatformAccessory;
  private cloud?: MovaCloud;
  private selectedDevice?: MovaDevice;
  private experimentalModelMode: ExperimentalModelMode = 'off';
  private selectedDeviceIsExperimental = false;
  private presetCommandRunning = false;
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
      this.cachedRoomSettingsAccessory = accessory;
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
    await this.publishMatterVacuum();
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

      const testedVacuum = devices.find(
        device => isTestedMovaModel(device.model),
      );

      if (testedVacuum) {
        this.selectedDevice = testedVacuum;

        const selectedName =
          testedVacuum.customName?.trim()
          || testedVacuum.deviceInfo?.displayName?.trim()
          || 'MOVA Saugroboter';

        this.log.info(
          `Unterstützter MOVA-Saugroboter ausgewählt: ${selectedName}.`,
        );
        return;
      }

      const knownCandidateVacuum = devices.find(
        device => getKnownUntestedMovaModel(device.model) !== undefined,
      );

      const experimentalVacuum = knownCandidateVacuum ?? devices.find(
        device => isMovaVacuumModel(device.model),
      );

      if (!experimentalVacuum) {
        this.log.warn(
          'Kein unterstützter MOVA-Saugroboter im Konto gefunden.',
        );
        return;
      }

      const knownCandidate = getKnownUntestedMovaModel(
        experimentalVacuum.model,
      );

      if (knownCandidate) {
        this.log.warn(
          'Bekanntes, aber mit diesem Plugin noch nicht getestetes '
          + `MOVA-Modell erkannt: ${knownCandidate.name} `
          + `(${experimentalVacuum.model}).`,
        );
      } else {
        this.log.warn(
          `Nicht getestetes MOVA-Modell erkannt: ${experimentalVacuum.model}.`,
        );
      }
      this.log.warn(
        `Unterstützung für dieses Modell anfragen: ${MODEL_SUPPORT_REQUEST_URL}`,
      );

      if (this.experimentalModelMode === 'off') {
        this.log.warn(
          'Experimentelle Modellunterstützung ist deaktiviert. '
          + 'Der Saugroboter wird nicht veröffentlicht.',
        );
        return;
      }

      this.selectedDevice = experimentalVacuum;
      this.selectedDeviceIsExperimental = true;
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

  private async publishMatterVacuum(): Promise<void> {
    await this.cloudReady;

    if (!this.cloud) {
      this.log.warn(
        'Matter-Saugroboter kann ohne MOVA-Verbindung nicht veröffentlicht werden.',
      );
      return;
    }

    if (!this.selectedDevice) {
      return;
    }

    try {
      if (this.selectedDeviceIsExperimental) {
        const status = await this.readExperimentalStatus();
        const rooms = await this.readExperimentalRooms();
        const report = createMovaDiagnosticReport(
          this.selectedDevice,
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
          this.log.warn(
            'Der sichere Diagnosemodus sendet keine Steuerbefehle und '
            + 'veröffentlicht kein Matter-Gerät.',
          );
          return;
        }

        if (!status.readable) {
          this.log.error(
            'Das experimentelle Modell liefert keinen kompatiblen Status. '
            + 'Die Matter-Veröffentlichung wird aus Sicherheitsgründen abgebrochen.',
          );
          return;
        }

        this.log.warn(
          'Experimentelle Vollfreigabe ist aktiv. Steuerbefehle für dieses '
          + 'Modell wurden vom Plugin-Autor nicht mit echter Hardware geprüft.',
        );
      }

      const roomSettings = new MovaRoomSettings(
        this.cloud,
        this.selectedDevice.did,
      );

      this.publishRoomSettingsSwitch(roomSettings);
      await registerMovaMatterVacuum(
        this.api,
        this.log,
        this.cloud,
        this.selectedDevice,
        createMovaRoomStore(this.api.user.storagePath()),
        undefined,
        roomSettings,
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      this.log.error(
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
  private publishRoomSettingsSwitch(roomSettings: MovaRoomSettings): void {
    if (this.isHapDisabled()) {
      this.log.info(
        'Der Schalter „Raumeinstellungen“ braucht HAP für die MOVA-Child-Bridge und wird nicht angezeigt.',
      );
      return;
    }

    const { Service, Characteristic, Categories, uuid } = this.api.hap;
    const device = this.selectedDevice!;
    const name = 'Raumeinstellungen';
    let accessory = this.cachedRoomSettingsAccessory;

    if (!accessory) {
      accessory = new this.api.platformAccessory(
        name,
        uuid.generate(`${PLUGIN_NAME}:${String(device.did)}:room-settings`),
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
        this.log.info(
          `Raumeinstellungen aus der MOVA-App ${active ? 'eingeschaltet' : 'ausgeschaltet'}.`,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);

        this.log.error(`Raumeinstellungen konnten nicht umgeschaltet werden: ${message}`);
        throw new this.api.hap.HapStatusError(
          this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
        );
      }
    });
    roomSettings.onChange(active => {
      on.updateValue(active);
    });
    this.log.info('Schalter „Raumeinstellungen“ für Apple Home bereitgestellt.');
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

    // The diagnostic mode must never be able to send a command.
    if (
      this.selectedDeviceIsExperimental
      && this.experimentalModelMode !== 'enabled'
    ) {
      return;
    }

    if (!this.cloud || !this.selectedDevice) {
      this.log.warn(
        'Reinigungspresets können ohne MOVA-Verbindung nicht bereitgestellt werden.',
      );
      return;
    }

    const currentRoomIds = new Set<number>();

    try {
      const currentRooms = await this.cloud.getRooms(this.selectedDevice);

      for (const room of currentRooms) {
        currentRoomIds.add(room.id);
      }
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      this.log.warn(
        `Preset-Räume konnten beim Start nicht geprüft werden: ${message}`,
      );
    }

    const activeAccessoryUuids = new Set<string>();

    for (const preset of configuredPresets) {
      const missingRoomNames = currentRoomIds.size > 0
        ? preset.rooms
          .filter(room => !currentRoomIds.has(room.roomId))
          .map(room => room.roomName)
        : [];

      if (missingRoomNames.length > 0) {
        this.log.warn(
          `Preset „${preset.name}“ enthält nicht mehr vorhandene Räume: ${
            missingRoomNames.join(', ')
          }.`,
        );
      }

      const uuid = this.api.hap.uuid.generate(
        `${PLUGIN_NAME}:${String(this.selectedDevice.did)}:preset:${preset.id}`,
      );
      activeAccessoryUuids.add(uuid);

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
          `${this.selectedDevice.model} Preset`,
        )
        .setCharacteristic(
          this.api.hap.Characteristic.SerialNumber,
          `${String(this.selectedDevice.did)}-${preset.id}`,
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
            await this.runCleaningPreset(preset);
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

  private async runCleaningPreset(
    preset: MovaCleaningPreset,
  ): Promise<void> {
    if (!this.cloud || !this.selectedDevice) {
      throw new Error(
        'Das Reinigungspreset kann ohne MOVA-Verbindung nicht gestartet werden.',
      );
    }

    if (this.presetCommandRunning) {
      throw new Error(
        'Ein anderes MOVA-Reinigungspreset wird bereits gestartet.',
      );
    }

    this.presetCommandRunning = true;

    const roomNames = preset.rooms
      .map(room => room.roomName)
      .join(', ');

    try {
      this.log.info(
        `Preset-Befehl: „${preset.name}“ (${roomNames}; ${
          getPresetModeLabel(preset.mode)
        }) …`,
      );

      if (preset.mode === 'automatic') {
        await this.cloud.setCustomizedCleaning(
          this.selectedDevice.did,
          true,
        );
        await this.cloud.waitForCustomizedCleaning(
          this.selectedDevice.did,
          true,
        );
      } else {
        await this.cloud.setCustomizedCleaning(
          this.selectedDevice.did,
          false,
        );
        await this.cloud.setCleaningMode(
          this.selectedDevice.did,
          preset.mode,
        );
        await this.cloud.waitForCustomizedCleaning(
          this.selectedDevice.did,
          false,
        );
      }

      await this.cloud.startRoomCleaning(
        this.selectedDevice.did,
        preset.rooms.map(room => room.roomId),
        createPresetRoomCleaningSelections(preset),
      );

      this.log.info(
        `Preset-Befehl erfolgreich: „${preset.name}“.`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      this.log.error(
        `Preset-Befehl fehlgeschlagen: „${preset.name}“ – ${message}`,
      );
      throw error;
    } finally {
      this.presetCommandRunning = false;
    }
  }

  private async readExperimentalStatus(): Promise<{
    readable: boolean;
    value?: Awaited<ReturnType<MovaCloud['getVacuumStatus']>>;
  }> {
    try {
      return {
        readable: true,
        value: await this.cloud!.getVacuumStatus(
          this.selectedDevice!.did,
        ),
      };
    } catch (error: unknown) {
      this.log.warn(error instanceof MovaCloudError
        ? error.message
        : 'MOVA diagnostic status could not be read; private error details omitted.');
      return { readable: false };
    }
  }

  private async readExperimentalRooms(): Promise<{
    readable: boolean;
    count?: number;
  }> {
    try {
      const rooms = await this.cloud!.getRooms(
        this.selectedDevice!,
      );

      return {
        readable: true,
        count: rooms.length,
      };
    } catch (error: unknown) {
      this.log.warn(error instanceof MovaCloudError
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
