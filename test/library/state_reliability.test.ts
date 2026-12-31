import { beforeAll, describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  RTCDataChannelInterface,
  RTCPeerConnectionConstructor,
  RTCPeerConnectionInterface,
} from '../../src/common/interfaces.ts';
import {
  LobbyClient,
  RoomDisconnectedError,
  StateConflictError,
  type RoomConnectionEvent,
} from '../../src/library/index.ts';
import { MockClock } from '../mock/clock.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

async function createAuthedSdk(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    latency?: number;
    timerClock?: MockClock;
    RTCPeerConnection?: RTCPeerConnectionConstructor;
    confirmationStallTimeoutMs?: number;
    eventualAckCoalesceMs?: number;
    maxReconnectAttempts?: number;
    reconnectBaseDelayMs?: number;
    reconnectMaxDelayMs?: number;
    reconnectStepTimeoutMs?: number;
    broadcasterOnlyWs?: boolean;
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
    RTCPeerConnection: options.RTCPeerConnection ?? netClient.RTCPeerConnection,
    clock: (options.timerClock ?? world.clock).api(),
    confirmationStallTimeoutMs: options.confirmationStallTimeoutMs ?? 0,
    eventualAckCoalesceMs: options.eventualAckCoalesceMs ?? 0,
    maxReconnectAttempts: options.maxReconnectAttempts ?? 4,
    reconnectBaseDelayMs: options.reconnectBaseDelayMs ?? 100,
    reconnectMaxDelayMs: options.reconnectMaxDelayMs ?? 200,
    reconnectStepTimeoutMs: options.reconnectStepTimeoutMs ?? 0,
    broadcasterOnlyWs: options.broadcasterOnlyWs ?? false,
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

  return { sdk, netClient };
}

/**
 * Wraps a MockClient's RTCPeerConnection constructor so a test can observe or
 * selectively drop outbound data-channel messages per PC generation.
 */
function createInterceptedRtcCtor(
  BasePC: RTCPeerConnectionConstructor,
  onSend: (label: string, raw: string, gen: number) => boolean
): RTCPeerConnectionConstructor {
  let pcGen = 0;

  return class InterceptedPC {
    #inner: RTCPeerConnectionInterface;
    constructor(config?: RTCConfiguration) {
      const gen = ++pcGen;
      const inner = new BasePC(config);
      this.#inner = inner;
      const wrapChannel = (dc: RTCDataChannelInterface) => {
        const origSend = dc.send.bind(dc);
        dc.send = (data: string) => {
          if (onSend(dc.label, data, gen)) {
            return;
          }
          origSend(data);
        };
      };
      const origCreateDC = inner.createDataChannel.bind(inner);
      inner.createDataChannel = (label, init) => {
        const dc = origCreateDC(label, init);
        wrapChannel(dc);
        return dc;
      };
      const origAddListener = inner.addEventListener.bind(inner);
      inner.addEventListener = (type, listener) => {
        if (type === 'datachannel') {
          origAddListener(type, (ev: unknown) => {
            const channel = (ev as { channel: RTCDataChannelInterface })
              .channel;
            wrapChannel(channel);
            listener(ev);
          });
          return;
        }
        origAddListener(type, listener);
      };
      return inner as unknown as InterceptedPC;
    }
    get inner() {
      return this.#inner;
    }
  } as unknown as RTCPeerConnectionConstructor;
}

