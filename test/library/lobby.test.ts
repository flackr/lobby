import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type { ClockAPI } from '../../src/common/interfaces.ts';
import type { WireMessage } from '../../src/common/protocol.ts';
import { LobbyClient, type KeyAlgorithm } from '../../src/library/index.ts';
import type { PeerPingUpdateEvent } from '../../src/library/index.ts';
import { MockClock } from '../mock/clock.ts';

function skewedClockApi(skewMs: number): ClockAPI {
  const api = clock.api();
  return {
    ...api,
    performance: {
      now: () => api.performance.now() + skewMs,
    },
  };
}

const gameDefaults = {
  phase: 'lobby' as 'lobby' | 'playing' | 'overtime',
  board: [] as string[],
  motd: 'welcome',
  votes: {} as Record<string, number>,
  cursors: {} as Record<string, { x: number; y: number }>,
};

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
    keyAlgorithm?: KeyAlgorithm | 'auto';
    crypto?: Crypto;
    ip?: string;
  } = {}
) {
  const uiClient = world.createClient({ ip: options.ip });
  const netClient = world.createClient({
    latency: options.latency ?? 0,
    ip: options.ip,
  });

  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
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
    crypto: options.crypto,
    keyAlgorithm: options.keyAlgorithm,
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

    const aliceState = aliceRoom.defineState(gameDefaults);
    const bobState = bobRoom.defineState(gameDefaults);
    const cathyState = cathyRoom.defineState(gameDefaults);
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
    aliceState.board.on((node) => aliceBoardHistory.push(node.get()));
    bobState.board.on((node) => bobBoardHistory.push(node.get()));
    cathyState.board.on((node) => cathyBoardHistory.push(node.get()));

    await aliceState.ordered.phase.set('playing');
    await Promise.all([
      aliceState.ordered.board.set(['A1']),
      bobState.ordered.board.set(['B2']),
      cathyState.ordered.board.set(['C3']),
    ]);
    // Drain remaining P2P deliveries and async signature verifications.
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    expect(aliceState.phase.get()).toBe('playing');
    expect(bobState.phase.get()).toBe('playing');
    expect(cathyState.phase.get()).toBe('playing');
    // All 3 clients saw the exact same sequence of ordered board states!
    expect(aliceBoardHistory.length).toBe(3);
    expect(bobBoardHistory).toEqual(aliceBoardHistory);
    expect(cathyBoardHistory).toEqual(aliceBoardHistory);

    // 2. Eventually consistent set (Bob's raw clock was -7.5s behind,
    //    but after ServerTimeSync his later write still cleanly wins!).
    await aliceState.motd.set('first message');
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);
    await clock.advanceBy(100);
    await bobState.motd.set('second message wins');
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    expect(aliceState.motd.get()).toBe('second message wins');
    expect(bobState.motd.get()).toBe('second message wins');
    expect(cathyState.motd.get()).toBe('second message wins');

    // 3. Eventually consistent additive values (votes) converge across all peers.
    await Promise.all([
      aliceState.votes.at('forest').add(1),
      bobState.votes.at('forest').add(1),
      cathyState.votes.at('desert').add(1),
      bobState.votes.at('desert').add(2),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    const expectedVotes = { forest: 2, desert: 3 };
    expect(aliceState.votes.get()).toEqual(expectedVotes);
    expect(bobState.votes.get()).toEqual(expectedVotes);
    expect(cathyState.votes.get()).toEqual(expectedVotes);

    // 4. Transient cursor updates arrive over unreliable channel with simulated latency
    //    and write ZERO transient rows to room_events.
    const beforeCursorTime = world.clock.now();
    const bobCursorReceived = new Promise<number>((resolve) => {
      bobState.cursors.on((node) => {
        if (node.get()[aliceRoom.clientId]?.x === 42) {
          resolve(world.clock.now());
        }
      });
    });
    await aliceState.transient.cursors
      .at(aliceRoom.clientId)
      .set({ x: 42, y: 99 });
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
    await aliceState.ordered.board.set(['FINAL_AFTER_SNAP']);
    await aliceRoom.commitSnapshot();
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
    const donaldState = donaldRoom.defineState(gameDefaults);
    await donaldState.ready;
    await donaldRoom.waitForMesh([...allClientIds, donaldRoom.clientId]);
    await clock.advanceUntilIdle();

    expect(donaldState.phase.get()).toBe('playing');
    expect(donaldState.board.get()).toEqual(['FINAL_AFTER_SNAP']);
    expect(donaldState.motd.get()).toBe('second message wins');
    expect(donaldState.votes.get()).toEqual(expectedVotes);
    // Transient cursors were NOT leaked into the snapshot!
    expect(donaldState.cursors.get()).toEqual({});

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
    const aliceResumedState = aliceResumedRoom.defineState(gameDefaults);
    await aliceResumedState.ready;

    expect(aliceResumedState.phase.get()).toBe('playing');
    expect(aliceResumedState.board.get()).toEqual(['FINAL_AFTER_SNAP']);
    expect(aliceResumedState.motd.get()).toBe('second message wins');
    expect(aliceResumedState.votes.get()).toEqual(expectedVotes);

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
    const aliceState = aliceRoom.defineState(gameDefaults);
    const bobState = bobRoom.defineState(gameDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    await aliceState.ordered.phase.set('playing');
    await bobState.ordered.board.set(['P2P_MOVE_1']);
    await aliceState.motd.set('ephemeral chat');
    await bobState.votes.at('map_a').add(2);
    await clock.advanceUntilIdle();

    expect(aliceState.board.get()).toEqual(['P2P_MOVE_1']);
    expect(bobState.phase.get()).toBe('playing');

    // Late joiner Cathy hydrates directly from broadcaster Alice over WebRTC.
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: room.id });
    const cathyState = cathyRoom.defineState(gameDefaults);
    await cathyState.ready;
    await cathyRoom.waitForMesh([
      aliceRoom.clientId,
      bobRoom.clientId,
      cathyRoom.clientId,
    ]);

    expect(cathyState.phase.get()).toBe('playing');
    expect(cathyState.board.get()).toEqual(['P2P_MOVE_1']);
    expect(cathyState.motd.get()).toBe('ephemeral chat');
    expect(cathyState.votes.get()).toEqual({ map_a: 2 });

    // Subsequent live mutation reaches all 3 peers.
    await cathyState.ordered.board.set(['P2P_MOVE_2']);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);
    expect(aliceState.board.get()).toEqual(['P2P_MOVE_2']);
    expect(bobState.board.get()).toEqual(['P2P_MOVE_2']);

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
    const freshAliceState = freshAliceRoom.defineState(gameDefaults);
    await freshAliceState.ready;
    expect(freshAliceState.phase.get()).toBe('lobby');
    expect(freshAliceState.board.get()).toEqual([]);
    expect(freshAliceState.votes.get()).toEqual({});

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

    const aliceState = aliceRoom.defineState(gameDefaults);
    const bobState = bobRoom.defineState(gameDefaults);
    const cathyState = cathyRoom.defineState(gameDefaults);
    await Promise.all([aliceState.ready, bobState.ready, cathyState.ready]);
    const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      cathyRoom.waitForMesh(allIds),
    ]);

    expect(aliceRoom.isBroadcaster).toBe(true);
    await aliceState.ordered.phase.set('playing');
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
    await cathyState.ordered.phase.set('overtime');
    await clock.advanceUntilIdle();

    expect(bobState.phase.get()).toBe('overtime');
    expect(cathyState.phase.get()).toBe('overtime');

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('Exposes synchronized room.now()/rttMs, active_players in listRooms, and broadcaster room.updateDescription', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://meta-sync.example';

    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'meta-alice',
      'Alice',
      { latency: 15, clockSkewMs: -3_000 }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'meta-bob',
      'Bob',
      { latency: 45, clockSkewMs: 5_000 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Wormy Meta Test',
      description: JSON.stringify({ speed: 4, level: 1 }),
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    // Before anyone connects over signaling WS, active_players is 0.
    let listed = await bob.sdk.listRooms();
    let entry = listed.find((r) => r.id === created.id);
    expect(entry?.active_players).toBe(0);

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    // Synchronized time room.now() matches closely across clients with different latencies.
    expect(Math.abs(aliceRoom.now() - bobRoom.now())).toBeLessThanOrEqual(5);
    expect(aliceRoom.rttMs).toBeGreaterThanOrEqual(0);
    expect(bobRoom.rttMs).toBeGreaterThanOrEqual(0);

    // listRooms reports 2 active players.
    listed = await bob.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.active_players).toBe(2);

    // Initial description is hydrated from the room summary.
    expect(aliceRoom.description.get()).toBe(JSON.stringify({ speed: 4, level: 1 }));
    expect(bobRoom.description.get()).toBe(JSON.stringify({ speed: 4, level: 1 }));

    const aliceDescEvents: Array<{ value: string | null; source: string }> = [];
    const bobDescEvents: Array<{ value: string | null; source: string }> = [];
    aliceRoom.description.on((node, change) => {
      aliceDescEvents.push({ value: node.get(), source: change.source });
    });
    bobRoom.description.on((node, change) => {
      bobDescEvents.push({ value: node.get(), source: change.source });
    });

    // Any client (even a non-broadcaster!) can update room.description over P2P,
    // and the broadcaster persists it to PostgreSQL!
    const bobP2pMeta = JSON.stringify({ speed: 4, level: 2, playing: 2 });
    await bobRoom.description.set(bobP2pMeta);
    await clock.advanceUntilIdle();

    expect(bobRoom.description.get()).toBe(bobP2pMeta);
    expect(aliceRoom.description.get()).toBe(bobP2pMeta);
    expect(aliceRoom.room.description).toBe(bobP2pMeta);
    expect(bobDescEvents).toEqual([{ value: bobP2pMeta, source: 'local' }]);
    expect(aliceDescEvents).toEqual([{ value: bobP2pMeta, source: 'remote' }]);

    listed = await bob.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.description).toBe(bobP2pMeta);

    // Works even when non-broadcaster has detached its server WS (pure P2P -> broadcaster -> DB)!
    bobRoom.detachServerWs();
    expect(bobRoom.isServerWsConnected).toBe(false);
    const bobDetachedMeta = JSON.stringify({ speed: 4, level: 3, playing: 2 });
    await bobRoom.description.set(bobDetachedMeta);
    await clock.advanceUntilIdle();

    expect(aliceRoom.description.get()).toBe(bobDetachedMeta);
    listed = await alice.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.description).toBe(bobDetachedMeta);

    // Broadcaster updates description -> synced over P2P to peers and persisted to DB.
    const nextMeta = JSON.stringify({ speed: 4, level: 4, playing: 2 });
    await aliceRoom.description.set(nextMeta);
    await clock.advanceUntilIdle();

    expect(aliceRoom.description.get()).toBe(nextMeta);
    expect(bobRoom.description.get()).toBe(nextMeta);
    expect(bobRoom.room.description).toBe(nextMeta);
    expect(bobDescEvents[bobDescEvents.length - 1]).toEqual({
      value: nextMeta,
      source: 'remote',
    });

    listed = await alice.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.description).toBe(nextMeta);

    // After Alice leaves and Bob reconnects & is promoted to broadcaster, Bob persists directly!
    const bobPromoted = new Promise<void>((resolve) => {
      bobRoom.onBroadcasterChange((bcId) => {
        if (bcId === bobRoom.clientId) resolve();
      });
    });
    await aliceRoom.leave();
    await bobPromoted;

    listed = await bob.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.active_players).toBe(1);

    const bobMeta = JSON.stringify({ speed: 4, level: 5, playing: 1 });
    await bobRoom.description.set(bobMeta);
    listed = await bob.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.description).toBe(bobMeta);

    await bobRoom.leave();
    listed = await bob.sdk.listRooms();
    entry = listed.find((r) => r.id === created.id);
    expect(entry?.active_players).toBe(0);

    await server.close();
  });

  test('Per-room play-time clock starts at 0, pauses while empty, resumes on rejoin, and is isolated per room', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://playtime-clock.example/wormy';

    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'playtime-alice',
      'Alice',
      { latency: 10, clockSkewMs: -4_000 }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'playtime-bob',
      'Bob',
      { latency: 30, clockSkewMs: 6_000 }
    );

    const created1 = await alice.sdk.createRoom({
      name: 'Playtime Room 1',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    expect(created1.play_time_ms).toBe(0);

    // Waiting 30 minutes BEFORE anyone ever connects does not advance play time.
    await clock.advanceBy(30 * 60 * 1000);

    const aliceRoom1 = await alice.sdk.joinRoom({ roomId: created1.id });
    const bobRoom1 = await bob.sdk.joinRoom({ roomId: created1.id });
    await Promise.all([
      aliceRoom1.waitForMesh([aliceRoom1.clientId, bobRoom1.clientId]),
      bobRoom1.waitForMesh([aliceRoom1.clientId, bobRoom1.clientId]),
    ]);

    // Starts near 0 (not wall-clock epoch) and agrees across skewed local clocks!
    expect(aliceRoom1.now()).toBeGreaterThanOrEqual(0);
    expect(aliceRoom1.now()).toBeLessThan(1_000);
    expect(Math.abs(aliceRoom1.now() - bobRoom1.now())).toBeLessThanOrEqual(5);

    // Advance 10 seconds while active -> both peers advance by ~10s.
    const t0 = aliceRoom1.now();
    await clock.advanceBy(10_000);
    expect(aliceRoom1.now() - t0).toBe(10_000);
    expect(Math.abs(aliceRoom1.now() - bobRoom1.now())).toBeLessThanOrEqual(5);

    // All players leave -> play_time_ms freezes and persists to DB!
    const playTimeBeforeEmpty = aliceRoom1.now();
    await aliceRoom1.leave();
    await bobRoom1.leave();
    await clock.advanceUntilIdle();

    // Advance 1 full hour while the room is empty -> play_time_ms MUST NOT advance!
    await clock.advanceBy(60 * 60 * 1000);
    let listed = await alice.sdk.listRooms();
    let entry1 = listed.find((r) => r.id === created1.id);
    expect(entry1?.active_players).toBe(0);
    expect(entry1?.play_time_ms).toBeGreaterThanOrEqual(playTimeBeforeEmpty);
    expect(entry1?.play_time_ms).toBeLessThan(playTimeBeforeEmpty + 1_000);

    // Alice rejoins room 1 -> clock resumes right where it paused (~10s, NOT +1 hour!).
    const aliceRejoined = await alice.sdk.joinRoom({ roomId: created1.id });
    expect(aliceRejoined.now()).toBeGreaterThanOrEqual(playTimeBeforeEmpty);
    expect(aliceRejoined.now()).toBeLessThan(playTimeBeforeEmpty + 1_000);

    // Simultaneously join a brand-new room 2 -> room 2 has its own clock starting at ~0!
    const created2 = await alice.sdk.createRoom({
      name: 'Playtime Room 2',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom2 = await alice.sdk.joinRoom({ roomId: created2.id });
    expect(aliceRoom2.now()).toBeGreaterThanOrEqual(0);
    expect(aliceRoom2.now()).toBeLessThan(1_000);
    expect(aliceRejoined.now()).toBeGreaterThanOrEqual(10_000);

    // Advancing 5s advances both active rooms independently.
    const r1Before = aliceRejoined.now();
    const r2Before = aliceRoom2.now();
    await clock.advanceBy(5_000);
    expect(aliceRejoined.now() - r1Before).toBe(5_000);
    expect(aliceRoom2.now() - r2Before).toBe(5_000);

    listed = await alice.sdk.listRooms();
    entry1 = listed.find((r) => r.id === created1.id);
    const entry2 = listed.find((r) => r.id === created2.id);
    expect(entry1?.play_time_ms).toBeGreaterThanOrEqual(15_000);
    expect(entry2?.play_time_ms).toBeGreaterThanOrEqual(5_000);
    expect(entry2?.play_time_ms).toBeLessThan(7_000);

    await Promise.all([aliceRejoined.leave(), aliceRoom2.leave()]);
    await server.close();
  });

  test('Computes exact 2-way P2P RTTs via shared unclamped deltas (canceling clock drift) with single-packet subset rotation and zero post-join WS pings', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://peer-ping.example/game';

    // Manual timer clock for periodic peerPingIntervalMs while network runs on shared autoAdvance clock.
    const pingTimerClock = new MockClock({ autoAdvance: false });
    const dynamicDrift = { alice: 0, bob: 0, carol: 0 };
    const makeHybridClock = (
      name: 'alice' | 'bob' | 'carol',
      initialSkewMs: number
    ): ClockAPI => {
      const base = clock.api();
      const timers = pingTimerClock.api();
      return {
        ...base,
        setInterval: timers.setInterval,
        clearInterval: timers.clearInterval,
        performance: {
          now: () => base.performance.now() + initialSkewMs + dynamicDrift[name],
        },
      };
    };

    const wsPingCounts = { alice: 0, bob: 0, carol: 0 };
    const makePlayer = async (
      name: 'alice' | 'bob' | 'carol',
      username: string,
      alias: string,
      latency: number,
      initialSkewMs: number,
      maxPeerPingBytes?: number
    ) => {
      const ui = world.createClient();
      const net = world.createClient({ latency });
      const keys = await generateUserKeyPair();
      const fd = new FormData();
      fd.set('username', username);
      fd.set('password', 'supersecret');
      fd.set('alias', alias);
      fd.set('algorithm', keys.algorithm);
      fd.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
      fd.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
      expect(
        (await ui.fetch(`${address}/api/register`, { method: 'POST', body: fd }))
          .status
      ).toBe(200);

      const OrigWS = net.WebSocket;
      const SpyWS = function (
        this: unknown,
        url: string,
        protocols?: string | string[]
      ) {
        const ws = new OrigWS(url, protocols);
        const origSend = ws.send.bind(ws);
        ws.send = (raw: string | Buffer) => {
          if (typeof raw === 'string') {
            const msg = JSON.parse(raw) as WireMessage;
            if (msg.type === 'ping') {
              wsPingCounts[name]++;
            }
          }
          origSend(raw);
        };
        return ws;
      } as unknown as typeof OrigWS;

      const sdk = new LobbyClient({
        serverUrl: address,
        baseUrl,
        fetch: net.fetch.bind(net),
        WebSocket: SpyWS,
        RTCPeerConnection: net.RTCPeerConnection,
        clock: makeHybridClock(name, initialSkewMs),
        peerPingIntervalMs: 10_000,
        ...(maxPeerPingBytes !== undefined ? { maxPeerPingBytes } : {}),
        wsKeepaliveIntervalMs: 0,
      });

      const redirectUri = `${baseUrl}/cb`;
      const approveResp = await ui.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: redirectUri,
          base_url: baseUrl,
          scope: 'profile rooms',
        }),
      });
      const { code } = (await approveResp.json()) as { code: string };
      await sdk.exchangeAuthCode({ code, redirectUri });
      return { sdk, net };
    };

    // True 2-way RTTs:
    // Alice(20) <-> Bob(40)   = 2 * 30 = 60ms
    // Alice(20) <-> Carol(60) = 2 * 40 = 80ms
    // Bob(40)   <-> Carol(60) = 2 * 50 = 100ms
    // Give Alice a tight maxPeerPingBytes=72 so each beacon fits at most 1 peer delta,
    // verifying single-packet capping and round-robin shifting subsets!
    const alice = await makePlayer('alice', 'pping-alice', 'Alice', 20, -5_000, 72);
    const bob = await makePlayer('bob', 'pping-bob', 'Bob', 40, 9_000);
    const carol = await makePlayer('carol', 'pping-carol', 'Cathy', 60, 1_500);

    const created = await alice.sdk.createRoom({
      name: 'Peer Ping Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const alicePingEvents: PeerPingUpdateEvent[] = [];
    aliceRoom.onPeerPingUpdate((ev) => alicePingEvents.push(ev));

    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const carolRoom = await carol.sdk.joinRoom({ roomId: created.id });

    // Spy on transient beacons received by Bob from Alice to verify packet-size cap & rotation.
    const aliceBeaconsSeenByBob: Array<{
      bytes: number;
      deltaKeys: string[];
    }> = [];
    bobRoom.mesh.onMessage((fromClientId, channel, data) => {
      if (
        fromClientId === aliceRoom.clientId &&
        channel === 'transient' &&
        data &&
        typeof data === 'object' &&
        (data as { __lobbyPing?: string }).__lobbyPing === 'time'
      ) {
        const raw = JSON.stringify(data);
        const d = (data as { d?: Record<string, number> }).d;
        aliceBeaconsSeenByBob.push({
          bytes: raw.length,
          deltaKeys: d ? Object.keys(d) : [],
        });
      }
    });

    const allIds = [aliceRoom.clientId, bobRoom.clientId, carolRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(allIds),
      bobRoom.waitForMesh(allIds),
      carolRoom.waitForMesh(allIds),
    ]);
    await clock.advanceUntilIdle();

    // Only the initial init-ping ran over WS on join!
    expect(wsPingCounts).toEqual({ alice: 1, bob: 1, carol: 1 });

    // Inject +250ms of post-join clock drift on Alice's local clock!
    // Tick 1 observes the new post-drift deltas on all peers; ticks 2-3 rotate
    // Alice's 1-entry shifting subset across both Bob and Carol so every peer
    // receives fresh reciprocal deltas and cancels the +250ms drift completely!
    dynamicDrift.alice = 250;

    await pingTimerClock.advanceBy(10_000);
    await clock.advanceUntilIdle();
    aliceBeaconsSeenByBob.length = 0;
    await pingTimerClock.advanceBy(10_000);
    await clock.advanceUntilIdle();
    await pingTimerClock.advanceBy(10_000);
    await clock.advanceUntilIdle();

    // Verify every capped beacon from Alice stayed within 1 delta entry & rotated across both peers!
    expect(aliceBeaconsSeenByBob.length).toBe(2);
    for (const b of aliceBeaconsSeenByBob) {
      expect(b.deltaKeys.length).toBe(1);
      expect(b.bytes).toBeLessThanOrEqual(72);
    }
    expect(
      new Set(aliceBeaconsSeenByBob.flatMap((b) => b.deltaKeys))
    ).toEqual(new Set([bobRoom.clientId, carolRoom.clientId]));

    // Every peer knows exact 2-way RTTs (clock drift canceled!) for BOTH direct and third-party pairs!
    expect(aliceRoom.getPeerPing(bobRoom.clientId)).toBe(60);
    expect(aliceRoom.getPeerPing(carolRoom.clientId)).toBe(80);
    expect(aliceRoom.getPairPing(aliceRoom.clientId, aliceRoom.clientId)).toBe(0);
    expect(aliceRoom.getPairPing(bobRoom.clientId, carolRoom.clientId)).toBe(100);

    expect(bobRoom.getPeerPing(aliceRoom.clientId)).toBe(60);
    expect(bobRoom.getPeerPing(carolRoom.clientId)).toBe(100);
    expect(bobRoom.getPairPing(aliceRoom.clientId, carolRoom.clientId)).toBe(80);

    expect(carolRoom.getPeerPing(aliceRoom.clientId)).toBe(80);
    expect(carolRoom.getPeerPing(bobRoom.clientId)).toBe(100);
    expect(carolRoom.getPairPing(aliceRoom.clientId, bobRoom.clientId)).toBe(60);

    // Change Bob's latency from 40 -> 80ms:
    // Alice(20) <-> Bob(80) = 100ms, Bob(80) <-> Carol(60) = 140ms.
    // Tick 1 observes the new deltas; ticks 2-3 rotate Alice's 1-entry slice to propagate them.
    bob.net.latency = 80;
    await pingTimerClock.advanceBy(10_000);
    await clock.advanceUntilIdle();
    await pingTimerClock.advanceBy(10_000);
    await clock.advanceUntilIdle();
    await pingTimerClock.advanceBy(10_000);
    await clock.advanceUntilIdle();

    expect(aliceRoom.getPeerPing(bobRoom.clientId)).toBe(100);
    expect(bobRoom.getPeerPing(aliceRoom.clientId)).toBe(100);
    expect(aliceRoom.getPairPing(bobRoom.clientId, carolRoom.clientId)).toBe(140);
    expect(bobRoom.getPeerPing(carolRoom.clientId)).toBe(140);
    // Zero additional WS pings were sent!
    expect(wsPingCounts).toEqual({ alice: 1, bob: 1, carol: 1 });

    // When Bob leaves, Alice clears Bob's RTT and emits rttMs: null.
    await bobRoom.leave();
    await clock.advanceUntilIdle();

    expect(aliceRoom.getPeerPing(bobRoom.clientId)).toBeNull();
    expect(aliceRoom.getPairPing(bobRoom.clientId, carolRoom.clientId)).toBeNull();
    expect(aliceRoom.getPeerPings()).toEqual({ [carolRoom.clientId]: 80 });
    expect(alicePingEvents[alicePingEvents.length - 1]).toEqual({
      clientId: bobRoom.clientId,
      userId: bobRoom.userId,
      rttMs: null,
      pings: { [carolRoom.clientId]: 80 },
    });

    await Promise.all([aliceRoom.leave(), carolRoom.leave()]);
    await server.close();
  });

  test('Standard member APIs include departed users for live peers and late joiners, distinguishing left vs disconnected', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://members-history.example/game';

    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'member-alice',
      'Alice',
      { latency: 10 }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'member-bob',
      'Bob',
      { latency: 10 }
    );
    const cathy = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'member-cathy',
      'Cathy',
      { latency: 10 }
    );

    const created = await alice.sdk.createRoom({
      name: 'Async Board Game',
      visibility: 'private',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const memberSnapshots: Array<ReturnType<typeof aliceRoom.getMembers>> = [];
    aliceRoom.onMembersChange((list) => memberSnapshots.push(list));

    const bobRoom = await bob.sdk.joinRoom({ code: created.code! });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);
    await clock.advanceUntilIdle();

    // Both Alice and Bob are active & connected members.
    expect(aliceRoom.getMembers().map((m) => m.alias).sort()).toEqual([
      'Alice',
      'Bob',
    ]);
    const bobEntryOnline = aliceRoom.getMember(bobRoom.userId);
    expect(bobEntryOnline).toBeDefined();
    expect(bobEntryOnline!.active).toBe(true);
    expect(bobEntryOnline!.connected).toBe(true);
    expect(bobEntryOnline!.leftAt).toBeNull();
    expect(bobEntryOnline!.clientIds).toEqual([bobRoom.clientId]);

    // Bob records a persisted action keyed by his userId, then explicitly leaves the room.
    const bobState = bobRoom.defineState({ moves: [] as Array<{ by: number; move: string }> });
    await bobState.ready;
    await bobState.ordered.moves.push({ by: bobRoom.userId, move: 'e2e4' });
    await bobRoom.state.flush();

    await bobRoom.leave();
    await clock.advanceUntilIdle();

    // Private room stays listed for Bob after leaving so he can easily rejoin if he left accidentally!
    expect((await bob.sdk.listRooms()).some((r) => r.id === created.id)).toBe(
      true
    );

    // Alice still sees Bob in standard getMembers() and getMember(userId) with leftAt set!
    const bobEntryLeft = aliceRoom.getMember(bobRoom.userId);
    expect(bobEntryLeft).toBeDefined();
    expect(bobEntryLeft!.alias).toBe('Bob');
    expect(bobEntryLeft!.username).toBe('member-bob');
    expect(bobEntryLeft!.active).toBe(false);
    expect(bobEntryLeft!.connected).toBe(false);
    expect(bobEntryLeft!.leftAt).not.toBeNull();
    expect(bobEntryLeft!.clientIds).toEqual([]);
    expect(aliceRoom.getMembers().map((m) => m.alias).sort()).toEqual([
      'Alice',
      'Bob',
    ]);
    // Callers that want only active (non-left) members can pass { includeLeft: false }.
    expect(
      aliceRoom.getMembers({ includeLeft: false }).map((m) => m.alias)
    ).toEqual(['Alice']);
    expect(memberSnapshots.length).toBeGreaterThanOrEqual(2);

    // Cathy joins LATER after Bob has already left: she hydrates Bob's persisted move
    // AND can immediately resolve Bob's name via standard getMember / getMembers!
    const cathyRoom = await cathy.sdk.joinRoom({ code: created.code! });
    const cathyState = cathyRoom.defineState({
      moves: [] as Array<{ by: number; move: string }>,
    });
    await cathyState.ready;

    const moves = cathyState.moves.get();
    expect(moves).toEqual([{ by: bobRoom.userId, move: 'e2e4' }]);

    const bobSeenByCathy = cathyRoom.getMember(moves[0].by);
    expect(bobSeenByCathy).toBeDefined();
    expect(bobSeenByCathy!.alias).toBe('Bob');
    expect(bobSeenByCathy!.username).toBe('member-bob');
    expect(bobSeenByCathy!.active).toBe(false);
    expect(bobSeenByCathy!.connected).toBe(false);
    expect(bobSeenByCathy!.leftAt).not.toBeNull();
    expect(cathyRoom.getMembers().map((m) => m.alias).sort()).toEqual([
      'Alice',
      'Bob',
      'Cathy',
    ]);

    // If Cathy detaches her WS (broadcasterOnlyWs style) and calls leave(),
    // HTTP fallback still marks her left_at in DB while keeping the room visible for rejoin.
    cathyRoom.detachServerWs();
    await cathyRoom.leave();
    await clock.advanceUntilIdle();
    const cathyRow = await lobbyDb.query<{ left_at: Date | null }>(
      `SELECT left_at FROM room_users WHERE room_id = $1 AND user_id = $2;`,
      [created.id, cathyRoom.userId]
    );
    expect(cathyRow.rows[0]?.left_at).not.toBeNull();
    expect((await cathy.sdk.listRooms()).some((r) => r.id === created.id)).toBe(
      true
    );

    // Bob can rejoin directly by roomId (without re-entering the room code) and
    // transitions back to active: true, connected: true, leftAt: null.
    const bobRejoined = await bob.sdk.joinRoom({ roomId: created.id });
    await clock.advanceUntilIdle();
    const bobAfterRejoin = aliceRoom.getMember(bobRejoined.userId);
    expect(bobAfterRejoin!.active).toBe(true);
    expect(bobAfterRejoin!.connected).toBe(true);
    expect(bobAfterRejoin!.leftAt).toBeNull();

    await Promise.all([aliceRoom.leave(), bobRejoined.leave()]);
    await server.close();
  });

  test('Supports mixed Ed25519 + ECDSA-P256 peers and configurable signingMode (ordered & none, including persisted rooms)', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://fast-signing-sdk.example';

    // Wrap globalThis.crypto to count exact subtle.sign / subtle.verify calls!
    const createCountingCrypto = () => {
      const counts = { sign: 0, verify: 0 };
      const realSubtle = globalThis.crypto.subtle;
      const subtle = new Proxy(realSubtle, {
        get(target, prop) {
          if (prop === 'sign') {
            return (...args: Parameters<SubtleCrypto['sign']>) => {
              counts.sign += 1;
              return target.sign(...args);
            };
          }
          if (prop === 'verify') {
            return (...args: Parameters<SubtleCrypto['verify']>) => {
              counts.verify += 1;
              return target.verify(...args);
            };
          }
          const val = Reflect.get(target, prop);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
      const wrappedCrypto = {
        subtle,
        getRandomValues: globalThis.crypto.getRandomValues.bind(
          globalThis.crypto
        ),
        randomUUID: globalThis.crypto.randomUUID.bind(globalThis.crypto),
      } as unknown as Crypto;
      return { crypto: wrappedCrypto, counts };
    };

    const aliceCrypto = createCountingCrypto();
    const bobCrypto = createCountingCrypto();
    const cathyCrypto = createCountingCrypto();

    // Alice uses Ed25519 (default), Bob explicitly uses ECDSA-P256, Cathy uses Ed25519!
    const alice = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'fast-ed-alice',
      'Alice',
      { latency: 10, keyAlgorithm: 'Ed25519', crypto: aliceCrypto.crypto, ip: '10.77.0.1' }
    );
    const bob = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'fast-ecdsa-bob',
      'Bob',
      { latency: 10, keyAlgorithm: 'ECDSA-P256', crypto: bobCrypto.crypto, ip: '10.77.0.2' }
    );
    const cathy = await createAuthenticatedSdkPlayer(
      world,
      address,
      baseUrl,
      'fast-late-cathy',
      'Cathy',
      { latency: 10, keyAlgorithm: 'auto', crypto: cathyCrypto.crypto, ip: '10.77.0.3' }
    );

    expect(alice.sdk.session?.key?.algorithm).toBe('Ed25519');
    expect(bob.sdk.session?.key?.algorithm).toBe('ECDSA-P256');
    expect(cathy.sdk.session?.key?.algorithm).toBe('Ed25519');

    // 1. signingMode: 'ordered' -> mixed Ed25519 + ECDSA-P256 peers sign ordered ops,
    //    while eventual ops skip per-message crypto completely!
    const orderedOnlyRoomInfo = await alice.sdk.createRoom({
      name: 'Ordered-Signed Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
      signingMode: 'ordered',
    });
    expect(orderedOnlyRoomInfo.signing_mode).toBe('ordered');

    const aOrderedRoom = await alice.sdk.joinRoom({ roomId: orderedOnlyRoomInfo.id });
    const bOrderedRoom = await bob.sdk.joinRoom({ roomId: orderedOnlyRoomInfo.id });
    expect(aOrderedRoom.signingMode).toBe('ordered');
    expect(bOrderedRoom.signingMode).toBe('ordered');

    const aOrderedState = aOrderedRoom.defineState(gameDefaults);
    const bOrderedState = bOrderedRoom.defineState(gameDefaults);
    await Promise.all([aOrderedState.ready, bOrderedState.ready]);
    await Promise.all([
      aOrderedRoom.waitForMesh([aOrderedRoom.clientId, bOrderedRoom.clientId]),
      bOrderedRoom.waitForMesh([aOrderedRoom.clientId, bOrderedRoom.clientId]),
    ]);

    // Reset counters after handshake.
    aliceCrypto.counts.sign = 0;
    aliceCrypto.counts.verify = 0;
    bobCrypto.counts.sign = 0;
    bobCrypto.counts.verify = 0;

    // Eventual writes: ZERO sign/verify calls on both peers!
    await aOrderedState.motd.set('fast-eventual-from-alice');
    await bOrderedState.votes.at('rink_1').add(3);
    await clock.advanceUntilIdle();
    expect(bOrderedState.motd.get()).toBe('fast-eventual-from-alice');
    expect(aOrderedState.votes.get()).toEqual({ rink_1: 3 });
    expect(aliceCrypto.counts).toEqual({ sign: 0, verify: 0 });
    expect(bobCrypto.counts).toEqual({ sign: 0, verify: 0 });

    // Ordered writes: signed & verified across Ed25519 (Alice) and ECDSA-P256 (Bob)!
    await bOrderedState.ordered.phase.set('playing');
    await clock.advanceUntilIdle();
    expect(aOrderedState.phase.get()).toBe('playing');
    expect(bobCrypto.counts.sign).toBeGreaterThanOrEqual(1);
    expect(aliceCrypto.counts.verify).toBeGreaterThanOrEqual(1);

    await Promise.all([aOrderedRoom.leave(), bOrderedRoom.leave()]);

    // 2. signingMode: 'none' in a PERSISTED room -> handshake still authenticates peers,
    //    then ZERO sign/verify calls for both ordered & eventual writes, AND late joiner hydrates!
    const unsignedPersistedInfo = await alice.sdk.createRoom({
      name: 'Unsigned Persisted Room',
      visibility: 'public',
      persistenceMode: 'persisted',
      signingMode: 'none',
    });
    expect(unsignedPersistedInfo.signing_mode).toBe('none');

    const aFastRoom = await alice.sdk.joinRoom({ roomId: unsignedPersistedInfo.id });
    const bFastRoom = await bob.sdk.joinRoom({ roomId: unsignedPersistedInfo.id });
    expect(aFastRoom.signingMode).toBe('none');
    expect(bFastRoom.signingMode).toBe('none');

    const aFastState = aFastRoom.defineState(gameDefaults);
    const bFastState = bFastRoom.defineState(gameDefaults);
    await Promise.all([aFastState.ready, bFastState.ready]);
    await Promise.all([
      aFastRoom.waitForMesh([aFastRoom.clientId, bFastRoom.clientId]),
      bFastRoom.waitForMesh([aFastRoom.clientId, bFastRoom.clientId]),
    ]);

    // Reset counters after handshake.
    aliceCrypto.counts.sign = 0;
    aliceCrypto.counts.verify = 0;
    bobCrypto.counts.sign = 0;
    bobCrypto.counts.verify = 0;

    await aFastState.ordered.phase.set('overtime');
    await bFastState.ordered.board.set(['GOAL_1', 'GOAL_2']);
    await aFastState.motd.set('zero-crypto-tick');
    await clock.advanceUntilIdle();

    expect(aFastState.board.get()).toEqual(['GOAL_1', 'GOAL_2']);
    expect(bFastState.phase.get()).toBe('overtime');
    expect(bFastState.motd.get()).toBe('zero-crypto-tick');
    // ZERO per-message crypto calls across both ordered AND eventual mutations!
    expect(aliceCrypto.counts).toEqual({ sign: 0, verify: 0 });
    expect(bobCrypto.counts).toEqual({ sign: 0, verify: 0 });

    // Late joiner Cathy hydrates the unsigned persisted events cleanly from PostgreSQL!
    const cathyFastRoom = await cathy.sdk.joinRoom({
      roomId: unsignedPersistedInfo.id,
    });
    const cathyFastState = cathyFastRoom.defineState(gameDefaults);
    await cathyFastState.ready;
    expect(cathyFastState.phase.get()).toBe('overtime');
    expect(cathyFastState.board.get()).toEqual(['GOAL_1', 'GOAL_2']);

    await Promise.all([
      aFastRoom.leave(),
      bFastRoom.leave(),
      cathyFastRoom.leave(),
    ]);
    await server.close();
  });
});
