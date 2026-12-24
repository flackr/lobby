import { beforeAll, describe, expect, test } from '@jest/globals';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  RTCPeerConnectionConstructor,
  RTCPeerConnectionInterface,
  WakeLockLike,
  WakeLockSentinelLike,
  WebSocketInterface,
} from '../../src/common/interfaces.ts';
import { LobbyClient } from '../../src/library/index.ts';
import { MockClock } from '../mock/clock.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

class MockWakeLock implements WakeLockLike {
  requestCount = 0;
  releaseCount = 0;
  activeSentinel: (WakeLockSentinelLike & { triggerOsRelease: () => void }) | null =
    null;

  async request(): Promise<WakeLockSentinelLike> {
    this.requestCount += 1;
    let released = false;
    const listeners = new Set<() => void>();
    const sentinel: WakeLockSentinelLike & { triggerOsRelease: () => void } = {
      get released() {
        return released;
      },
      release: async () => {
        if (released) return;
        released = true;
        this.releaseCount += 1;
        if (this.activeSentinel === sentinel) {
          this.activeSentinel = null;
        }
        for (const l of listeners) l();
      },
      addEventListener: (type, listener) => {
        if (type === 'release') listeners.add(listener);
      },
      triggerOsRelease: () => {
        if (released) return;
        released = true;
        if (this.activeSentinel === sentinel) {
          this.activeSentinel = null;
        }
        for (const l of listeners) l();
      },
    };
    this.activeSentinel = sentinel;
    return sentinel;
  }
}

async function createPlayer(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    keepAwake?: boolean;
    wakeLock?: WakeLockLike;
    isDocumentHidden?: () => boolean;
    onVisibilityChange?: (cb: () => void) => () => void;
    wsKeepaliveIntervalMs?: number;
    meshDisconnectedGraceMs?: number;
    reconnectBaseDelayMs?: number;
    maxReconnectAttempts?: number;
    reconnectStepTimeoutMs?: number;
    clock?: MockClock;
    wrapPC?: (Base: RTCPeerConnectionConstructor) => RTCPeerConnectionConstructor;
    wrapWS?: (
      Base: new (url: string, protocols?: string | string[]) => WebSocketInterface
    ) => new (url: string, protocols?: string | string[]) => WebSocketInterface;
  } = {}
) {
  const uiClient = world.createClient({ latency: 10 });
  const netClient = world.createClient({ latency: 10 });
  const keys = await generateUserKeyPair();

  const form = new FormData();
  form.set('username', username);
  form.set('password', 'pw123456');
  form.set('alias', alias);
  form.set('algorithm', keys.algorithm);
  form.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  form.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));

  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: form,
  });
  expect(regResp.status).toBe(200);

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: options.wrapWS
      ? options.wrapWS(netClient.WebSocket)
      : netClient.WebSocket,
    RTCPeerConnection: options.wrapPC
      ? options.wrapPC(netClient.RTCPeerConnection)
      : netClient.RTCPeerConnection,
    clock: (options.clock ?? world.clock).api(),
    keepAwake: options.keepAwake,
    wakeLock: options.wakeLock,
    isDocumentHidden: options.isDocumentHidden,
    onVisibilityChange: options.onVisibilityChange,
    wsKeepaliveIntervalMs: options.wsKeepaliveIntervalMs ?? 0,
    meshDisconnectedGraceMs: options.meshDisconnectedGraceMs,
    reconnectBaseDelayMs: options.reconnectBaseDelayMs ?? 100,
    maxReconnectAttempts: options.maxReconnectAttempts ?? 4,
    reconnectStepTimeoutMs: options.reconnectStepTimeoutMs ?? 500,
    autoStatsReporting: false,
  });

  const redirectUri = `${baseUrl}/cb`;
  const authReq = await sdk.buildAuthorizeUrl({
    redirectUri,
    scopes: ['profile', 'rooms'],
  });
  const params = new URL(
    authReq.url.replace('/#authorize?', '/authorize?')
  ).searchParams;
  const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      scope: 'profile rooms',
      state: authReq.state,
      code_challenge: params.get('code_challenge'),
      code_challenge_method: 'S256',
    }),
  });
  expect(approveResp.status).toBe(200);
  const { code } = (await approveResp.json()) as { code: string };
  await sdk.exchangeAuthCode({
    code,
    redirectUri,
    codeVerifier: authReq.codeVerifier,
  });

  return { uiClient, netClient, sdk };
}

