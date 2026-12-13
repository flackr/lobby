import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type { ClockAPI } from '../../src/common/interfaces.ts';
import {
  LobbyClient,
  State,
  type StateSchema,
} from '../../src/library/index.ts';

function skewedClockApi(skewMs: number): ClockAPI {
  const api = clock.api();
  return {
    ...api,
    performance: {
      now: () => api.performance.now() + skewMs,
    },
  };
}

const gameSchema = {
  phase: State.ordered<'lobby' | 'playing' | 'overtime'>('lobby'),
  board: State.ordered<string[]>([]),
  motd: State.lww<string>('welcome'),
  votes: State.counterMap(),
  cursors: State.transient<{ x: number; y: number }>(),
} satisfies StateSchema;

async function createAuthenticatedSdkPlayer(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    latency?: number;
    clockSkewMs?: number;
    snapshotIntervalMs?: number;
    snapshotEventThreshold?: number;
  } = {}
) {
  const uiClient = world.createClient();
  const netClient = world.createClient({ latency: options.latency ?? 0 });

  const keys = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  formData.set('algorithm', keys.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(regResp.status).toBe(200);

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: netClient.WebSocket,
    RTCPeerConnection: netClient.RTCPeerConnection,
    clock: options.clockSkewMs
      ? skewedClockApi(options.clockSkewMs)
      : world.clock.api(),
    snapshotIntervalMs: options.snapshotIntervalMs ?? 30_000,
    snapshotEventThreshold: options.snapshotEventThreshold ?? 25,
  });

  const redirectUri = `${baseUrl}/callback`;
  const { url, codeVerifier } = await sdk.buildAuthorizeUrl({
    redirectUri,
    baseUrl,
    scopes: ['profile', 'rooms'],
  });
  const parsedAuthUrl = new URL(url.replace('/#authorize?', '/authorize?'));

  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: parsedAuthUrl.searchParams.get('redirect_uri'),
      base_url: parsedAuthUrl.searchParams.get('base_url'),
      scope: parsedAuthUrl.searchParams.get('scope'),
      state: parsedAuthUrl.searchParams.get('state'),
      code_challenge: parsedAuthUrl.searchParams.get('code_challenge'),
      code_challenge_method: parsedAuthUrl.searchParams.get(
        'code_challenge_method'
      ),
    }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };

  await sdk.exchangeAuthCode({ code, redirectUri, codeVerifier });

  return { uiClient, netClient, sdk };
}

