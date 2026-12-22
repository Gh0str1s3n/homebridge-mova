import type { Logging } from 'homebridge';

import type { MovaDevice } from './mova-cloud.js';
import {
  getKnownUntestedMovaModel,
  isMovaVacuumModel,
  isTestedMovaModel,
  type ExperimentalModelMode,
} from './mova-devices.js';

// The first vacuum of this list is the one earlier versions published. Presets
// without a vacuum belong to it, so the order must stay the same.
export function sortMovaVacuums(devices: readonly MovaDevice[]): MovaDevice[] {
  const rank = (device: MovaDevice): number => {
    if (isTestedMovaModel(device.model)) {
      return 0;
    }

    return getKnownUntestedMovaModel(device.model) ? 1 : 2;
  };

  return devices
    .filter(device => isMovaVacuumModel(device.model))
    .sort((first, second) => rank(first) - rank(second));
}

export function selectMovaVacuums(
  devices: readonly MovaDevice[],
  mode: ExperimentalModelMode,
): MovaDevice[] {
  return sortMovaVacuums(devices).filter(
    device => mode !== 'off' || isTestedMovaModel(device.model),
  );
}

export function getMovaVacuumName(
  device: MovaDevice,
  fallback = 'MOVA Saugroboter',
): string {
  return device.customName?.trim()
    || device.deviceInfo?.displayName?.trim()
    || fallback;
}

// Tells apart which vacuum a log message belongs to.
export function createVacuumLog(log: Logging, name: string): Logging {
  const prefix = `[${name}] `;

  return new Proxy(log, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);

      if (
        typeof value !== 'function'
        || !['info', 'success', 'warn', 'error', 'debug'].includes(String(property))
      ) {
        return value;
      }

      return (message: string, ...parameters: unknown[]) => {
        value.call(target, `${prefix}${message}`, ...parameters);
      };
    },
  });
}
