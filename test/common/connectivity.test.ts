import { describe, expect, test } from '@jest/globals';
import {
  evaluateBroadcasterElection,
  rankRelayPeers,
  selectBestRelayPeer,
  type PeerConnectivityGraph,
} from '../../src/common/connectivity.ts';

function makeGraph(
  peerIds: string[],
  rtts: Record<string, number>,
  blockedEdges: Set<string> = new Set()
): PeerConnectivityGraph {
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  return {
    peerIds,
    getPairPing: (a, b) => {
      if (a === b) return 0;
      const val = rtts[edgeKey(a, b)];
      return val === undefined ? null : val;
    },
    hasDirectLink: (a, b) => !blockedEdges.has(edgeKey(a, b)),
  };
}

describe('connectivity scoring (relay selection & broadcaster election)', () => {
  test('selectBestRelayPeer chooses lowest 2-hop RTT mutual direct peer', () => {
    const graph = makeGraph(
      ['a', 'b', 'c', 'd'],
      {
        'a|c': 20,
        'b|c': 25, // total 45ms
        'a|d': 80,
        'b|d': 90, // total 170ms
      },
      new Set(['a|b'])
    );

    expect(selectBestRelayPeer('a', 'b', graph)).toBe('c');
    expect(
      selectBestRelayPeer('a', 'b', graph, { excludeIds: new Set(['c']) })
    ).toBe('d');
  });

  test('selectBestRelayPeer prefers current broadcaster within bonus margin', () => {
    const graph = makeGraph(
      ['a', 'b', 'c', 'd'],
      {
        'a|c': 20,
        'b|c': 20, // total 40ms
        'a|d': 30,
        'b|d': 30, // total 60ms (within 25ms bonus)
      },
      new Set(['a|b'])
    );

    expect(
      selectBestRelayPeer('a', 'b', graph, { broadcasterClientId: 'd' })
    ).toBe('d');

    // Outside bonus margin (60ms vs 40ms with 10ms bonus -> c wins).
    expect(
      selectBestRelayPeer('a', 'b', graph, {
        broadcasterClientId: 'd',
        broadcasterBonusMs: 10,
      })
    ).toBe('c');
  });

  test('rankRelayPeers excludes peers without direct links to both endpoints', () => {
    const graph = makeGraph(
      ['a', 'b', 'c', 'd'],
      {
        'a|c': 10,
        'b|c': 10,
        'a|d': 40,
        'b|d': 40,
      },
      new Set(['a|b', 'b|c'])
    );

    const ranked = rankRelayPeers('a', 'b', graph);
    expect(ranked.map((r) => r.clientId)).toEqual(['d']);
  });

  test('evaluateBroadcasterElection recommends peer with better direct reachability', () => {
    // Broadcaster 'a' cannot reach 'b' directly, while 'c' reaches both 'a' and 'b'.
    const graph = makeGraph(
      ['a', 'b', 'c'],
      {
        'a|c': 20,
        'b|c': 25,
      },
      new Set(['a|b'])
    );

    const result = evaluateBroadcasterElection(graph, 'a');
    expect(result.bestCandidateId).toBe('c');
    expect(result.recommendedBroadcasterId).toBe('c');
    expect(result.reason).toBe('better-reachability');
  });

  test('evaluateBroadcasterElection applies hysteresis to ignore small RTT gains', () => {
    // 'c' has slightly lower avg RTT (40ms vs 50ms -> 20% and 10ms better): below 30% / 30ms bar.
    const graph = makeGraph(['a', 'b', 'c'], {
      'a|b': 60,
      'a|c': 40, // a avg = 50
      'b|c': 40, // c avg = 40
    });

    const result = evaluateBroadcasterElection(graph, 'a');
    expect(result.bestCandidateId).toBe('c');
    expect(result.recommendedBroadcasterId).toBeNull();
  });

  test('evaluateBroadcasterElection recommends peer with substantially lower avg RTT', () => {
    // 'a' is far away (avg 200ms), while 'c' is central (avg 40ms -> 80% / 160ms better).
    const graph = makeGraph(['a', 'b', 'c', 'd'], {
      'a|b': 220,
      'a|c': 180,
      'a|d': 200, // a avg = 200ms
      'b|c': 20,
      'c|d': 20, // c avg = (180+20+20)/3 = 73.3ms (63% and 126ms better)
      'b|d': 30,
    });

    const result = evaluateBroadcasterElection(graph, 'a');
    expect(result.bestCandidateId).toBe('c');
    expect(result.recommendedBroadcasterId).toBe('c');
    expect(result.reason).toBe('better-rtt');
  });

  test('evaluateBroadcasterElection never flaps in a symmetric 2-peer room', () => {
    const graph = makeGraph(['a', 'b'], {
      'a|b': 150,
    });

    const result = evaluateBroadcasterElection(graph, 'a');
    expect(result.recommendedBroadcasterId).toBeNull();
  });

  test('evaluateBroadcasterElection penalizes hidden peers without ruling them out', () => {
    // Comparable connectivity: foreground 'b' (40ms) beats hidden 'a' (20ms + 150ms penalty = 170ms).
    const baseGraph = makeGraph(['a', 'b', 'c'], {
      'a|b': 20,
      'a|c': 20,
      'b|c': 60,
    });
    const preferFg = evaluateBroadcasterElection(
      { ...baseGraph, isHidden: (id) => id === 'a' },
      'a'
    );
    expect(preferFg.bestCandidateId).toBe('b');
    expect(preferFg.recommendedBroadcasterId).toBe('b');

    // Dramatically better background desktop peer ('c' at avg 20ms + 150ms penalty = 170ms)
    // STILL beats high-latency foreground peers ('a', 'b', 'd' at avg 273ms)!
    const highLatencyFg = makeGraph(['a', 'b', 'c', 'd'], {
      'a|b': 400,
      'a|d': 400,
      'b|d': 400,
      'a|c': 20,
      'b|c': 20,
      'c|d': 20,
    });
    const bgStillWinsRtt = evaluateBroadcasterElection(
      { ...highLatencyFg, isHidden: (id) => id === 'c' },
      'a'
    );
    expect(bgStillWinsRtt.bestCandidateId).toBe('c');
    expect(bgStillWinsRtt.recommendedBroadcasterId).toBe('c');

    // Background peer with full direct reachability STILL beats a foreground peer
    // with missing direct links!
    const betterReachBg = makeGraph(
      ['a', 'b', 'c'],
      { 'a|c': 20, 'b|c': 25 },
      new Set(['a|b'])
    );
    const bgStillWinsReach = evaluateBroadcasterElection(
      { ...betterReachBg, isHidden: (id) => id === 'c' },
      'a'
    );
    expect(bgStillWinsReach.bestCandidateId).toBe('c');
    expect(bgStillWinsReach.recommendedBroadcasterId).toBe('c');
    expect(bgStillWinsReach.reason).toBe('better-reachability');
  });
});
