import PriorityQueue from '../../src/common/priority_queue.ts';

export type TimerCallback = (...args: unknown[]) => unknown;

export class TimedCallback {
  #when: number;
  #callback: TimerCallback | null;

  constructor(when: number, cb: TimerCallback) {
    this.#when = when;
    this.#callback = cb;
  }

  get when(): number {
    return this.#when;
  }
  get canceled(): boolean {
    return !this.#callback;
  }
  get callback(): TimerCallback | null {
    return this.#callback;
  }

  static lessThan(a: TimedCallback, b: TimedCallback) {
    return a.when < b.when;
  }

  cancel() {
    // It's difficult to remove the event from the queue, so canceling
    // only nullifies the effect.
    this.#callback = null;
  }

  // Dispatches the callback. Returns whether the callback was canceled.
  dispatch(): unknown {
    if (!this.#callback) return undefined;
    return this.#callback();
  }
}

type TimeoutMap = Map<number, TimeoutCallback>;

class TimeoutCallback extends TimedCallback {
  #map: TimeoutMap;
  #id: number;

  constructor(when: number, cb: TimerCallback, map: TimeoutMap, id: number) {
    super(when, cb);
    this.#map = map;
    this.#id = id;
    this.#map.set(this.#id, this);
  }

  get id() {
    return this.#id;
  }
  get map(): TimeoutMap {
    return this.#map;
  }

  cancel() {
    this.#map.delete(this.#id);
    super.cancel();
  }

  dispatch(): unknown {
    const ret = super.dispatch();
    this.#map.delete(this.#id);
    return ret;
  }
}

class IntervalCallback extends TimeoutCallback {
  #clock: MockClock;
  #interval: number;

  constructor(
    when: number,
    interval: number,
    cb: TimerCallback,
    map: TimeoutMap,
    id: number,
    clock: MockClock
  ) {
    super(when, cb, map, id);
    this.#clock = clock;
    this.#interval = interval;
  }

  dispatch(): unknown {
    const ret = super.dispatch();
    const callback = this.callback;
    if (callback) {
      const next = this.when + this.#interval;
      this.#clock.schedule(
        new IntervalCallback(
          next,
          this.#interval,
          callback,
          this.map,
          this.id,
          this.#clock
        )
      );
    }
    return ret;
  }
}

type ClockSettings = {
  frameInterval: number;
  autoAdvance: boolean;
};

export class MockClock {
  #settings: ClockSettings = {
    frameInterval: 1000.0 / 60,
    autoAdvance: false,
  };
  #isInAutoAdvanceLoop = false;
  #now = 0;
  #lastTimerId = 0;
  #events = new PriorityQueue<TimedCallback>(TimedCallback.lessThan);
  #timeoutMap: TimeoutMap = new Map<number, TimeoutCallback>();
  #intervalMap: TimeoutMap = new Map<number, TimeoutCallback>();
  #rafMap: TimeoutMap = new Map<number, TimeoutCallback>();

  constructor(settings: Partial<ClockSettings> = {}) {
    this.#settings = { ...this.#settings, ...settings };
  }

  // Public API
  api() {
    return {
      performance: {
        now: () => {
          return this.now();
        },
      },

      setTimeout: (cb: TimerCallback, delay: number): number => {
        const id = ++this.#lastTimerId;
        this.schedule(
          new TimeoutCallback(this.now() + delay, cb, this.#timeoutMap, id)
        );
        this.maybeAutoAdvance();
        return id;
      },

      clearTimeout: (id: number) => {
        this.#timeoutMap.get(id)?.cancel();
      },

      setInterval: (cb: TimerCallback, interval: number): number => {
        const id = ++this.#lastTimerId;
        this.schedule(
          new IntervalCallback(
            this.now() + interval,
            interval,
            cb,
            this.#intervalMap,
            id,
            this
          )
        );
        this.maybeAutoAdvance();
        return id;
      },

      clearInterval: (id: number) => {
        this.#intervalMap.get(id)?.cancel();
      },

      requestAnimationFrame: (cb: TimerCallback): number => {
        const id = ++this.#lastTimerId;
        const offset = this.now() % this.#settings.frameInterval;
        this.schedule(
          new TimeoutCallback(
            this.now() + this.#settings.frameInterval - offset,
            cb,
            this.#rafMap,
            id
          )
        );
        this.maybeAutoAdvance();
        return id;
      },

      cancelAnimationFrame: (id: number) => {
        this.#rafMap.get(id)?.cancel();
      },
    };
  }

  maybeAutoAdvance() {
    if (!this.#settings.autoAdvance || this.#isInAutoAdvanceLoop) return;
    this.#isInAutoAdvanceLoop = true;
    Promise.resolve().then(async () => {
      try {
        while (
          this.#settings.autoAdvance &&
          this.#events.peek() !== undefined
        ) {
          await this.advanceUntil(() => !this.#settings.autoAdvance);
        }
      } finally {
        this.#isInAutoAdvanceLoop = false;
      }
      if (this.#settings.autoAdvance && this.#events.peek() !== undefined) {
        this.maybeAutoAdvance();
      }
    });
  }

  advanceBy(ms: number): Promise<void> {
    return this.advanceTo(this.#now + ms);
  }

  async advanceUntil(predicate: (nextTask: TimedCallback) => boolean) {
    const promises: Set<Promise<unknown>> = new Set();
    let next: TimedCallback | undefined;
    while (true) {
      while ((next = this.#events.peek()) !== undefined && !predicate(next)) {
        this.#events.pop();
        this.#now = next.when;
        const promise = Promise.resolve(next.dispatch()).finally(() => {
          promises.delete(promise);
        });
        promises.add(promise);
      }
      if (promises.size == 0) break;
      // Wait until any promise resolves, and then check if we have
      // more events to process.
      await Promise.race(promises);
    }
  }

  async advanceTo(ms: number) {
    await this.advanceUntil(next => next.when > ms);
    // Once there are no more events or the next event exceeds the
    // requested time, we just set the clock to this time.
    this.#now = ms;
  }

  async advanceUntilIdle() {
    await this.advanceUntil((next) => !next);
  }

  now() {
    return this.#now;
  }

  schedule(cb: TimedCallback) {
    this.#events.push(cb);
  }
}
