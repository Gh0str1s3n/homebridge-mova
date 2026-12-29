import { text } from './mova-text.js';

export type MovaRoomCleaningSelection = readonly [
  roomId: number,
  cleaningTimes: number,
  suctionLevel: number,
  waterVolume: number,
  order: number,
];

export function createStandardRoomCleaningSelections(
  roomIds: readonly number[],
  suctionLevel = 0,
  waterVolume = 0,
): MovaRoomCleaningSelection[] {
  const uniqueRoomIds = [...new Set(roomIds)]
    .filter(roomId => Number.isInteger(roomId) && roomId > 0);

  if (uniqueRoomIds.length === 0) {
    throw new Error(
      text(
        'Für die Raumreinigung wurde kein gültiger Raum ausgewählt.',
        'No valid room was selected for the room cleaning.',
      ),
    );
  }

  return uniqueRoomIds.map(
    (roomId, index) => [roomId, 1, suctionLevel, waterVolume, index + 1],
  );
}