describe('SharedState stall recovery, coalesced cumulative eventual acks, and guaranteed promise settlement', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('coalesces a burst of eventual writes (including mixed ok & conflict) into a single cumulative eventual.ack and preserves sequence anchoring across broadcaster handoff', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-coalesce.example';

    const aliceClient = world.createClient({ latency: 100 });
    const sentAcksFromAlice: Array<{
      upToSeq: number;
      rejected?: Array<{ opId: string; status: string; code?: string }>;
    }> = [];
    const aliceRtc = createInterceptedRtcCtor(
      aliceClient.RTCPeerConnection,
      (label, raw) => {
        if (label === 'eventual' && raw.includes('"kind":"eventual.ack"')) {
          sentAcksFromAlice.push(
            JSON.parse(raw) as {
              upToSeq: number;
              rejected?: Array<{
                opId: string;
                status: string;
                code?: string;
              }>;
            }
          );
        }
        return false;
      }
    );

    // Register Alice with a 25ms coalescing window on a manual timer clock.
    const aliceTimerClock = new MockClock();
    const aliceUi = world.createClient();
    const aliceKeys = await generateUserKeyPair();
    const aliceFd = new FormData();
    aliceFd.set('username', 'coal-alice');
    aliceFd.set('password', 'supersecret');
    aliceFd.set('alias', 'Alice');
    aliceFd.set('algorithm', aliceKeys.algorithm);
    aliceFd.set('publicKeyJwk', JSON.stringify(aliceKeys.publicKeyJwk));
    aliceFd.set('privateKeyJwk', JSON.stringify(aliceKeys.privateKeyJwk));
    expect(
      (await aliceUi.fetch(`${address}/api/register`, { method: 'POST', body: aliceFd })).status
    ).toBe(200);
    const aliceSdk = new LobbyClient({
      serverUrl: address,
      fetch: aliceClient.fetch.bind(aliceClient),
      WebSocket: aliceClient.WebSocket,
      RTCPeerConnection: aliceRtc,
      clock: aliceTimerClock.api(),
      eventualAckCoalesceMs: 25,
      confirmationStallTimeoutMs: 0,
    });
    const aliceAuth = await aliceUi.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: `${baseUrl}/cb`,
        base_url: baseUrl,
        scope: 'profile rooms',
      }),
    });
    const { code: aliceCode } = (await aliceAuth.json()) as { code: string };
    await aliceSdk.exchangeAuthCode({
      code: aliceCode,
      redirectUri: `${baseUrl}/cb`,
    });

    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'coal-bob',
      'Bob',
      { latency: 100 }
    );
    const cathy = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'coal-cathy',
      'Cathy',
      { latency: 10 }
    );

    const created = await aliceSdk.createRoom({
      name: 'Coalesce Ack Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await aliceSdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const cathyRoom = await cathy.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
      cathyRoom.waitForMesh(ids),
    ]);
    await Promise.all([
      aliceRoom.state.ready,
      bobRoom.state.ready,
      cathyRoom.state.ready,
    ]);

    // Initialize an object at seq=1, then Alice replaces it at seq=2 (still in flight to Bob!).
    await aliceRoom.state.ordered.at('round').set({ hole: 1, par: 3 });
    await clock.advanceUntilIdle();
    await Promise.all([
      aliceRoom.state.flush(),
      bobRoom.state.flush(),
      cathyRoom.state.flush(),
    ]);

    await aliceRoom.state.ordered.at('round').set({ hole: 2, par: 4 });
    expect(bobRoom.state.lastSeq).toBe(1);

    // Bob fires a burst of 20 eventual ops (19 valid + 1 stale child write on old `round`!).
    const validPromises: Promise<void>[] = [];
    for (let i = 1; i <= 10; i++) {
      validPromises.push(bobRoom.state.eventual.at('bag').at(`k${i}`).set(i));
    }
    const staleConflictPromise = bobRoom.state.eventual
      .at('round')
      .at('par')
      .set(99);
    for (let i = 11; i <= 19; i++) {
      validPromises.push(bobRoom.state.eventual.at('bag').at(`k${i}`).set(i));
    }

    // Deliver all 20 ops to Alice while her 25ms coalesce timer hasn't fired yet.
    await bobRoom.state.flush();
    await clock.advanceUntilIdle();
    await aliceRoom.state.flush();
    expect(sentAcksFromAlice.length).toBe(0);

    // Advance Alice's coalesce timer by 25ms -> emits ONE single cumulative ack for all 20 ops!
    await aliceTimerClock.advanceBy(25);
    await clock.advanceUntilIdle();

    await Promise.all(validPromises);
    await expect(staleConflictPromise).rejects.toThrow(StateConflictError);

    expect(sentAcksFromAlice.length).toBe(1);
    expect(sentAcksFromAlice[0].upToSeq).toBe(20);
    expect(sentAcksFromAlice[0].rejected).toHaveLength(1);
    expect(sentAcksFromAlice[0].rejected?.[0].code).toBe('ANCESTOR_MODIFIED');
    expect(aliceRoom.state.at('bag').at('k19').get()).toBe(19);
    expect(aliceRoom.state.at('round').get()).toEqual({ hole: 2, par: 4 });

    // Now Alice leaves so broadcaster fails over (to Bob or Cathy); verify new eventual ops
    // with higher evSeq (> 20) still settle cleanly with the newly elected broadcaster!
    await aliceRoom.leave();
    await clock.advanceUntilIdle();
    await bobRoom.state.eventual.at('bag').at('afterFailover').set(true);
    await cathyRoom.state.eventual.at('bag').at('fromCathy').set(true);
    await clock.advanceUntilIdle();
    await Promise.all([bobRoom.state.flush(), cathyRoom.state.flush()]);
    expect(cathyRoom.state.at('bag').at('afterFailover').get()).toBe(true);
    expect(bobRoom.state.at('bag').at('fromCathy').get()).toBe(true);

    await Promise.all([bobRoom.leave(), cathyRoom.leave()]);
    await server.close();
  });

  test('does NOT spam retries on the same reliable channel; detects a silently black-holed WebRTC link via stall timer, replaces it, and settles pending ops once', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-blackhole.example';

    const bobTimerClock = new MockClock();
    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'bh-alice',
      'Alice',
      { latency: 10 }
    );

    const bobNetClient = world.createClient({ latency: 10 });
    let blackholeGen1 = false;
    let gen1OrderedProposeSends = 0;
    let gen1EventualOpSends = 0;
    const BlackholePC = createInterceptedRtcCtor(
      bobNetClient.RTCPeerConnection,
      (label, raw, gen) => {
        if (gen === 1 && blackholeGen1) {
          if (label === 'ordered' && raw.includes('"kind":"ordered.propose"')) {
            gen1OrderedProposeSends += 1;
          }
          if (label === 'eventual' && raw.includes('"kind":"eventual.op"')) {
            gen1EventualOpSends += 1;
          }
          return true;
        }
        return false;
      }
    );

    const bobUi = world.createClient();
    const bobKeys = await generateUserKeyPair();
    const bobFd = new FormData();
    bobFd.set('username', 'bh-bob');
    bobFd.set('password', 'supersecret');
    bobFd.set('alias', 'Bob');
    bobFd.set('algorithm', bobKeys.algorithm);
    bobFd.set('publicKeyJwk', JSON.stringify(bobKeys.publicKeyJwk));
    bobFd.set('privateKeyJwk', JSON.stringify(bobKeys.privateKeyJwk));
    expect(
      (await bobUi.fetch(`${address}/api/register`, { method: 'POST', body: bobFd })).status
    ).toBe(200);
    const bobSdk = new LobbyClient({
      serverUrl: address,
      fetch: bobNetClient.fetch.bind(bobNetClient),
      WebSocket: bobNetClient.WebSocket,
      RTCPeerConnection: BlackholePC,
      clock: bobTimerClock.api(),
      confirmationStallTimeoutMs: 1_000,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 100,
      reconnectStepTimeoutMs: 1_000,
      broadcasterOnlyWs: true,
    });
    const bobAuth = await bobUi.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: `${baseUrl}/cb`,
        base_url: baseUrl,
        scope: 'profile rooms',
      }),
    });
    const { code } = (await bobAuth.json()) as { code: string };
    await bobSdk.exchangeAuthCode({ code, redirectUri: `${baseUrl}/cb` });

    const created = await alice.sdk.createRoom({
      name: 'Blackhole Mobile Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bobSdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([aliceRoom.waitForMesh(ids), bobRoom.waitForMesh(ids)]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    expect(bobRoom.isServerWsConnected).toBe(false);
    expect(bobRoom.connectionStatus).toBe('connected');

    const statusHistory: RoomConnectionEvent['status'][] = [];
    bobRoom.onConnectionChange((ev) => statusHistory.push(ev.status));

    // Silently black-hole Bob's existing WebRTC connection (no ICE failed event, readyState stays 'open').
    blackholeGen1 = true;

    let committingGuard = true;
    let orderedResolved = false;
    let eventualResolved = false;
    const commitShot = (async () => {
      try {
        await bobRoom.state.ordered.transaction((tx) => {
          tx.at('committedBalls').at(bobRoom.clientId).set({ x: 4, y: 2 });
          tx.at('scores').at(bobRoom.clientId).set(3);
          tx.at('match').set({ activeTurn: aliceRoom.clientId });
        });
        orderedResolved = true;
      } finally {
        committingGuard = false;
      }
    })();
    const eventualPutt = bobRoom.state.eventual
      .at('puttEvents')
      .at(bobRoom.clientId)
      .set({ power: 0.8 })
      .then(() => {
        eventualResolved = true;
      });

    await bobRoom.state.flush();
    await clock.advanceUntilIdle();
    expect(orderedResolved).toBe(false);
    expect(eventualResolved).toBe(false);
    expect(committingGuard).toBe(true);
    expect(gen1OrderedProposeSends).toBe(1);
    expect(gen1EventualOpSends).toBe(1);

    // At 900ms (< 1000ms stall timeout): STILL zero duplicate retries sent on gen-1!
    await bobTimerClock.advanceBy(900);
    await clock.advanceUntilIdle();
    expect(gen1OrderedProposeSends).toBe(1);
    expect(gen1EventualOpSends).toBe(1);
    expect(orderedResolved).toBe(false);

    // At 1000ms: stall timeout fires -> tears down dead gen-1 PC (without re-sending on gen-1),
    // re-opens WS, negotiates fresh gen-2 PC, flushes ONCE on gen-2, and settles BOTH promises!
    await bobTimerClock.advanceBy(100);
    await clock.advanceUntilIdle();
    await bobTimerClock.advanceBy(200);
    await clock.advanceUntilIdle();
    await Promise.all([commitShot, eventualPutt]);
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    expect(gen1OrderedProposeSends).toBe(1);
    expect(gen1EventualOpSends).toBe(1);
    expect(orderedResolved).toBe(true);
    expect(eventualResolved).toBe(true);
    expect(committingGuard).toBe(false);
    expect(statusHistory).toContain('reconnecting');
    expect(bobRoom.connectionStatus).toBe('connected');
    expect(aliceRoom.state.at('scores').at(bobRoom.clientId).get()).toBe(3);
    expect(aliceRoom.state.at('match').get()).toEqual({
      activeTurn: aliceRoom.clientId,
    });
    expect(aliceRoom.state.at('puttEvents').at(bobRoom.clientId).get()).toEqual(
      { power: 0.8 }
    );

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('deduplicates re-flushed ordered & eventual ops on reconnect, syncs persistedSeq watermark on peer ready, and recovers evicted replay cache (>500 ops)', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-reconn-dedup.example';

    const aliceClient = world.createClient({ latency: 10 });
    const bobClient = world.createClient({ latency: 10 });

    let dropOrderedEvents = false;
    let dropPersisted = false;
    let dropEventualAcks = false;
    const aliceRtc = createInterceptedRtcCtor(
      aliceClient.RTCPeerConnection,
      (label, raw) => {
        if (
          dropOrderedEvents &&
          label === 'ordered' &&
          raw.includes('"kind":"ordered.event"')
        ) {
          return true;
        }
        if (
          dropPersisted &&
          label === 'ordered' &&
          raw.includes('"kind":"ordered.persisted"')
        ) {
          return true;
        }
        if (
          dropEventualAcks &&
          label === 'eventual' &&
          raw.includes('"kind":"eventual.ack"')
        ) {
          return true;
        }
        return false;
      }
    );

    const registerAndAuth = async (
      username: string,
      alias: string,
      netClient: typeof aliceClient,
      rtcCtor: RTCPeerConnectionConstructor
    ) => {
      const ui = world.createClient();
      const keys = await generateUserKeyPair();
      const fd = new FormData();
      fd.set('username', username);
      fd.set('password', 'supersecret');
      fd.set('alias', alias);
      fd.set('algorithm', keys.algorithm);
      fd.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
      fd.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
      expect(
        (await ui.fetch(`${address}/api/register`, { method: 'POST', body: fd })).status
      ).toBe(200);
      const sdk = new LobbyClient({
        serverUrl: address,
        fetch: netClient.fetch.bind(netClient),
        WebSocket: netClient.WebSocket,
        RTCPeerConnection: rtcCtor,
        clock: world.clock.api(),
        confirmationStallTimeoutMs: 0,
        eventualAckCoalesceMs: 0,
        reconnectBaseDelayMs: 50,
        reconnectMaxDelayMs: 100,
      });
      const auth = await ui.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: `${baseUrl}/cb`,
          base_url: baseUrl,
          scope: 'profile rooms',
        }),
      });
      const { code } = (await auth.json()) as { code: string };
      await sdk.exchangeAuthCode({ code, redirectUri: `${baseUrl}/cb` });
      return sdk;
    };

    const aliceSdk = await registerAndAuth(
      'dedup-alice',
      'Alice',
      aliceClient,
      aliceRtc
    );
    const bobSdk = await registerAndAuth(
      'dedup-bob',
      'Bob',
      bobClient,
      bobClient.RTCPeerConnection
    );

    const created = await aliceSdk.createRoom({
      name: 'Dedup Persisted Room',
      visibility: 'public',
      persistenceMode: 'persisted',
      signingMode: 'none',
    });
    const aliceRoom = await aliceSdk.joinRoom({ roomId: created.id });
    const bobRoom = await bobSdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([aliceRoom.waitForMesh(ids), bobRoom.waitForMesh(ids)]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    await aliceRoom.state.ordered.at('score').set(0);
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    // 1. Alice commits Bob's add(+10), but ordered.event is dropped before WebRTC disconnects.
    //    On reconnect, Bob re-flushes once -> Alice deduplicates via opId (+10 ONCE!) and resolves!
    dropOrderedEvents = true;
    const p1 = bobRoom.state.ordered.at('score').add(10);
    await bobRoom.state.flush();
    await clock.advanceUntilIdle();
    await aliceRoom.state.flush();
    expect(aliceRoom.state.at('score').get()).toBe(10);

    dropOrderedEvents = false;
    const bobReconnected1 = new Promise<void>((resolve) => {
      const unsub = bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') {
          unsub();
          resolve();
        }
      });
    });
    const alicePeerReady1 = new Promise<void>((resolve) => {
      const unsub = aliceRoom.mesh.onPeerReady((peer) => {
        if (peer.clientId === bobRoom.clientId) {
          unsub();
          resolve();
        }
      });
    });
    world.dropWebRTC(bobClient, aliceClient, 'failed', 'data');
    await Promise.all([p1, bobReconnected1, alicePeerReady1]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);
    expect(aliceRoom.state.at('score').get()).toBe(10);
    expect(bobRoom.state.at('score').get()).toBe(10);

    // 2. Bob receives ordered.event for add(+5), but ordered.persisted is dropped before WebRTC disconnects.
    //    On reconnect, Alice sends current ordered.persisted on peer ready -> Bob resolves cleanly!
    dropPersisted = true;
    let p2Resolved = false;
    const p2 = bobRoom.state.ordered
      .at('score')
      .add(5)
      .then(() => {
        p2Resolved = true;
      });
    await bobRoom.state.flush();
    await clock.advanceUntilIdle();
    await aliceRoom.state.flush();
    await clock.advanceUntilIdle();
    await bobRoom.state.flush();
    expect(bobRoom.state.at('score').get()).toBe(15);
    expect(p2Resolved).toBe(false);

    dropPersisted = false;
    const bobReconnected2 = new Promise<void>((resolve) => {
      const unsub = bobRoom.onConnectionChange((ev) => {
        if (ev.status === 'connected') {
          unsub();
          resolve();
        }
      });
    });
    const alicePeerReady2 = new Promise<void>((resolve) => {
      const unsub = aliceRoom.mesh.onPeerReady((peer) => {
        if (peer.clientId === bobRoom.clientId) {
          unsub();
          resolve();
        }
      });
    });
    world.dropWebRTC(bobClient, aliceClient, 'failed', 'data');
    await Promise.all([p2, bobReconnected2, alicePeerReady2]);
    await clock.advanceUntilIdle();
    expect(p2Resolved).toBe(true);

    // 3. Alice applies Bob's eventual write, but eventual.ack is dropped before WebRTC disconnects.
    //    On reconnect, Bob re-flushes -> Alice hits processed cache & sends cumulative ack -> resolves!
    dropEventualAcks = true;
    let e1Resolved = false;
    const e1 = bobRoom.state.eventual
      .at('note')
      .set('dedup-eventual')
      .then(() => {
        e1Resolved = true;
      });
    await bobRoom.state.flush();
    await clock.advanceUntilIdle();
    await aliceRoom.state.flush();
    expect(aliceRoom.state.at('note').get()).toBe('dedup-eventual');
    expect(e1Resolved).toBe(false);

    dropEventualAcks = false;
    world.dropWebRTC(bobClient, aliceClient, 'failed', 'data');
    await clock.advanceUntilIdle();
    await e1;
    expect(e1Resolved).toBe(true);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);

    // 4. Evicted replay cache (>500 ops): even if Bob's committed opId was evicted from Alice's
    //    500-entry replay cache before Bob reconnected, Alice replies with snapshot + ordered.already_committed!
    let dropEvictAckOnGen1 = false;
    const aliceEvictClient = world.createClient({ latency: 5 });
    const bobEvictClient = world.createClient({ latency: 5 });
    const aliceEvictRtc = createInterceptedRtcCtor(
      aliceEvictClient.RTCPeerConnection,
      (_label, raw, gen) => {
        if (
          dropEvictAckOnGen1 &&
          gen === 1 &&
          raw.includes('"kind":"ordered.event"') &&
          raw.includes('evict-target')
        ) {
          return true;
        }
        return false;
      }
    );
    const aliceEvictSdk = await registerAndAuth(
      'evict-alice2',
      'Alice',
      aliceEvictClient,
      aliceEvictRtc
    );
    const bobEvictSdk = await registerAndAuth(
      'evict-bob2',
      'Bob',
      bobEvictClient,
      bobEvictClient.RTCPeerConnection
    );
    const evictRoomMeta = await aliceEvictSdk.createRoom({
      name: 'Evict Replay Cache Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
      signingMode: 'none',
    });
    const aliceEvictRoom = await aliceEvictSdk.joinRoom({
      roomId: evictRoomMeta.id,
    });
    const bobEvictRoom = await bobEvictSdk.joinRoom({
      roomId: evictRoomMeta.id,
    });
    const evictIds = [aliceEvictRoom.clientId, bobEvictRoom.clientId];
    await Promise.all([
      aliceEvictRoom.waitForMesh(evictIds),
      bobEvictRoom.waitForMesh(evictIds),
    ]);
    await Promise.all([aliceEvictRoom.state.ready, bobEvictRoom.state.ready]);

    dropEvictAckOnGen1 = true;
    let targetResolved = false;
    const targetPromise = bobEvictRoom.state.ordered
      .at('marker')
      .set('evict-target')
      .then(() => {
        targetResolved = true;
      });
    await bobEvictRoom.state.flush();
    await clock.advanceUntilIdle();
    await aliceEvictRoom.state.flush();
    expect(aliceEvictRoom.state.at('marker').get()).toBe('evict-target');
    expect(targetResolved).toBe(false);

    // Alice commits 505 more ordered ops, evicting Bob's op from #committedOrderedEvents (cap=500).
    const burst: Promise<void>[] = [];
    for (let i = 1; i <= 505; i++) {
      burst.push(aliceEvictRoom.state.ordered.at('tick').set(i));
    }
    await Promise.all(burst);
    await clock.advanceUntilIdle();

    // Now Bob's WebRTC drops and reconnects -> Bob flushes its pending proposal on gen-2 ->
    // Alice sees opId in #appliedOrderedOps (evicted from cache), sends snapshot + ordered.already_committed!
    world.dropWebRTC(bobEvictClient, aliceEvictClient, 'failed', 'data');
    await clock.advanceUntilIdle();
    await targetPromise;
    await bobEvictRoom.state.flush();

    expect(targetResolved).toBe(true);
    expect(bobEvictRoom.state.at('marker').get()).toBe('evict-target');
    expect(bobEvictRoom.state.at('tick').get()).toBe(505);

    await Promise.all([aliceEvictRoom.leave(), bobEvictRoom.leave()]);
    await server.close();
  });

  test('rejects pending and new ordered & eventual writes with RoomDisconnectedError on terminal disconnect or room.leave(), and recovers on reconnect()', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-disconnect.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'disc-alice',
      'Alice',
      { latency: 10 }
    );

    const bob2TimerClock = new MockClock();
    const bob2Net = world.createClient({ latency: 10 });
    let blockWs = false;
    let activeBobWs: InstanceType<typeof bob2Net.WebSocket> | null = null;
    const BaseWs = bob2Net.WebSocket;
    const BlockableWs = class {
      constructor(url: string, protocols?: string | string[]) {
        const ws = new BaseWs(url, protocols);
        activeBobWs = ws;
        if (blockWs) {
          world.clock.api().setTimeout(() => {
            ws.close(1006, 'Network offline');
          }, 1);
        }
        return ws as unknown as InstanceType<typeof BlockableWs>;
      }
    } as unknown as typeof bob2Net.WebSocket;

    const bob2Ui = world.createClient();
    const bob2Keys = await generateUserKeyPair();
    const bob2Fd = new FormData();
    bob2Fd.set('username', 'disc-bob2');
    bob2Fd.set('password', 'supersecret');
    bob2Fd.set('alias', 'Bob');
    bob2Fd.set('algorithm', bob2Keys.algorithm);
    bob2Fd.set('publicKeyJwk', JSON.stringify(bob2Keys.publicKeyJwk));
    bob2Fd.set('privateKeyJwk', JSON.stringify(bob2Keys.privateKeyJwk));
    expect(
      (await bob2Ui.fetch(`${address}/api/register`, { method: 'POST', body: bob2Fd })).status
    ).toBe(200);
    const bob2Sdk = new LobbyClient({
      serverUrl: address,
      fetch: bob2Net.fetch.bind(bob2Net),
      WebSocket: BlockableWs,
      RTCPeerConnection: bob2Net.RTCPeerConnection,
      clock: bob2TimerClock.api(),
      confirmationStallTimeoutMs: 1_000,
      maxReconnectAttempts: 2,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 100,
      reconnectStepTimeoutMs: 250,
    });
    const bob2Auth = await bob2Ui.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: `${baseUrl}/cb`,
        base_url: baseUrl,
        scope: 'profile rooms',
      }),
    });
    const { code: code2 } = (await bob2Auth.json()) as { code: string };
    await bob2Sdk.exchangeAuthCode({ code: code2, redirectUri: `${baseUrl}/cb` });

    const created2 = await alice.sdk.createRoom({
      name: 'Disconnect Room 2',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom2 = await alice.sdk.joinRoom({ roomId: created2.id });
    const bobRoom2 = await bob2Sdk.joinRoom({ roomId: created2.id });
    const ids2 = [aliceRoom2.clientId, bobRoom2.clientId];
    await Promise.all([aliceRoom2.waitForMesh(ids2), bobRoom2.waitForMesh(ids2)]);
    await Promise.all([aliceRoom2.state.ready, bobRoom2.state.ready]);

    const disconnectedPromise = new Promise<void>((resolve) => {
      bobRoom2.onConnectionChange((ev) => {
        if (ev.status === 'disconnected') resolve();
      });
    });

    // Cut Bob2 completely offline.
    blockWs = true;
    world.blockWebRTC(bob2Net, alice.netClient, true);
    world.dropWebRTC(bob2Net, alice.netClient, 'failed', 'data');
    activeBobWs?.close(1006, 'Network offline');
    await clock.advanceUntilIdle();

    // Submit ordered & eventual writes while Bob2 is reconnecting!
    let finallyRan = false;
    const orderedResult = (async () => {
      try {
        await bobRoom2.state.ordered.at('turn').set('bob2');
        return 'resolved';
      } catch (err) {
        return err;
      } finally {
        finallyRan = true;
      }
    })();
    const eventualResult = bobRoom2.state.eventual
      .at('chat')
      .set('offline-msg')
      .then(
        () => 'resolved',
        (err) => err
      );

    // Exhaust Bob2's reconnect attempts.
    for (let i = 0; i < 10; i++) {
      await bob2TimerClock.advanceBy(200);
      await clock.advanceUntilIdle();
    }
    await disconnectedPromise;
    expect(bobRoom2.connectionStatus).toBe('disconnected');

    // Both in-flight promises MUST have settled with RoomDisconnectedError and run finally!
    const ordErr = await orderedResult;
    const evErr = await eventualResult;
    expect(finallyRan).toBe(true);
    expect(ordErr).toBeInstanceOf(RoomDisconnectedError);
    expect((ordErr as RoomDisconnectedError).code).toBe('ROOM_DISCONNECTED');
    expect(evErr).toBeInstanceOf(RoomDisconnectedError);
    expect((evErr as RoomDisconnectedError).code).toBe('ROOM_DISCONNECTED');

    // New writes while 'disconnected' MUST reject immediately without mutating local state!
    await expect(
      bobRoom2.state.ordered.at('turn').set('while-disconnected')
    ).rejects.toThrow(RoomDisconnectedError);
    await expect(
      bobRoom2.state.ordered.transaction((tx) => {
        tx.at('turn').set('tx-while-disconnected');
      })
    ).rejects.toThrow(RoomDisconnectedError);
    await expect(
      bobRoom2.state.eventual.at('neverApplied').set('nope')
    ).rejects.toThrow(RoomDisconnectedError);
    expect(bobRoom2.state.at('neverApplied').get()).toBeUndefined();

    // Heal Bob2's network and manually call reconnect() -> writes work again!
    blockWs = false;
    world.blockWebRTC(bob2Net, alice.netClient, false);
    await bobRoom2.reconnect();
    await clock.advanceUntilIdle();
    expect(bobRoom2.connectionStatus).toBe('connected');

    await bobRoom2.state.ordered.at('turn').set('recovered');
    await bobRoom2.state.eventual.at('note').set('back-online');
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom2.state.flush(), bobRoom2.state.flush()]);
    expect(aliceRoom2.state.at('turn').get()).toBe('recovered');
    expect(aliceRoom2.state.at('note').get()).toBe('back-online');

    // Calling room.leave() while a write is in flight rejects with RoomDisconnectedError ('ROOM_LEFT')!
    blockWs = true;
    world.blockWebRTC(bob2Net, alice.netClient, true);
    world.dropWebRTC(bob2Net, alice.netClient, 'failed', 'data');
    activeBobWs?.close(1006, 'Network offline');
    await clock.advanceUntilIdle();
    const inFlightBeforeLeave = bobRoom2.state.ordered
      .at('turn')
      .set('leaving')
      .then(
        () => 'resolved',
        (err) => err
      );
    await bobRoom2.state.flush();
    await bobRoom2.leave();
    const leaveErr = await inFlightBeforeLeave;
    expect(leaveErr).toBeInstanceOf(RoomDisconnectedError);
    expect((leaveErr as RoomDisconnectedError).code).toBe('ROOM_LEFT');

    await aliceRoom2.leave();
    await server.close();
  });
});
