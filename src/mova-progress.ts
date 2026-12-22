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

// The position is read every ten seconds. Crossing a room, or leaving the
// station in it, took up to 30 seconds in a real run; cleaning takes longer.
const MIN_SIGHTINGS_IN_A_ROW = 6;

// Follows which rooms of a run are waiting, being cleaned or done.
export class MovaRunProgress {
  private readonly entries = new Map<number, number>();
  private activeRoomId: number | null = null;
  private sightingsInARow = 0;
  private statusBeforeVisit: number = AREA_STATUS.pending;

  start(roomIds: readonly number[]): void {
    this.entries.clear();
    this.activeRoomId = null;

    for (const roomId of roomIds) {
      this.entries.set(roomId, AREA_STATUS.pending);
    }
  }

  visit(roomId: number): void {
    if (this.activeRoomId === roomId) {
      this.sightingsInARow += 1;
    } else {
      this.leaveActiveRoom();
      this.activeRoomId = roomId;
      this.sightingsInARow = 1;
      this.statusBeforeVisit = this.entries.get(roomId) ?? AREA_STATUS.pending;
    }

    // A finished room stays finished while it is only crossed.
    this.entries.set(
      roomId,
      this.statusBeforeVisit === AREA_STATUS.completed && !this.isBeingCleaned()
        ? AREA_STATUS.completed
        : AREA_STATUS.operating,
    );
  }

  finish(cancelled: boolean): void {
    // Without any known position nothing can be said about the rooms.
    if (this.activeRoomId === null) {
      this.start([]);
      return;
    }

    const lastRoomId = this.activeRoomId;

    this.leaveActiveRoom();

    if (cancelled && this.statusBeforeVisit !== AREA_STATUS.completed) {
      this.entries.set(lastRoomId, AREA_STATUS.skipped);
    }

    for (const [roomId, status] of this.entries) {
      if (status !== AREA_STATUS.completed) {
        this.entries.set(roomId, AREA_STATUS.skipped);
      }
    }

    this.activeRoomId = null;
  }

  list(): MovaAreaProgress[] {
    return [...this.entries].map(([areaId, status]) => ({ areaId, status }));
  }

  private isBeingCleaned(): boolean {
    return this.sightingsInARow >= MIN_SIGHTINGS_IN_A_ROW;
  }

  private leaveActiveRoom(): void {
    if (this.activeRoomId !== null) {
      this.entries.set(
        this.activeRoomId,
        this.isBeingCleaned() ? AREA_STATUS.completed : this.statusBeforeVisit,
      );
    }
  }
}
