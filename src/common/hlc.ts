import { defaultClockAPI, type ClockAPI } from './interfaces.ts';

export interface HlcTimestamp {
  physical: number;
  counter: number;
  peerId: string;
}

/**
 * Strict total order comparison for Hybrid Logical Clock timestamps.
 * Returns negative if a < b, positive if a > b, or 0 if identical.
 */
export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.physical !== b.physical) {
    return a.physical - b.physical;
  }
  if (a.counter !== b.counter) {
    return a.counter - b.counter;
  }
  if (a.peerId === b.peerId) {
    return 0;
  }
  return a.peerId < b.peerId ? -1 : 1;
}

/**
 * Estimates authoritative server epoch time (ms) from local ClockAPI readings
 * using RTT-compensated ping/pong samples.
 */
export class ServerTimeSync {
  #clock: ClockAPI;
  #offsetMs: number = 0;
  #bestRttMs: number = Number.POSITIVE_INFINITY;
  #lastRttMs: number = Number.POSITIVE_INFINITY;
  #initialized: boolean = false;

  constructor(clock: ClockAPI = defaultClockAPI) {
    this.#clock = clock;
  }

  get offsetMs(): number {
    return this.#offsetMs;
  }

  get bestRttMs(): number {
    return this.#bestRttMs;
  }

  get lastRttMs(): number {
    return this.#lastRttMs;
  }

  get initialized(): boolean {
    return this.#initialized;
  }

  /**
   * Resets calibration state (e.g. after rejoining a room whose active clock may have paused).
   */
  reset(): void {
    this.#initialized = false;
    this.#bestRttMs = Number.POSITIVE_INFINITY;
    this.#lastRttMs = Number.POSITIVE_INFINITY;
    this.#offsetMs = 0;
  }

  /**
   * Seeds initial offset from a one-way server timestamp (e.g. token response or welcome).
   */
  seed(serverTimeMs: number): void {
    if (!this.#initialized) {
      this.#offsetMs = serverTimeMs - this.#clock.performance.now();
      this.#initialized = true;
    }
  }

  /**
   * Applies an RTT-compensated ping/pong sample.
   * Prefers lower-RTT samples (or blends gently when RTT is comparable) to resist jitter.
   */
  applySample(
    clientSendTime: number,
    serverTimeMs: number,
    clientReceiveTime: number = this.#clock.performance.now()
  ): { rttMs: number; offsetMs: number } {
    const rttMs = Math.max(0, Math.round(clientReceiveTime - clientSendTime));
    this.#lastRttMs = rttMs;
    const midpointLocal = clientSendTime + rttMs / 2;
    const sampleOffset = serverTimeMs - midpointLocal;

    if (!this.#initialized || rttMs <= this.#bestRttMs) {
      this.#bestRttMs = rttMs;
      this.#offsetMs = sampleOffset;
      this.#initialized = true;
    } else if (rttMs <= this.#bestRttMs * 1.25) {
      // Smooth minor adjustments without letting high-jitter spikes skew time.
      this.#offsetMs = this.#offsetMs * 0.8 + sampleOffset * 0.2;
    }

    return { rttMs, offsetMs: this.#offsetMs };
  }

  /**
   * Returns current estimated server time in milliseconds.
   */
  now(): number {
    return Math.floor(this.#clock.performance.now() + this.#offsetMs);
  }
}

/**
 * Hybrid Logical Clock anchored to estimated server time.
 * Guarantees monotonic local timestamps and causal ordering across peers
 * even when physical clocks exhibit minor drift or sub-millisecond ties.
 */
export class HybridLogicalClock {
  #peerId: string;
  #timeSync: ServerTimeSync;
  #physical: number = 0;
  #counter: number = 0;

  constructor(peerId: string, timeSync: ServerTimeSync) {
    this.#peerId = peerId;
    this.#timeSync = timeSync;
  }

  get peerId(): string {
    return this.#peerId;
  }

  tick(): HlcTimestamp {
    const pt = this.#timeSync.now();
    if (pt > this.#physical) {
      this.#physical = pt;
      this.#counter = 0;
    } else {
      this.#counter += 1;
    }
    return {
      physical: this.#physical,
      counter: this.#counter,
      peerId: this.#peerId,
    };
  }

  receive(remote: HlcTimestamp): HlcTimestamp {
    const pt = this.#timeSync.now();
    const maxPhysical = Math.max(this.#physical, remote.physical, pt);

    if (maxPhysical === this.#physical && maxPhysical === remote.physical) {
      this.#counter = Math.max(this.#counter, remote.counter) + 1;
    } else if (maxPhysical === this.#physical) {
      this.#counter += 1;
    } else if (maxPhysical === remote.physical) {
      this.#counter = remote.counter + 1;
    } else {
      this.#counter = 0;
    }
    this.#physical = maxPhysical;

    return {
      physical: this.#physical,
      counter: this.#counter,
      peerId: this.#peerId,
    };
  }

  watermark(): HlcTimestamp {
    return {
      physical: this.#physical,
      counter: this.#counter,
      peerId: this.#peerId,
    };
  }

  importWatermark(watermark: HlcTimestamp | null | undefined): void {
    if (!watermark) {
      return;
    }
    if (
      watermark.physical > this.#physical ||
      (watermark.physical === this.#physical &&
        watermark.counter > this.#counter)
    ) {
      this.#physical = watermark.physical;
      this.#counter = watermark.counter;
    }
  }
}
