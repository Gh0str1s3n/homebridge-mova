import type { MovaVacuumStatus } from './mova-cloud.js';

// Error identifiers of the Matter RVC Operational State cluster.
export const MATTER_ERROR = {
  none: 0,
  unableToComplete: 2,
  dockNotFound: 64,
  stuck: 65,
  dustBinMissing: 66,
  dustBinFull: 67,
  waterTankEmpty: 68,
  waterTankMissing: 69,
  mopPadMissing: 71,
  lowBattery: 72,
  dirtyWaterTankFull: 74,
  dirtyWaterTankMissing: 75,
  wheelsJammed: 76,
  brushJammed: 77,
  sensorObscured: 78,
} as const;

interface MovaFault {
  matterError: number;
  label: string;
  // Water only matters while mopping; a vacuum-only run must stay available.
  needsMopping?: boolean;
  // Unlike a physical problem, this may be part of a normal run. It is only
  // shown when the vacuum itself reports that it stopped with an error.
  onlyWhenStopped?: boolean;
}

function faults(
  codes: readonly number[],
  fault: MovaFault,
): [number, MovaFault][] {
  return codes.map(code => [code, fault]);
}

// MOVA uses the same error numbers as its sister brand Dreame. The meaning is
// taken from the MIT-licensed Tasshack/dreame-vacuum integration. Only
// unambiguous numbers are listed.
const FAULTS = new Map<number, MovaFault>([
  ...faults(
    [1, 3, 4, 5, 6, 17, 18, 25, 47, 63, 64, 80, 81, 82, 90, 91, 92, 93, 94,
      95, 96, 97, 98, 99, 200, 226],
    { matterError: MATTER_ERROR.stuck, label: 'Roboter steckt fest' },
  ),
  ...faults(
    [2, 24, 48, 56],
    { matterError: MATTER_ERROR.sensorObscured, label: 'Sensor verdeckt oder gestört' },
  ),
  ...faults(
    [15, 16, 31, 32, 228],
    { matterError: MATTER_ERROR.wheelsJammed, label: 'Rad blockiert' },
  ),
  ...faults(
    [12, 13],
    { matterError: MATTER_ERROR.brushJammed, label: 'Bürste blockiert' },
  ),
  ...faults(
    [8],
    { matterError: MATTER_ERROR.dustBinMissing, label: 'Staubbehälter fehlt' },
  ),
  ...faults(
    [11, 101, 104, 121],
    { matterError: MATTER_ERROR.dustBinFull, label: 'Staubbehälter oder Staubbeutel voll' },
  ),
  ...faults(
    [10, 107, 213],
    {
      matterError: MATTER_ERROR.waterTankEmpty,
      label: 'Frischwassertank leer',
      needsMopping: true,
    },
  ),
  ...faults(
    [9, 105],
    {
      matterError: MATTER_ERROR.waterTankMissing,
      label: 'Frischwassertank fehlt',
      needsMopping: true,
    },
  ),
  ...faults(
    [86, 106, 108, 214],
    {
      matterError: MATTER_ERROR.dirtyWaterTankFull,
      label: 'Schmutzwassertank voll oder nicht eingesetzt',
      needsMopping: true,
    },
  ),
  ...faults(
    [76],
    {
      matterError: MATTER_ERROR.dirtyWaterTankMissing,
      label: 'Schmutzwassertank fehlt',
      needsMopping: true,
    },
  ),
  ...faults(
    [69, 70, 215],
    {
      matterError: MATTER_ERROR.mopPadMissing,
      label: 'Wischmopp fehlt',
      needsMopping: true,
    },
  ),
  ...faults(
    [19, 1000],
    { matterError: MATTER_ERROR.dockNotFound, label: 'Station nicht gefunden' },
  ),
  ...faults(
    [20, 75],
    {
      matterError: MATTER_ERROR.lowBattery,
      label: 'Akku zu schwach',
      onlyWhenStopped: true,
    },
  ),
]);

export interface MovaFaultResult {
  matterError: number;
  label: string;
}

/**
 * Decides whether the vacuum needs attention.
 *
 * `active` is true while it is cleaning, returning or busy at its station. A
 * run that continues is never turned into an error by an accompanying warning.
 */
export function getMovaFault(
  status: MovaVacuumStatus,
  active: boolean,
  mopping: boolean,
): MovaFaultResult | undefined {
  const code = status.errorCode ?? 0;
  const fault = FAULTS.get(code);
  const stoppedWithError = status.state === 4 || status.status === 12;

  if (stoppedWithError) {
    return fault
      ? { matterError: fault.matterError, label: fault.label }
      : {
        matterError: MATTER_ERROR.unableToComplete,
        label: code > 0 ? `MOVA-Fehler ${code}` : 'Reinigung abgebrochen',
      };
  }

  if (
    !fault
    || active
    || fault.onlyWhenStopped
    || (fault.needsMopping && !mopping)
  ) {
    return undefined;
  }

  return { matterError: fault.matterError, label: fault.label };
}
