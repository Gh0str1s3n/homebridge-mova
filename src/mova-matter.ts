import type {
  API,
  Logging,
  MatterAccessory,
} from 'homebridge';

import type {
  MovaCloud,
  MovaDevice,
  MovaRoom,
  MovaVacuumStatus,
} from './mova-cloud.js';
import { getMovaFault, type MovaFaultResult } from './mova-faults.js';
import { withUniqueRoomNames } from './mova-map.js';
import type { MovaRoomStore } from './mova-start.js';

import {
  getMovaMode,
  getReportedMode,
  isRegularSuctionLevel,
  modeUsesMop,
  MOVA_CLEANING_MODES,
} from './mova-modes.js';
import { createStandardRoomCleaningSelections } from './mova-cleaning.js';
import { MovaRunProgress } from './mova-progress.js';
import { MovaRoomSettings } from './mova-room-settings.js';

const PLUGIN_NAME = 'homebridge-mova';
const MATTER_PLATFORM_NAME = 'MovaVacuum';
const STATUS_UPDATE_INTERVAL_MS = 10_000;
const MODE_WRITE_PROTECTION_MS = 15_000;
const COMMAND_STATUS_DELAY_MS = 2_500;
const ROOM_RETRY_DELAYS_MS = [5_000, 15_000, 30_000];

// Cleaning, returning, emptying the bin, washing the mop or filling the tank.
const ACTIVE_OPERATIONAL_STATES = [1, 64, 67, 68, 69];

// A live map that is older no longer tells where the vacuum is.
const LIVE_MAP_MAX_AGE_MS = 60_000;

export function getRunMode(
  status: MovaVacuumStatus,
  operationalState: number,
  cancelled = false,
): number {
  if (operationalState === 1 || operationalState === 2) {
    return 1;
  }

  // Washing the mop, emptying the dust bin or charging in between does not end
  // the run. State 5 is the way home after the work is done.
  const taskIsOpen = (status.taskStatus ?? 0) > 0;
  const stationBreak = operationalState >= 64 && status.state !== 5;

  return taskIsOpen && stationBreak && !cancelled ? 1 : 0;
}

function getOperationalState(device: MovaDevice): number {
  switch (device.latestStatus) {
    case 1:
    case 7:
    case 12:
    case 23:
    case 25:
    case 37:
    case 38:
    case 96:
    case 97:
    case 101:
    case 103:
    case 104:
    case 105:
    case 107:
      return 1;

    case 3:
    case 4:
    case 21:
      return 2;

    case 5:
      return 64;

    case 6:
      return 65;

    case 13:
      return 66;

    case 22:
    case 34:
      return 67;

    case 9:
      return 68;

    case 20:
      return 69;

    default:
      return 0;
  }
}

export function getLiveOperationalState(
  status: MovaVacuumStatus,
): number {
  const pausedTaskStatuses = [
    6,
    7,
    8,
    9,
    10,
    11,
    12,
    13,
    14,
    15,
    16,
    17,
    18,
  ];

  const runningStates = [1, 7, 12];
  const runningStatuses = [
    2,
    4,
    5,
    18,
    19,
    20,
    22,
    23,
    24,
  ];

  if (status.state === 4 || status.status === 12) {
    return 3;
  }

  if (
    status.state === 9
    || status.selfWashBaseStatus === 1
  ) {
    return 68;
  }

  if (
    status.state === 20
    || status.selfWashBaseStatus === 5
  ) {
    return 69;
  }

  if (status.state === 22 || status.state === 34) {
    return 67;
  }

  if (
    status.state === 5
    || status.state === 10
    || status.chargingStatus === 5
    || status.status === 3
    || status.selfWashBaseStatus === 3
  ) {
    return 64;
  }

  if (
    status.state === 3
    || status.state === 21
    || status.status === 1
    || (
      status.taskStatus !== undefined
      && pausedTaskStatuses.includes(status.taskStatus)
    )
  ) {
    return 2;
  }

  if (
    (
      status.state !== undefined
      && runningStates.includes(status.state)
    )
    || (
      status.status !== undefined
      && runningStatuses.includes(status.status)
    )
  ) {
    return 1;
  }

  const batteryIsFullAtStation =
    status.battery !== undefined
    && status.battery >= 100
    && (
      status.state === 6
      || status.state === 8
      || status.state === 13
      || status.status === 6
      || status.status === 14
    )
    && (
      status.chargingStatus === 1
      || status.chargingStatus === 3
    );

  if (batteryIsFullAtStation) {
    return 0;
  }

  if (
    status.state === 6
    || status.chargingStatus === 1
    || status.status === 6
  ) {
    return 65;
  }

  if (
    status.state === 13
    || status.chargingStatus === 3
  ) {
    return 66;
  }

  return 0;
}