describe('Lobby Client SDK — Peer Mesh, Consistency Engine & Shared State', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('Persisted room: synchronizes ordered, LWW, counterMap, transient events, snapshots, late join, and async resume', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://sdk-persisted.example';

    // 3 players with asymmetric latencies and artificially skewed local clocks.
    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-alice',
      'Alice',
      { latency: 20, clockSkewMs: 10_000, snapshotEventThreshold: 100 }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-bob',
      'Bob',
      { latency: 50, clockSkewMs: -7_500 }
    );
    const cathy = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-cathy',
      'Cathy',
      { latency: 80 }
    );

    const createdRoom = await alice.sdk.createRoom({
      name: 'SDK Persisted Game',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: createdRoom.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: createdRoom.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: createdRoom.id });

    const aliceState = aliceRoom.defineState(gameSchema);
    const bobState = bobRoom.defineState(gameSchema);
    const cathyState = cathyRoom.defineState(gameSchema);
    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);

    const allClientIds = [
      aliceRoom.clientId,
      bobRoom.clientId,
      cathyRoom.clientId,
    ];
    await Promise.all([
      aliceRoom.waitForMesh(allClientIds),
      bobRoom.waitForMesh(allClientIds),
      cathyRoom.waitForMesh(allClientIds),
    ]);

    // ServerTimeSync corrected Alice (+10s skew) and Bob (-7.5s skew) to agree with Cathy.
    expect(
      Math.abs(aliceRoom.timeSync.now() - bobRoom.timeSync.now())
    ).toBeLessThanOrEqual(5);
    expect(
      Math.abs(aliceRoom.timeSync.now() - cathyRoom.timeSync.now())
    ).toBeLessThanOrEqual(5);

    // 1. Ordered mutations with reactive notifications & confirmation Promises.
    const aliceBoardHistory: string[][] = [];
    const bobBoardHistory: string[][] = [];
    const cathyBoardHistory: string[][] = [];
    aliceState.on('change:board', (v) => aliceBoardHistory.push(v));
    bobState.on('change:board', (v) => bobBoardHistory.push(v));
    cathyState.on('change:board', (v) => cathyBoardHistory.push(v));

    await aliceState.set('phase', 'playing');
    await Promise.all([
      aliceState.set('board', ['A1']),
      bobState.set('board', ['B2']),
      cathyState.set('board', ['C3']),
    ]);
    // Drain remaining P2P deliveries and async signature verifications.
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    expect(aliceState.get('phase')).toBe('playing');
    expect(bobState.get('phase')).toBe('playing');
    expect(cathyState.get('phase')).toBe('playing');
    // All 3 clients saw the exact same sequence of ordered board states!
    expect(aliceBoardHistory.length).toBe(3);
    expect(bobBoardHistory).toEqual(aliceBoardHistory);
    expect(cathyBoardHistory).toEqual(aliceBoardHistory);

    // 2. Eventually consistent LWW assignment (Bob's raw clock was -7.5s behind,
    //    but after ServerTimeSync his later write still cleanly wins!).
    await aliceState.set('motd', 'first message');
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);
    await clock.advanceBy(100);
    await bobState.set('motd', 'second message wins');
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    expect(aliceState.get('motd')).toBe('second message wins');
    expect(bobState.get('motd')).toBe('second message wins');
    expect(cathyState.get('motd')).toBe('second message wins');

    // 3. Eventually consistent additive counterMap (votes) converge across all peers.
    await Promise.all([
      aliceState.add('votes', 'forest', 1),
      bobState.add('votes', 'forest', 1),
      cathyState.add('votes', 'desert', 1),
      bobState.add('votes', 'desert', 2),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    const expectedVotes = { forest: 2, desert: 3 };
    expect(aliceState.get('votes')).toEqual(expectedVotes);
    expect(bobState.get('votes')).toEqual(expectedVotes);
    expect(cathyState.get('votes')).toEqual(expectedVotes);

    // 4. Transient cursor updates arrive over unreliable channel with simulated latency
    //    and write ZERO transient rows to room_events.
    const beforeCursorTime = world.clock.now();
    const bobCursorReceived = new Promise<number>((resolve) => {
      bobState.on('change:cursors', (cursors) => {
        if (cursors[aliceRoom.clientId]?.x === 42) {
          resolve(world.clock.now());
        }
      });
    });
    aliceState.sendTransient('cursors', { x: 42, y: 99 });
    const cursorArrivalTime = await bobCursorReceived;
    // Average latency between Alice (20) and Bob (50) is 35ms.
    expect(cursorArrivalTime - beforeCursorTime).toBe(35);

    const dbEventsBeforeSnap = await lobbyDb.query<{ event_type: string }>(
      `SELECT event_type FROM room_events WHERE room_id = $1;`,
      [createdRoom.id]
    );
    // Only the 4 ordered mutations were persisted; zero transient events!
    expect(dbEventsBeforeSnap.rows.length).toBe(4);

    // 5. Broadcaster commits a snapshot after advancing past snapshotIntervalMs,
    //    then commits one post-snapshot ordered delta event.
    await clock.advanceBy(31_000);
    await aliceState.set('board', ['FINAL_AFTER_SNAP']);
    await clock.advanceUntilIdle();

    // Verify a snapshot row exists in PostgreSQL.
    const snapRows = await lobbyDb.query<{ id: number }>(
      `SELECT id FROM room_events WHERE room_id = $1 AND event_type = 'snapshot';`,
      [createdRoom.id]
    );
    expect(snapRows.rows.length).toBeGreaterThanOrEqual(1);

    // 6. Late joiner Donald joins -> hydrates snapshot + delta events + CRDT state cleanly.
    const donald = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-donald',
      'Donald',
      { latency: 30 }
    );
    const donaldRoom = await donald.sdk.joinRoom({ roomId: createdRoom.id });
    const donaldState = donaldRoom.defineState(gameSchema);
    await donaldState.ready;
    await donaldRoom.waitForMesh([...allClientIds, donaldRoom.clientId]);
    await clock.advanceUntilIdle();

    expect(donaldState.get('phase')).toBe('playing');
    expect(donaldState.get('board')).toEqual(['FINAL_AFTER_SNAP']);
    expect(donaldState.get('motd')).toBe('second message wins');
    expect(donaldState.get('votes')).toEqual(expectedVotes);

    // 7. Async resume: all 4 peers leave, then Alice rejoins alone and restores full state from DB.
    await Promise.all([
      aliceRoom.leave(),
      bobRoom.leave(),
      cathyRoom.leave(),
      donaldRoom.leave(),
    ]);
    await clock.advanceUntilIdle();

    const aliceResumedRoom = await alice.sdk.joinRoom({
      roomId: createdRoom.id,
    });
    const aliceResumedState = aliceResumedRoom.defineState(gameSchema);
    await aliceResumedState.ready;

    expect(aliceResumedState.get('phase')).toBe('playing');
    expect(aliceResumedState.get('board')).toEqual(['FINAL_AFTER_SNAP']);
    expect(aliceResumedState.get('motd')).toBe('second message wins');
    expect(aliceResumedState.get('votes')).toEqual(expectedVotes);

    await aliceResumedRoom.leave();
    await server.close();
  });

  test('p2p_only room: stores zero server events, hydrates late joiners over WebRTC, and resets when empty', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://sdk-p2ponly.example';

    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'p2p-sdk-alice',
      'Alice',
      { latency: 20 }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'p2p-sdk-bob',
      'Bob',
      { latency: 40 }
    );
    const cathy = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'p2p-sdk-cathy',
      'Cathy',
      { latency: 60 }
    );

    const room = await alice.sdk.createRoom({
      name: 'Ephemeral P2P Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: room.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: room.id });
    const aliceState = aliceRoom.defineState(gameSchema);
    const bobState = bobRoom.defineState(gameSchema);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    await aliceState.set('phase', 'playing');
    await bobState.set('board', ['P2P_MOVE_1']);
    await aliceState.set('motd', 'ephemeral chat');
    await bobState.add('votes', 'map_a', 2);
    await clock.advanceUntilIdle();

    expect(aliceState.get('board')).toEqual(['P2P_MOVE_1']);
    expect(bobState.get('phase')).toBe('playing');

    // Late joiner Cathy hydrates directly from broadcaster Alice over WebRTC.
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: room.id });
    const cathyState = cathyRoom.defineState(gameSchema);
    await cathyState.ready;
    await cathyRoom.waitForMesh([
      aliceRoom.clientId,
      bobRoom.clientId,
      cathyRoom.clientId,
    ]);

    expect(cathyState.get('phase')).toBe('playing');
    expect(cathyState.get('board')).toEqual(['P2P_MOVE_1']);
    expect(cathyState.get('motd')).toBe('ephemeral chat');
    expect(cathyState.get('votes')).toEqual({ map_a: 2 });

    // Subsequent live mutation reaches all 3 peers.
    await cathyState.set('board', ['P2P_MOVE_2']);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);
    expect(aliceState.get('board')).toEqual(['P2P_MOVE_2']);
    expect(bobState.get('board')).toEqual(['P2P_MOVE_2']);

    // Assert ZERO rows were written to room_events!
    const dbEvents = await lobbyDb.query(
      `SELECT id FROM room_events WHERE room_id = $1;`,
      [room.id]
    );
    expect(dbEvents.rows.length).toBe(0);

    // All peers disconnect -> rejoining starts fresh with initial state.
    await Promise.all([aliceRoom.leave(), bobRoom.leave(), cathyRoom.leave()]);
    await clock.advanceUntilIdle();

    const freshAliceRoom = await alice.sdk.joinRoom({ roomId: room.id });
    const freshAliceState = freshAliceRoom.defineState(gameSchema);
    await freshAliceState.ready;
    expect(freshAliceState.get('phase')).toBe('lobby');
    expect(freshAliceState.get('board')).toEqual([]);
    expect(freshAliceState.get('votes')).toEqual({});

    await freshAliceRoom.leave();
    await server.close();
  });

  test('Handles mid-game broadcaster failover transparently in LobbyRoom SDK', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://sdk-failover.example';

    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-fail-alice',
      'Alice',
      { latency: 10 }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-fail-bob',
      'Bob',
      { latency: 10 }
    );
    const cathy = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'sdk-fail-cathy',
      'Cathy',
      { latency: 10 }
    );

    const room = await alice.sdk.createRoom({
      name: 'Failover SDK Game',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: room.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: room.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: room.id });

    const aliceState = aliceRoom.defineState(gameSchema);
    const bobState = bobRoom.defineState(gameSchema);
    const cathyState = cathyRoom.defineState(gameSchema);
    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);
    const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
    ]);

    expect(aliceRoom.isBroadcaster).toBe(true);
    await aliceState.set('phase', 'playing');
    await clock.advanceUntilIdle();

    // Wait for Bob to be promoted when Alice leaves.
    const bobPromoted = new Promise<void>((resolve) => {
      bobRoom.onBroadcasterChange((bcId, epoch) => {
        if (bcId === bobRoom.clientId && epoch === 2) {
          resolve();
        }
      });
    });
    const cathyNotified = new Promise<void>((resolve) => {
      cathyRoom.onBroadcasterChange((bcId, epoch) => {
        if (bcId === bobRoom.clientId && epoch === 2) {
          resolve();
        }
      });
    });

    await aliceRoom.leave();
    await Promise.all([bobPromoted, cathyNotified]);
    expect(bobRoom.isBroadcaster).toBe(true);

    // Cathy submits an ordered mutation -> routes through new broadcaster Bob and commits to DB!
    await cathyState.set('phase', 'overtime');
    await clock.advanceUntilIdle();

    expect(bobState.get('phase')).toBe('overtime');
    expect(cathyState.get('phase')).toBe('overtime');

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });
});
