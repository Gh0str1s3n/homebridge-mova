import type { MovaCloud } from './mova-cloud.js';

// The cloud needs a moment until it reports a changed value.
const REPORT_PROTECTION_MS = 20_000;
// A scene can set the switch and the cleaning mode at the same time. The
// switch wins then, no matter which of the two arrives first.
const SCENE_WINDOW_MS = 5_000;

// Knows whether every room is cleaned the way it is configured in the MOVA
// app. Shared by the switch and the vacuum in Apple Home.
export class MovaRoomSettings {
  private active = false;
  private changedAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private listener?: (active: boolean) => void;

  constructor(
    private readonly cloud: Pick<MovaCloud, 'setCustomizedCleaning'>,
    private readonly did: string | number,
  ) {}

  isActive(): boolean {
    return this.active;
  }

  onChange(listener: (active: boolean) => void): void {
    this.listener = listener;
  }

  // Commands that change the settings run one after the other.
  runInOrder<T>(command: () => Promise<T>): Promise<T> {
    const result = this.queue.then(command);

    this.queue = result.catch(() => undefined);
    return result;
  }

  wasJustEnabled(): boolean {
    return this.active && Date.now() - this.changedAt < SCENE_WINDOW_MS;
  }

  // Must be called through runInOrder.
  async write(active: boolean): Promise<void> {
    await this.cloud.setCustomizedCleaning(this.did, active);
    this.changedAt = Date.now();
    this.publish(active);
  }

  report(customizedCleaning: number | undefined): void {
    if (customizedCleaning === undefined) {
      return;
    }

    const reported = customizedCleaning === 1;

    if (
      reported !== this.active
      && Date.now() - this.changedAt >= REPORT_PROTECTION_MS
    ) {
      this.publish(reported);
    }
  }

  private publish(active: boolean): void {
    if (active !== this.active) {
      this.active = active;
      this.listener?.(active);
    }
  }
}
