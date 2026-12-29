import type { MovaVacuumStatus } from './mova-cloud.js';

const TAG_QUIET = 2;
const TAG_MAX = 7;
const TAG_VACUUM = 16385;
const TAG_MOP = 16386;

const SUCTION_QUIET = 0;
const SUCTION_MAX = 3;

interface MovaModeDefinition {
  mode: number;
  label: string;
  // Only for log messages.
  englishLabel: string;
  tags: readonly number[];
  // Cleaning mode of the vacuum: 0 vacuum, 1 mop, 2 both.
  cleaningMode: number;
  suctionLevel?: number;
}

// Apple Home names the entries by their tags, not by their labels. It shows the
// plain modes as "Automatic", so an additional mode with the Auto tag could not
// be told apart from them.
const MODES: readonly MovaModeDefinition[] = [
  { mode: 0, label: 'Saugen', englishLabel: 'Vacuum', tags: [TAG_VACUUM], cleaningMode: 0 },
  { mode: 1, label: 'Wischen', englishLabel: 'Mop', tags: [TAG_MOP], cleaningMode: 1 },
  { mode: 2, label: 'Saugen und Wischen', englishLabel: 'Vacuum and mop', tags: [TAG_VACUUM, TAG_MOP], cleaningMode: 2 },
  {
    mode: 4, label: 'Saugen, leise', englishLabel: 'Vacuum, quiet', tags: [TAG_VACUUM, TAG_QUIET],
    cleaningMode: 0, suctionLevel: SUCTION_QUIET,
  },
  {
    mode: 5, label: 'Saugen, maximal', englishLabel: 'Vacuum, maximum', tags: [TAG_VACUUM, TAG_MAX],
    cleaningMode: 0, suctionLevel: SUCTION_MAX,
  },
  {
    mode: 6, label: 'Saugen und Wischen, leise', englishLabel: 'Vacuum and mop, quiet', tags: [TAG_VACUUM, TAG_MOP, TAG_QUIET],
    cleaningMode: 2, suctionLevel: SUCTION_QUIET,
  },
  {
    mode: 7, label: 'Saugen und Wischen, maximal', englishLabel: 'Vacuum and mop, maximum', tags: [TAG_VACUUM, TAG_MOP, TAG_MAX],
    cleaningMode: 2, suctionLevel: SUCTION_MAX,
  },
];

export const MOVA_CLEANING_MODES = MODES.map(({ mode, label, tags }) => ({
  label,
  mode,
  modeTags: tags.map(value => ({ value })),
}));

export function getMovaMode(
  mode: number | undefined,
): MovaModeDefinition | undefined {
  return MODES.find(entry => entry.mode === mode);
}

export function isRegularSuctionLevel(level: number | undefined): level is number {
  return level === 1 || level === 2;
}

export function modeUsesMop(mode: number): boolean {
  return getMovaMode(mode)?.cleaningMode !== 0;
}

export function decodeMovaCleaningMode(
  rawValue: number | undefined,
): number | undefined {
  if (rawValue === undefined) {
    return undefined;
  }

  const wireMode = rawValue & 3;

  // Wire mode 3 is sequential cleaning, shown as the combined mode.
  return wireMode === 2 ? 0 : wireMode === 1 ? 1 : 2;
}

export function getReportedMode(
  status: MovaVacuumStatus,
): number | undefined {
  const cleaningMode = decodeMovaCleaningMode(status.cleaningModeRaw);

  // With room settings the suction level changes from room to room.
  if (status.customizedCleaning === 1) {
    return cleaningMode;
  }

  const variant = cleaningMode === undefined || status.suctionLevel === undefined
    ? undefined
    : MODES.find(entry =>
      entry.cleaningMode === cleaningMode
      && entry.suctionLevel === status.suctionLevel);

  return variant?.mode ?? cleaningMode;
}