describe('Connection stability, wake-up recovery, and opt-out Screen Wake Lock', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  });

  test('acquires Screen Wake Lock by default, re-acquires on visibility restore, releases on leave, and supports opt-out', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
    });
    const address = await server.listen();
    const baseUrl = 'https://wakelock.example.com';

    let hidden = false;
    const visListeners = new Set<() => void>();
    const onVisibilityChange = (cb: () => void) => {
      visListeners.add(cb);
      return () => visListeners.delete(cb);
    };
    const setHidden = (next: boolean) => {
      hidden = next;
      for (const l of visListeners) l();
    };

    const wakeLockDefault = new MockWakeLock();
    const wakeLockOptOut = new MockWakeLock();

    try {
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'wl_u1',
        'alice',
        {
          wakeLock: wakeLockDefault,
          isDocumentHidden: () => hidden,
          onVisibilityChange,
        }
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'wl_u2',
        'bob',
        {
          keepAwake: false,
          wakeLock: wakeLockOptOut,
        }
      );

      const created = await p1.sdk.createRoom({
        name: 'WakeLock Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });

      // Default keepAwake=true acquires wake lock on join.
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      await world.clock.advanceBy(20);
      expect(room1.keepAwake).toBe(true);
      expect(wakeLockDefault.requestCount).toBe(1);
      expect(wakeLockDefault.activeSentinel).not.toBeNull();

      // Simulate browser releasing wake lock when tab hides, then returning to foreground.
      setHidden(true);
      wakeLockDefault.activeSentinel?.triggerOsRelease();
      expect(wakeLockDefault.activeSentinel).toBeNull();

      setHidden(false);
      await world.clock.advanceBy(20);
      expect(wakeLockDefault.requestCount).toBe(2);
      expect(wakeLockDefault.activeSentinel).not.toBeNull();

      // Dynamic opt-out releases wake lock immediately.
      room1.setKeepAwake(false);
      await world.clock.advanceBy(20);
      expect(room1.keepAwake).toBe(false);
      expect(wakeLockDefault.activeSentinel).toBeNull();
      expect(wakeLockDefault.releaseCount).toBe(1);

      // Re-enabling re-acquires, and leaving releases cleanly.
      room1.setKeepAwake(true);
      await world.clock.advanceBy(20);
      expect(wakeLockDefault.requestCount).toBe(3);
      expect(wakeLockDefault.activeSentinel).not.toBeNull();

      // Client configured with keepAwake: false never requests wake lock.
      const room2 = await p2.sdk.joinRoom({ code: created.code });
      await world.clock.advanceBy(20);
      expect(room2.keepAwake).toBe(false);
      expect(wakeLockOptOut.requestCount).toBe(0);

      // Per-room override can opt out even on a default keepAwake=true client.
      const created2 = await p1.sdk.createRoom({
        name: 'Doc Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const wakeCountBeforeDoc = wakeLockDefault.requestCount;
      const docRoom = await p1.sdk.joinRoom({
        roomId: created2.id,
        keepAwake: false,
      });
      await world.clock.advanceBy(20);
      expect(docRoom.keepAwake).toBe(false);
      expect(wakeLockDefault.requestCount).toBe(wakeCountBeforeDoc);

      await docRoom.leave();
      await room2.leave();
      await room1.leave();
      await world.clock.advanceBy(20);
      expect(wakeLockDefault.activeSentinel).toBeNull();
    } finally {
      await server.close();
    }
  });

  test('survives transient WebRTC iceConnectionState=disconnected within grace period without tearing down', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const baseUrl = 'https://grace.example.com';

    let bobIceOverride: string | null = null;
    let bobPc: RTCPeerConnectionInterface | null = null;
    const bobIceListeners = new Set<() => void>();

    const wrapBobPC = (
      Base: RTCPeerConnectionConstructor
    ): RTCPeerConnectionConstructor => {
      return function WrappedPC(config?: RTCConfiguration) {
        const pc = new Base(config);
        bobPc = pc;
        const origAdd = pc.addEventListener.bind(pc);
        pc.addEventListener = ((type: string, listener: EventListener) => {
          if (type === 'iceconnectionstatechange') {
            bobIceListeners.add(() => listener(new Event(type)));
          }
          return origAdd(type as never, listener as never);
        }) as typeof pc.addEventListener;
        const origDesc = Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(pc),
          'iceConnectionState'
        );
        Object.defineProperty(pc, 'iceConnectionState', {
          get: () => bobIceOverride ?? origDesc?.get?.call(pc) ?? 'new',
          configurable: true,
        });
        return pc;
      } as unknown as RTCPeerConnectionConstructor;
    };

    const bobClock = new MockClock({ autoAdvance: false });
    try {
      const p1 = await createPlayer(world, address, baseUrl, 'gr_u1', 'alice');
      const p2 = await createPlayer(world, address, baseUrl, 'gr_u2', 'bob', {
        clock: bobClock,
        wrapPC: wrapBobPC,
        meshDisconnectedGraceMs: 4_000,
      });

      const created = await p1.sdk.createRoom({
        name: 'Grace Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const room2 = await p2.sdk.joinRoom({ code: created.code });
      await Promise.all([
        room2.waitForBroadcaster(),
        room1.mesh.waitForPeers([room2.clientId]),
      ]);

      let disconnects = 0;
      room2.mesh.onPeerDisconnected(() => {
        disconnects += 1;
      });

      // Transient ICE 'disconnected' blip for 2s (< 4s grace), then recovers to 'connected'.
      expect(bobPc).not.toBeNull();
      bobIceOverride = 'disconnected';
      for (const l of bobIceListeners) l();
      await bobClock.advanceBy(2_000);
      expect(disconnects).toBe(0);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);

      bobIceOverride = 'connected';
      for (const l of bobIceListeners) l();
      await bobClock.advanceBy(5_000);
      // Grace timer was cancelled on recovery -> still zero disconnects!
      expect(disconnects).toBe(0);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);

      // Sustained 'disconnected' past 4s grace DOES tear down cleanly.
      bobIceOverride = 'disconnected';
      for (const l of bobIceListeners) l();
      await bobClock.advanceBy(4_500);
      expect(disconnects).toBe(1);

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });

  test('automatically reconnects when waking from sleep after exhausting attempts, and probes half-open WS on wake', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
    });
    const address = await server.listen();
    const baseUrl = 'https://wake-recover.example.com';

    let hidden = false;
    const visListeners = new Set<() => void>();
    const onVisibilityChange = (cb: () => void) => {
      visListeners.add(cb);
      return () => visListeners.delete(cb);
    };
    const setHidden = (next: boolean) => {
      hidden = next;
      for (const l of visListeners) l();
    };

    let dropOutboundWs = false;
    let failWsConnect = false;
    let lastBobWs: WebSocketInterface | null = null;
    const wrapBobWS = (
      Base: new (url: string, protocols?: string | string[]) => WebSocketInterface
    ) => {
      return function WrappedWS(url: string, protocols?: string | string[]) {
        const ws = new Base(url, protocols);
        lastBobWs = ws;
        if (failWsConnect) {
          world.clock.api().setTimeout(() => {
            ws.close(1006, 'Simulated offline during sleep');
          }, 5);
        }
        const origSend = ws.send.bind(ws);
        ws.send = (data: string) => {
          if (dropOutboundWs) {
            return; // Simulate half-open dead TCP socket
          }
          origSend(data);
        };
        return ws;
      } as unknown as new (
        url: string,
        protocols?: string | string[]
      ) => WebSocketInterface;
    };

    const bobClock = new MockClock({ autoAdvance: false });
    try {
      const p1 = await createPlayer(world, address, baseUrl, 'wk_u1', 'alice');
      const p2 = await createPlayer(world, address, baseUrl, 'wk_u2', 'bob', {
        clock: bobClock,
        wrapWS: wrapBobWS,
        isDocumentHidden: () => hidden,
        onVisibilityChange,
        wsKeepaliveIntervalMs: 25_000,
        reconnectBaseDelayMs: 50,
        maxReconnectAttempts: 2,
        reconnectStepTimeoutMs: 2_000,
      });

      const created = await p1.sdk.createRoom({
        name: 'Wake Recovery Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const room2 = await p2.sdk.joinRoom({ code: created.code });
      await Promise.all([
        room2.waitForBroadcaster(),
        room1.mesh.waitForPeers([room2.clientId]),
      ]);

      const originalBobClientId = room2.clientId;
      const room1State = room1.defineState({ ping: 'init' });
      const room2State = room2.defineState({ ping: 'init' });

      // Scenario A: Phone sleeps, WS drops, reconnect attempts exhaust while offline -> 'disconnected'.
      setHidden(true);
      failWsConnect = true;
      lastBobWs?.close(1006, 'Sleep drop');
      // Advance Bob's manual clock across reconnect attempts & step timeouts.
      for (let i = 0; i < 6; i++) {
        await bobClock.advanceBy(500);
        await world.clock.advanceBy(50);
      }
      expect(room2.connectionStatus).toBe('disconnected');

      // Phone wakes up and network is back -> visibilitychange automatically reconnects on attempt 1!
      failWsConnect = false;
      const reconnectedA = new Promise<void>((resolve) => {
        const unsub = room2.onConnectionChange((ev) => {
          if (ev.status === 'connected') {
            unsub();
            resolve();
          }
        });
      });
      setHidden(false);
      await reconnectedA;
      expect(room2.connectionStatus).toBe('connected');
      expect(room2.isServerWsConnected).toBe(true);

      // Scenario B: Phone sleeps briefly leaving a zombie half-open WS (readyState=1, drops sends).
      setHidden(true);
      dropOutboundWs = true;
      // Wake up before the 25s keepalive interval -> immediate wake probe detects dead WS and recovers!
      let sawRecB = false;
      const reconnectedB = new Promise<void>((resolve) => {
        const unsub = room2.onConnectionChange((ev) => {
          if (ev.status === 'reconnecting') {
            sawRecB = true;
            dropOutboundWs = false;
          }
          if (sawRecB && ev.status === 'connected') {
            unsub();
            resolve();
          }
        });
      });
      setHidden(false);
      // Keepalive timeout is min(10_000, 25_000 / 2) = 10_000ms (much less than waiting 25s + 10s).
      await bobClock.advanceBy(10_500);
      await reconnectedB;
      await Promise.all([
        room2.waitForBroadcaster(),
        room1.mesh.waitForPeers([originalBobClientId]),
      ]);
      expect(sawRecB).toBe(true);
      expect(room2.connectionStatus).toBe('connected');
      // Server evicted Bob's stale half-open socket and preserved Bob's exact clientId.
      expect(room2.clientId).toBe(originalBobClientId);
      expect(room1.getPeers().map((p) => p.clientId)).toEqual([
        originalBobClientId,
      ]);

      // Verify end-to-end ordered state sync works across the recovered connection.
      await Promise.all([room1State.ready, room2State.ready]);
      await room2State.ordered.ping.set('after-wake');
      await world.clock.advanceUntilIdle();
      await Promise.all([room1State.flush(), room2State.flush()]);
      expect(room1State.ping.get()).toBe('after-wake');

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });
});
