export const AREA_STATUS = {
  pending: 0,
  operating: 1,
  skipped: 2,
  completed: 3,
} as const;

export interface MovaAreaProgress {
  areaId: number;
  status: number;
}

// One sighting can be the way through a room that is cleaned later.
const MIN_SIGHTINGS = 2;

// Follows which rooms of a run are waiting, being cleaned or done.
export class MovaRunProgress {
  private readonly entries = new Map<number, number>();
  private readonly sightings = new Map<number, number>();
  private activeRoomId: number | null = null;

  start(roomIds: readonly number[]): void {
    this.entries.clear();
    this.sightings.clear();
    this.activeRoomId = null;

    for (const roomId of roomIds) {
      this.entries.set(roomId, AREA_STATUS.pending);
    }
  }

  visit(roomId: number): void {
    if (this.activeRoomId !== null && this.activeRoomId !== roomId) {
      this.entries.set(
        this.activeRoomId,
        (this.sightings.get(this.activeRoomId) ?? 0) >= MIN_SIGHTINGS
          ? AREA_STATUS.completed
          : AREA_STATUS.pending,
      );
    }

    this.activeRoomId = roomId;
    this.sightings.set(roomId, (this.sightings.get(roomId) ?? 0) + 1);
    this.entries.set(roomId, AREA_STATUS.operating);
  }

  finish(cancelled: boolean): void {
    // Without any known position nothing can be said about the rooms.
    if (this.sightings.size === 0) {
      this.start([]);
      return;
    }

    for (const [roomId, status] of this.entries) {
      if (status === AREA_STATUS.completed) {
        continue;
      }

      this.entries.set(
        roomId,
        !cancelled && this.sightings.has(roomId)
          ? AREA_STATUS.completed
          : AREA_STATUS.skipped,
      );
    }

    this.activeRoomId = null;
  }

  list(): MovaAreaProgress[] {
    return [...this.entries].map(([areaId, status]) => ({ areaId, status }));
  }
}