function getCleaningModeLabel(
  mode: number | undefined,
): string {
  return getMovaMode(mode)?.label ?? 'Unbekannt';
}

function getBatteryLevel(device: MovaDevice): number {
  const battery = device.battery ?? 0;
  return Math.min(100, Math.max(0, battery));
}

function clampBatteryLevel(battery: number): number {
  return Math.min(100, Math.max(0, battery));
}

async function loadRooms(
  log: Logging,
  cloud: MovaCloud,
  device: MovaDevice,
  roomStore: MovaRoomStore,
  retryDelays: readonly number[],
): Promise<MovaRoom[]> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const rooms = await cloud.getRooms(device);

      log.info(
        `${rooms.length} MOVA-Räume für Apple Home geladen: ${
          rooms.map(room => room.name).join(', ')
        }.`,
      );

      try {
        await roomStore.save(device.did, rooms);
      } catch {
        log.warn('MOVA-Räume konnten nicht zwischengespeichert werden.');
      }

      return rooms;
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      log.warn(`MOVA-Räume konnten nicht geladen werden: ${message}`);
    }

    const delay = retryDelays[attempt];

    if (delay === undefined) {
      break;
    }

    await new Promise<void>(resolve => {
      setTimeout(resolve, delay);
    });
  }

  const savedRooms = withUniqueRoomNames(
    await roomStore.load(device.did),
  );

  log.warn(
    savedRooms.length > 0
      ? `${savedRooms.length} zuletzt bekannte MOVA-Räume werden verwendet.`
      : 'Der Saugroboter wird ohne Raumauswahl veröffentlicht.',
  );

  return savedRooms;
}

