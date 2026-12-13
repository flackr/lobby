import { describe, expect, test } from '@jest/globals';

import {
  compareHlc,
  HybridLogicalClock,
  ServerTimeSync,
} from '../../src/common/hlc.ts';
import type { ClockAPI } from '../../src/common/interfaces.ts';
import { MockClock } from '../mock/clock.ts';

function skewedClockApi(clock: MockClock, skewMs: number): ClockAPI {
  const api = clock.api();
  return {
    ...api,
    performance: {
      now: () => api.performance.now() + skewMs,
    },
  };
}

describe('ServerTimeSync and HybridLogicalClock', () => {
  test('Corrects skewed local clocks using RTT-compensated server ping/pong samples', async () => {
    const masterClock = new MockClock();
    const serverBaseEpoch = 1_700_000_000_000;

    // Peer A's local clock is 10s ahead; Peer B's local clock is 7.5s behind.
    const syncA = new ServerTimeSync(skewedClockApi(masterClock, 10_000));
    const syncB = new ServerTimeSync(skewedClockApi(masterClock, -7_500));

    // Simulate Peer A ping (RTT = 40ms: send at t=0, server receives at t=20, receive at t=40).
    const sendA = 0 + 10_000;
    await masterClock.advanceBy(20);
    const serverTimeA = serverBaseEpoch + masterClock.now();
    await masterClock.advanceBy(20);
    const recvA = masterClock.now() + 10_000;
    syncA.applySample(sendA, serverTimeA, recvA);

    // Simulate Peer B ping (RTT = 100ms: send at t=40, server receives at t=90, receive at t=140).
    const sendB = masterClock.now() - 7_500;
    await masterClock.advanceBy(50);
    const serverTimeB = serverBaseEpoch + masterClock.now();
    await masterClock.advanceBy(50);
    const recvB = masterClock.now() - 7_500;
    syncB.applySample(sendB, serverTimeB, recvB);

    // Both peers agree on exact server epoch time!
    const expectedServerNow = serverBaseEpoch + masterClock.now();
    expect(syncA.now()).toBe(expectedServerNow);
    expect(syncB.now()).toBe(expectedServerNow);

    // Advance virtual clock by 5 seconds -> both stay synchronized.
    await masterClock.advanceBy(5_000);
    expect(syncA.now()).toBe(expectedServerNow + 5_000);
    expect(syncB.now()).toBe(expectedServerNow + 5_000);
  });

  test('Maintains monotonic HLC ordering and deterministic tie-breaking', async () => {
    const clock = new MockClock();
    const syncA = new ServerTimeSync(clock.api());
    const syncB = new ServerTimeSync(clock.api());
    syncA.seed(1_700_000_000_000);
    syncB.seed(1_700_000_000_000);

    const hlcA = new HybridLogicalClock('peer-a', syncA);
    const hlcB = new HybridLogicalClock('peer-b', syncB);

    const t1 = hlcA.tick();
    const t2 = hlcA.tick();
    expect(compareHlc(t1, t2)).toBeLessThan(0);
    expect(t2.counter).toBe(t1.counter + 1);

    // Simultaneous physical+counter tie breaks deterministically by peerId.
    const sameA = { physical: 1000, counter: 0, peerId: 'peer-a' };
    const sameB = { physical: 1000, counter: 0, peerId: 'peer-b' };
    expect(compareHlc(sameA, sameB)).toBeLessThan(0);
    expect(compareHlc(sameB, sameA)).toBeGreaterThan(0);

    // Receiving a future remote timestamp advances local HLC causally beyond it.
    const futureRemote = {
      physical: 1_700_000_005_000,
      counter: 3,
      peerId: 'peer-c',
    };
    const merged = hlcB.receive(futureRemote);
    expect(compareHlc(merged, futureRemote)).toBeGreaterThan(0);
    expect(merged.physical).toBe(1_700_000_005_000);
    expect(merged.counter).toBe(4);
  });
});
