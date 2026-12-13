import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import { LobbyClient } from '../../src/library/index.ts';

const gameDefaults = {
  phase: 'lobby' as 'lobby' | 'playing' | 'overtime',
  turn: 0,
  motd: 'initial',
  votes: {} as Record<string, number>,
  cursors: {} as Record<string, { x: number; y: number }>,
};

async function createSdkPlayer(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    latency?: number;
    broadcasterOnlyWs?: boolean;
    partialMeshThreshold?: number;
    partialMeshDegree?: number;
  } = {}
) {
  const uiClient = world.createClient();
  const netClient = world.createClient({ latency: options.latency ?? 10 });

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
    clock: world.clock.api(),
    broadcasterOnlyWs: options.broadcasterOnlyWs,
    partialMeshThreshold: options.partialMeshThreshold,
    partialMeshDegree: options.partialMeshDegree,
  });

  const redirectUri = `${baseUrl}/cb`;
  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      base_url: baseUrl,
      scope: 'profile rooms',
    }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };
  await sdk.exchangeAuthCode({ code, redirectUri });

  return { uiClient, netClient, sdk };
}

describe('Phase 6 scalability: broadcaster-only WS, partial mesh & relay fallback', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('Broadcaster-only WS mode: non-broadcasters detach server WS, play over WebRTC, and auto-reconnect on broadcaster drop', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://bconly-game.example';

    const alice = await createSdkPlayer(
      world,
      address,
      baseUrl,
      'bconly-alice',
      'Alice',
      { latency: 10, broadcasterOnlyWs: true }
    );
    const bob = await createSdkPlayer(
      world,
      address,
      baseUrl,
      'bconly-bob',
      'Bob',
      { latency: 15, broadcasterOnlyWs: true }
    );
    const cathy = await createSdkPlayer(
      world,
      address,
      baseUrl,
      'bconly-cathy',
      'Cathy',
      { latency: 20, broadcasterOnlyWs: true }
    );

    const created = await alice.sdk.createRoom({
      name: 'Broadcaster-Only WS Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });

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

    // Broadcaster Alice keeps her server WS connected; Bob and Cathy detached theirs!
    expect(aliceRoom.isBroadcaster).toBe(true);
    expect(aliceRoom.isServerWsConnected).toBe(true);
    expect(bobRoom.isServerWsConnected).toBe(false);
    expect(cathyRoom.isServerWsConnected).toBe(false);

    // Detached peers continue mutating ordered and eventual state over WebRTC.
    await bobState.ordered.phase.set('playing');
    await cathyState.ordered.turn.set(1);
    await bobState.votes.at('map_1').add(1);
    await cathyState.votes.at('map_1').add(1);
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceState.flush(),
      bobState.flush(),
      cathyState.flush(),
    ]);

    expect(aliceState.phase.get()).toBe('playing');
    expect(bobState.turn.get()).toBe(1);
    expect(cathyState.votes.get()).toEqual({ map_1: 2 });

    // Broadcaster Alice drops -> detached Bob and Cathy detect WebRTC close,
    // automatically reconnect WS to server, and elect a new broadcaster at epoch >= 2!
    const bobReelected = new Promise<void>((resolve) => {
      bobRoom.onBroadcasterChange((_bc, epoch) => {
        if (epoch >= 2) resolve();
      });
    });
    const cathyReelected = new Promise<void>((resolve) => {
      cathyRoom.onBroadcasterChange((_bc, epoch) => {
        if (epoch >= 2) resolve();
      });
    });

    await aliceRoom.leave();
    await Promise.all([bobReelected, cathyReelected]);

    expect(bobRoom.epoch).toBe(2);
    expect(cathyRoom.epoch).toBe(2);
    expect(bobRoom.isBroadcaster || cathyRoom.isBroadcaster).toBe(true);
    expect(bobRoom.broadcasterClientId).toBe(cathyRoom.broadcasterClientId);

    // Subsequent ordered mutation commits cleanly under the newly elected broadcaster!
    await cathyState.ordered.turn.set(2);
    await clock.advanceUntilIdle();
    await Promise.all([bobState.flush(), cathyState.flush()]);

    expect(bobState.turn.get()).toBe(2);
    expect(cathyState.turn.get()).toBe(2);

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('Partial mesh (k-connected overlay): 8 peers maintain bounded degree and converge across multi-hop signed forwarding', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: {
        maxCreatedUsersPerIPPerHour: 20,
      },
    });
    const address = await server.listen();
    const baseUrl = 'https://partial-mesh.example';

    const aliases = [
      'Alice',
      'Bob',
      'Cathy',
      'Donald',
      'Alice',
      'Bob',
      'Cathy',
      'Donald',
    ];
    const players = [];
    for (let i = 0; i < 8; i++) {
      players.push(
        await createSdkPlayer(
          world,
          address,
          baseUrl,
          `pmesh-user-${i}`,
          aliases[i],
          {
            latency: 10 + i * 2,
            partialMeshThreshold: 4,
            partialMeshDegree: 3,
          }
        )
      );
    }

    const created = await players[0].sdk.createRoom({
      name: '8-Peer Partial Mesh',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const rooms = [];
    const states = [];
    for (const player of players) {
      const room = await player.sdk.joinRoom({ roomId: created.id });
      const state = room.defineState(gameDefaults);
      rooms.push(room);
      states.push(state);
    }

    await clock.advanceUntilIdle();
    await Promise.all(rooms.map((r) => r.waitForMesh()));
    await Promise.all(states.map((s) => s.ready));

    // Verify true partial mesh: every peer has >= 3 and strictly < 7 direct WebRTC connections!
    for (const room of rooms) {
      const directCount = room.mesh.getDirectPeerIds().length;
      expect(directCount).toBeGreaterThanOrEqual(3);
      expect(directCount).toBeLessThan(7);
    }

    // Pick a peer that is NOT directly connected to the broadcaster (multi-hop ordered proposal!).
    const broadcasterId = rooms[0].clientId;
    const remotePeerIdx = rooms.findIndex(
      (r, idx) =>
        idx > 0 && !r.mesh.getDirectPeerIds().includes(broadcasterId)
    );
    expect(remotePeerIdx).toBeGreaterThan(0);

    // Multi-hop ordered mutations, eventual assignment, and additive votes from across the overlay.
    await states[remotePeerIdx].ordered.phase.set('playing');
    await states[remotePeerIdx].ordered.turn.set(7);
    await states[0].motd.set('first-partial');
    await clock.advanceBy(50);
    await states[remotePeerIdx].motd.set('multi-hop-lww-wins');
    await Promise.all(states.map((s) => s.votes.at('arena').add(1)));

    await clock.advanceUntilIdle();
    await Promise.all(states.map((s) => s.flush()));

    // All 8 peers converge to 100% identical state with verified originator signatures!
    for (const state of states) {
      expect(state.phase.get()).toBe('playing');
      expect(state.turn.get()).toBe(7);
      expect(state.motd.get()).toBe('multi-hop-lww-wins');
      expect(state.votes.get()).toEqual({ arena: 8 });
    }

    await Promise.all(rooms.map((r) => r.leave()));
    await server.close();
  });

  test('WebSocket relay fallback: peers behind blocked WebRTC NAT still synchronize seamlessly via server relay', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://nat-relay.example';

    const alice = await createSdkPlayer(
      world,
      address,
      baseUrl,
      'relay-alice',
      'Alice',
      { latency: 20 }
    );
    const bob = await createSdkPlayer(
      world,
      address,
      baseUrl,
      'relay-bob',
      'Bob',
      { latency: 30 }
    );

    // Block direct WebRTC between Alice and Bob to simulate restrictive symmetric NAT.
    world.blockWebRTC(alice.netClient, bob.netClient, true);

    const created = await alice.sdk.createRoom({
      name: 'NAT Relay Room',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const aliceState = aliceRoom.defineState(gameDefaults);
    const bobState = bobRoom.defineState(gameDefaults);
    await Promise.all([aliceState.ready, bobState.ready]);

    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    // Confirm both peers fell back to server WebSocket relay!
    expect(aliceRoom.mesh.isPeerRelayed(bobRoom.clientId)).toBe(true);
    expect(bobRoom.mesh.isPeerRelayed(aliceRoom.clientId)).toBe(true);

    // Ordered and eventual state all work seamlessly over relay.
    await bobState.ordered.phase.set('playing');
    await aliceState.ordered.turn.set(3);
    await bobState.motd.set('relayed-over-ws');
    await aliceState.votes.at('co-op').add(1);
    await bobState.votes.at('co-op').add(2);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    expect(aliceState.phase.get()).toBe('playing');
    expect(bobState.turn.get()).toBe(3);
    expect(aliceState.motd.get()).toBe('relayed-over-ws');
    expect(aliceState.votes.get()).toEqual({ 'co-op': 3 });
    expect(bobState.votes.get()).toEqual({ 'co-op': 3 });

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });
});