export async function registerMovaMatterVacuum(
  api: API,
  log: Logging,
  cloud: MovaCloud,
  device: MovaDevice,
  roomStore: MovaRoomStore,
  roomRetryDelays: readonly number[] = ROOM_RETRY_DELAYS_MS,
  roomSettings = new MovaRoomSettings(cloud, device.did),
): Promise<string | undefined> {
  const matter = api.matter;

  if (!matter || !api.isMatterEnabled()) {
    log.warn(
      'Matter ist nicht aktiviert. Der native Saugroboter wird übersprungen.',
    );
    return undefined;
  }

  const displayName =
    device.customName?.trim()
    || device.deviceInfo?.displayName?.trim()
    || 'MOVA Saugroboter';

  const operationalState = getOperationalState(device);
  const battery = getBatteryLevel(device);
  const uuid = matter.uuid.generate(
    `${PLUGIN_NAME}:${String(device.did)}`,
  );

  const rooms = await loadRooms(
    log,
    cloud,
    device,
    roomStore,
    roomRetryDelays,
  );

  const roomById = new Map(
    rooms.map(room => [room.id, room]),
  );

  let selectedCleaningMode = 2;
  let selectedRoomIds: number[] = [];
  let modeWriteProtectedUntil = 0;
  let statusUpdateRunning = false;
  let lastStatusSignature = '';
  let statusErrorWasLogged = false;
  let lastFaultLabel: string | undefined;
  let currentRoomId: number | null = null;
  let locationRequestRunning = false;
  let locationErrorWasLogged = false;
  let vacuumIsCleaning = false;
  let lastSuctionLevel: number | undefined;
  let regularSuctionLevel = 1;
  let lastProgressSignature = '[]';
  let runStartedHere = false;
  let runWasSeen = false;
  let runWasCancelled = false;
  const progress = new MovaRunProgress();
  let immediateStatusTimer: NodeJS.Timeout | undefined;

  const updateMatterState = async (
    runMode: number,
    newOperationalState: number,
    matterError = 0,
  ): Promise<void> => {
    await matter.updateAccessoryState(
      uuid,
      'rvcRunMode',
      { currentMode: runMode },
    );

    await matter.updateAccessoryState(
      uuid,
      'rvcOperationalState',
      {
        operationalState: newOperationalState,
        operationalError: { errorStateId: matterError },
      },
    );
  };

  const configureCleaningMode = async (mode: number): Promise<void> => {
    const definition = getMovaMode(mode);

    if (!roomSettings.wasJustEnabled()) {
      await roomSettings.write(false);
    }

    await cloud.setCleaningMode(device.did, definition?.cleaningMode ?? 2);

    // The plain modes return to the suction level used before "quiet" or
    // "maximum". Mopping alone does not need one.
    const suctionLevel = definition?.suctionLevel
      ?? (
        mode === 1
        || lastSuctionLevel === undefined
        || isRegularSuctionLevel(lastSuctionLevel)
          ? undefined
          : regularSuctionLevel
      );

    if (suctionLevel !== undefined) {
      await cloud.setSuctionLevel(device.did, suctionLevel);
      lastSuctionLevel = suctionLevel;
    }
  };

  const publishProgress = async (): Promise<void> => {
    if (rooms.length === 0) {
      return;
    }

    const entries = progress.list();
    const signature = JSON.stringify(entries);

    if (signature === lastProgressSignature) {
      return;
    }

    await matter.updateAccessoryState(
      uuid,
      'serviceArea',
      { progress: entries },
    );
    lastProgressSignature = signature;
  };

  const followRun = async (
    runMode: number,
    taskStatus: number | undefined,
  ): Promise<void> => {
    if (runMode === 1) {
      if (!runWasSeen && !runStartedHere) {
        // Started in the MOVA app: the rooms are added as they are reached.
        progress.start([]);
        runWasCancelled = false;
      }

      runWasSeen = true;
    } else if (runWasSeen && !((taskStatus ?? 0) > 0)) {
      progress.finish(runWasCancelled);
      runWasSeen = false;
      runStartedHere = false;
    }

    await publishProgress();
  };

  const setCurrentRoom = async (roomId: number | null): Promise<void> => {
    if (roomId === currentRoomId) {
      return;
    }

    await matter.updateAccessoryState(
      uuid,
      'serviceArea',
      { currentArea: roomId },
    );
    currentRoomId = roomId;

    if (roomId !== null) {
      log.info(`${displayName} ist jetzt hier: ${roomById.get(roomId)?.name}.`);
    }
  };

  // Runs beside the status updates, so a slow map never delays them.
  const updateCurrentRoom = async (): Promise<void> => {
    if (rooms.length === 0 || locationRequestRunning) {
      return;
    }

    locationRequestRunning = true;

    try {
      const location = await cloud.getRobotLocation(device);
      const isCurrent = location?.timestamp === undefined
        || Date.now() - location.timestamp <= LIVE_MAP_MAX_AGE_MS;

      // Without a clear answer the last known room stays. The run may also
      // have ended while the map was loading.
      if (
        location
        && isCurrent
        && vacuumIsCleaning
        && roomById.has(location.roomId)
      ) {
        await setCurrentRoom(location.roomId);
        progress.visit(location.roomId);
        await publishProgress();
      }

      locationErrorWasLogged = false;
    } catch (error: unknown) {
      if (!locationErrorWasLogged) {
        const message = error instanceof Error
          ? error.message
          : String(error);

        log.warn(`MOVA-Live-Raum konnte nicht gelesen werden: ${message}`);
        locationErrorWasLogged = true;
      }
    } finally {
      locationRequestRunning = false;
    }
  };

  const logFaultChange = (
    fault: MovaFaultResult | undefined,
    errorCode: number | undefined,
  ): void => {
    if (fault?.label === lastFaultLabel) {
      return;
    }

    lastFaultLabel = fault?.label;

    if (fault) {
      log.warn(
        `${displayName} braucht Hilfe: ${fault.label} (MOVA-Code ${
          errorCode ?? 'unbekannt'
        }).`,
      );
    } else {
      log.info(`${displayName}: Fehler behoben.`);
    }
  };

  const updateLiveStatus = async (): Promise<void> => {
    if (statusUpdateRunning) {
      return;
    }

    statusUpdateRunning = true;

    try {
      const liveStatus = await cloud.getVacuumStatus(device.did);
      const reportedOperationalState =
        getLiveOperationalState(liveStatus);
      roomSettings.report(liveStatus.customizedCleaning);

      const fault = getMovaFault(
        liveStatus,
        ACTIVE_OPERATIONAL_STATES.includes(reportedOperationalState),
        roomSettings.isActive() || modeUsesMop(selectedCleaningMode),
      );
      const newOperationalState = fault ? 3 : reportedOperationalState;
      const runMode = getRunMode(
        liveStatus,
        newOperationalState,
        runWasCancelled,
      );

      await updateMatterState(
        runMode,
        newOperationalState,
        fault?.matterError,
      );
      logFaultChange(fault, liveStatus.errorCode);
      vacuumIsCleaning = newOperationalState === 1;

      if (vacuumIsCleaning) {
        void updateCurrentRoom();
      } else if (runMode === 0) {
        await setCurrentRoom(null);
      }

      await followRun(runMode, liveStatus.taskStatus);

      if (liveStatus.battery !== undefined) {
        const liveBattery =
          clampBatteryLevel(liveStatus.battery);

        await matter.updateAccessoryState(
          uuid,
          'powerSource',
          {
            batPercentRemaining: liveBattery * 2,
            batChargeLevel:
              liveBattery <= 10
                ? 2
                : liveBattery <= 20
                  ? 1
                  : 0,
            batChargeState:
              liveBattery >= 100
                && (
                  liveStatus.chargingStatus === 1
                  || liveStatus.chargingStatus === 3
                )
                ? 2
                : liveStatus.chargingStatus === 1
                  ? 1
                  : 3,
          },
        );
      }

      const reportedCleaningMode =
        getReportedMode(liveStatus);

      if (reportedCleaningMode !== undefined) {
        const modeMatchesSelection =
          reportedCleaningMode === selectedCleaningMode;
        const writeProtectionExpired =
          Date.now() >= modeWriteProtectedUntil;

        if (
          modeMatchesSelection
          || writeProtectionExpired
        ) {
          selectedCleaningMode = reportedCleaningMode;
          lastSuctionLevel = liveStatus.suctionLevel;

          if (
            !roomSettings.isActive()
            && isRegularSuctionLevel(lastSuctionLevel)
          ) {
            regularSuctionLevel = lastSuctionLevel;
          }

          await matter.updateAccessoryState(
            uuid,
            'rvcCleanMode',
            { currentMode: reportedCleaningMode },
          );
        }
      }

      const statusSignature = JSON.stringify(liveStatus);

      if (statusSignature !== lastStatusSignature) {
        lastStatusSignature = statusSignature;

        log.info(
          `MOVA-Live-Status: Zustand=${
            liveStatus.state ?? 'unbekannt'
          }, Fehler=${
            liveStatus.errorCode ?? 'unbekannt'
          }, Status=${
            liveStatus.status ?? 'unbekannt'
          }, Aufgabe=${
            liveStatus.taskStatus ?? 'unbekannt'
          }, Laden=${
            liveStatus.chargingStatus ?? 'unbekannt'
          }, Akku=${
            liveStatus.battery ?? 'unbekannt'
          } %, Modus-Rohwert=${
            liveStatus.cleaningModeRaw ?? 'unbekannt'
          }, Raumanpassung=${
            liveStatus.customizedCleaning === 1
              ? 'aktiv'
              : liveStatus.customizedCleaning === 0
                ? 'inaktiv'
                : 'unbekannt'
          }, Modus=${
            getCleaningModeLabel(reportedCleaningMode)
          }.`,
        );
      }

      statusErrorWasLogged = false;
    } catch (error: unknown) {
      if (!statusErrorWasLogged) {
        const message = error instanceof Error
          ? error.message
          : String(error);

        log.warn(
          `MOVA-Live-Status konnte nicht gelesen werden: ${message}`,
        );
        statusErrorWasLogged = true;
      }
    } finally {
      statusUpdateRunning = false;
    }
  };

  const scheduleLiveStatusUpdate = (): void => {
    if (immediateStatusTimer) {
      clearTimeout(immediateStatusTimer);
    }

    immediateStatusTimer = setTimeout(
      () => {
        immediateStatusTimer = undefined;
        void updateLiveStatus();
      },
      COMMAND_STATUS_DELAY_MS,
    );

    immediateStatusTimer.unref();
  };

  const execute = async (
    description: string,
    command: () => Promise<void>,
  ): Promise<void> => {
    try {
      log.info(`Matter-Befehl: ${description} …`);
      await command();
      log.info(`Matter-Befehl erfolgreich: ${description}.`);
      scheduleLiveStatusUpdate();
    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : String(error);

      log.error(`Matter-Befehl fehlgeschlagen: ${message}`);
      throw new matter.status.Failure(message);
    }
  };

  const accessory: MatterAccessory = {
    UUID: uuid,
    displayName,
    deviceType: matter.deviceTypes.RoboticVacuumCleaner,
    serialNumber: device.id ?? String(device.did),
    manufacturer: 'MOVA',
    model: device.model,
    context: {
      did: String(device.did),
    },
    clusters: {
      rvcRunMode: {
        supportedModes: [
          {
            label: 'Leerlauf',
            mode: 0,
            modeTags: [
              { value: 16384 },
            ],
          },
          {
            label: 'Reinigung',
            mode: 1,
            modeTags: [
              { value: 16385 },
            ],
          },
        ],
        currentMode:
          operationalState === 1 || operationalState === 2
            ? 1
            : 0,
      },
      rvcCleanMode: {
        supportedModes: MOVA_CLEANING_MODES,
        currentMode: selectedCleaningMode,
      },
      rvcOperationalState: {
        phaseList: null,
        currentPhase: null,
        countdownTime: null,
        operationalStateList: [
          { operationalStateId: 0 },
          { operationalStateId: 1 },
          { operationalStateId: 2 },
          { operationalStateId: 3 },
          { operationalStateId: 64 },
          { operationalStateId: 65 },
          { operationalStateId: 66 },
          { operationalStateId: 67 },
          { operationalStateId: 68 },
          { operationalStateId: 69 },
        ],
        operationalState,
        operationalError: {
          errorStateId: 0,
        },
      },
      powerSource: {
        status: 0,
        order: 0,
        description: 'Akku',
        batPercentRemaining: battery * 2,
        batChargeLevel:
          battery <= 10
            ? 2
            : battery <= 20
              ? 1
              : 0,
        batPresent: true,
        batQuantity: 1,
        batChargeState:
          operationalState === 65
            ? 1
            : operationalState === 66 && battery >= 100
              ? 2
              : 3,
        batFunctionalWhileCharging: true,
        activeBatFaults: [],
        activeBatChargeFaults: [],
      },
      ...(rooms.length > 0
        ? {
          serviceArea: {
            supportedMaps: [
              {
                mapId: rooms[0]?.mapId ?? 1,
                name: 'Zuhause',
              },
            ],
            supportedAreas: rooms.map(room => ({
              areaId: room.id,
              mapId: room.mapId,
              areaInfo: {
                locationInfo: {
                  locationName: room.name,
                  floorNumber: null,
                  areaType: null,
                },
                landmarkInfo: null,
              },
            })),
            selectedAreas: [],
            currentArea: null,
            // Must be present from the start, or Matter leaves the feature out.
            progress: [],
            estimatedEndTime: null,
          },
        }
        : {}),
    },
    handlers: {
      rvcRunMode: {
        changeToMode: async ({ newMode }) => {
          if (newMode === 1) {
            const selectedRoomNames = selectedRoomIds
              .map(roomId => roomById.get(roomId)?.name)
              .filter((name): name is string => Boolean(name));
            const settingsNote = roomSettings.isActive()
              ? ' (mit Raumeinstellungen)'
              : '';
            const commandDescription = selectedRoomNames.length > 0
              ? `Raumreinigung starten: ${selectedRoomNames.join(', ')}${settingsNote}`
              : `Reinigung starten${settingsNote}`;

            await execute(
              commandDescription,
              () => roomSettings.runInOrder(async () => {
                const useRoomSettings = roomSettings.isActive();

                if (useRoomSettings) {
                  await roomSettings.write(true);
                } else {
                  await configureCleaningMode(selectedCleaningMode);
                }

                await cloud.waitForCustomizedCleaning(
                  device.did,
                  useRoomSettings,
                );

                if (selectedRoomIds.length > 0) {
                  const { suctionLevel, waterVolume } =
                    await cloud.getVacuumStatus(device.did);

                  await cloud.startRoomCleaning(
                    device.did,
                    selectedRoomIds,
                    createStandardRoomCleaningSelections(
                      selectedRoomIds,
                      getMovaMode(selectedCleaningMode)?.suctionLevel
                        ?? suctionLevel
                        ?? 1,
                      waterVolume ?? 2,
                    ),
                  );
                } else {
                  await cloud.startCleaning(device.did);
                }
              }),
            );

            progress.start(
              selectedRoomIds.length > 0
                ? selectedRoomIds
                : rooms.map(room => room.id),
            );
            runStartedHere = true;
            runWasSeen = false;
            runWasCancelled = false;

            await updateMatterState(1, 1);
            await publishProgress();
            return;
          }

          if (newMode === 0) {
            await execute(
              'Zur Station zurückkehren',
              () => cloud.returnToDock(device.did),
            );
            runWasCancelled = true;
            await updateMatterState(0, 64);
            return;
          }

          throw new matter.status.ConstraintError(
            `Nicht unterstützter Laufmodus: ${newMode}`,
          );
        },
      },
      rvcOperationalState: {
        pause: async () => {
          await execute(
            'Reinigung pausieren',
            () => cloud.pauseCleaning(device.did),
          );
          await updateMatterState(1, 2);
        },
        resume: async () => {
          await execute(
            'Reinigung fortsetzen',
            () => cloud.startCleaning(device.did),
          );
          await updateMatterState(1, 1);
        },
        goHome: async () => {
          await execute(
            'Zur Station zurückkehren',
            () => cloud.returnToDock(device.did),
          );
          runWasCancelled = true;
          await updateMatterState(0, 64);
        },
      },
      rvcCleanMode: {
        changeToMode: async ({ newMode }) => {
          if (!getMovaMode(newMode)) {
            throw new matter.status.ConstraintError(
              `Nicht unterstützter Reinigungsmodus: ${newMode}`,
            );
          }

          const modeLabel =
            getCleaningModeLabel(newMode);

          await execute(
            `Reinigungsmodus auf ${modeLabel} setzen`,
            () => roomSettings.runInOrder(async () => {
              await configureCleaningMode(newMode);

              // Must be set before the next command runs: a start that is
              // already waiting would use the previous mode otherwise.
              selectedCleaningMode = newMode;
              modeWriteProtectedUntil =
                Date.now() + MODE_WRITE_PROTECTION_MS;
            }),
          );

          await matter.updateAccessoryState(
            uuid,
            'rvcCleanMode',
            { currentMode: newMode },
          );
        },
      },
      ...(rooms.length > 0
        ? {
          serviceArea: {
            selectAreas: async ({ newAreas }) => {
              const invalidRoomIds = newAreas.filter(
                roomId => !roomById.has(roomId),
              );

              if (invalidRoomIds.length > 0) {
                throw new matter.status.ConstraintError(
                  `Unbekannte MOVA-Raum-ID: ${invalidRoomIds.join(', ')}`,
                );
              }

              selectedRoomIds = [...new Set(newAreas)];

              const selectedNames = selectedRoomIds
                .map(roomId => roomById.get(roomId)?.name)
                .filter((name): name is string => Boolean(name));

              log.info(
                selectedNames.length > 0
                  ? `Raumauswahl übernommen: ${selectedNames.join(', ')}.`
                  : 'Raumauswahl aufgehoben: vollständige Reinigung.',
              );

              setImmediate(() => {
                void matter.updateAccessoryState(
                  uuid,
                  'serviceArea',
                  { selectedAreas: [...selectedRoomIds] },
                ).catch((error: unknown) => {
                  const message = error instanceof Error
                    ? error.message
                    : String(error);

                  log.warn(
                    `Raumauswahl konnte nicht im Matter-Cache gespeichert werden: ${message}`,
                  );
                });
              });
            },
          },
        }
        : {}),
    },
  };

  await matter.registerPlatformAccessories(
    PLUGIN_NAME,
    MATTER_PLATFORM_NAME,
    [accessory],
  );

  log.info(
    `Nativer Matter-Saugroboter veröffentlicht: ${displayName}.`,
  );

  await updateLiveStatus();

  const statusTimer = setInterval(
    () => {
      void updateLiveStatus();
    },
    STATUS_UPDATE_INTERVAL_MS,
  );

  statusTimer.unref();

  api.on(
    'shutdown',
    () => {
      clearInterval(statusTimer);

      if (immediateStatusTimer) {
        clearTimeout(immediateStatusTimer);
      }
    },
  );

  return uuid;
}
