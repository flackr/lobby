import { beforeAll, describe, expect, test } from '@jest/globals';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  RTCPeerConnectionConstructor,
  RTCPeerConnectionInterface,
  WebSocketInterface,
} from '../../src/common/interfaces.ts';
import { LobbyClient } from '../../src/library/index.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

function createGatedRTCPeerConnection(
  BasePC: RTCPeerConnectionConstructor,
  gate: {
    released: boolean;
    pending: Array<() => void>;
    instances: RTCPeerConnectionInterface[];
  }
): RTCPeerConnectionConstructor {
  return function GatedPC(config?: RTCConfiguration) {
    const pc = new BasePC(config);
    gate.instances.push(pc);

    const origSetRemote = pc.setRemoteDescription.bind(pc);
    pc.setRemoteDescription = async (desc: RTCSessionDescriptionInit) => {
      if (!gate.released) {
        await new Promise<void>((resolve) => {
          gate.pending.push(resolve);
        });
      }
      return origSetRemote(desc);
    };

    return pc;
  } as unknown as RTCPeerConnectionConstructor;
}

function releaseGate(gate: {
  released: boolean;
  pending: Array<() => void>;
}): void {
  gate.released = true;
  const callbacks = gate.pending.splice(0);
  for (const cb of callbacks) {
    cb();
  }
}

async function createPlayer(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: {
    broadcasterOnlyWs?: boolean;
    meshRelayUpgradeRetryDelaysMs?: number[];
    pcGate?: {
      released: boolean;
      pending: Array<() => void>;
      instances: RTCPeerConnectionInterface[];
    };
    onWsSend?: (parsed: Record<string, unknown>) => void;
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

  const BaseWS = netClient.WebSocket;
  const WebSocketCtor = options.onWsSend
    ? (function WrappedWS(url: string, protocols?: string | string[]) {
        const ws = new BaseWS(url, protocols);
        const origSend = ws.send.bind(ws);
        ws.send = (data: string) => {
          try {
            options.onWsSend?.(JSON.parse(data) as Record<string, unknown>);
          } catch {
            // Ignore non-JSON frames.
          }
          origSend(data);
        };
        return ws;
      } as unknown as new (
        url: string,
        protocols?: string | string[]
      ) => WebSocketInterface)
    : BaseWS;

  const RTCPeerConnectionCtor = options.pcGate
    ? createGatedRTCPeerConnection(netClient.RTCPeerConnection, options.pcGate)
    : netClient.RTCPeerConnection;

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: netClient.fetch.bind(netClient),
    WebSocket: WebSocketCtor,
    RTCPeerConnection: RTCPeerConnectionCtor,
    clock: world.clock.api(),
    broadcasterOnlyWs: options.broadcasterOnlyWs,
    meshRelayUpgradeRetryDelaysMs: options.meshRelayUpgradeRetryDelaysMs,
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

describe('Eager WS relay with seamless WebRTC P2P upgrade (RELAY_BEFORE_P2P)', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  });

  test('routes messages immediately over WS relay then upgrades seamlessly to direct P2P', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      relayBeforeP2p: true,
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://eager-upgrade.example.com';

    const gate = {
      released: false,
      pending: [] as Array<() => void>,
      instances: [] as RTCPeerConnectionInterface[],
    };
    let relaySendCount = 0;
    const onWsSend = (msg: Record<string, unknown>) => {
      if (msg.type === 'signal.relay') {
        relaySendCount += 1;
      }
    };

    try {
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_u1',
        'alice',
        { pcGate: gate, onWsSend }
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_u2',
        'bob',
        { pcGate: gate, onWsSend }
      );

      const created = await p1.sdk.createRoom({
        name: 'Eager Upgrade Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const state1 = room1.defineState({ score: 0, note: 'init' });
      await state1.ordered.score.set(1);

      let room1ReadyCount = 0;
      let room1UpgradeCount = 0;
      room1.mesh.onPeerReady(() => {
        room1ReadyCount += 1;
      });
      let resolveRoom1Upgraded!: () => void;
      const room1Upgraded = new Promise<void>((r) => {
        resolveRoom1Upgraded = r;
      });
      room1.mesh.onPeerUpgraded(() => {
        room1UpgradeCount += 1;
        resolveRoom1Upgraded();
      });

      const receivedOn1: unknown[] = [];
      room1.mesh.onMessage((_from, ch, data) => {
        if (
          ch === 'ordered' &&
          data &&
          typeof data === 'object' &&
          'tag' in data
        ) {
          receivedOn1.push((data as { tag: string }).tag);
        }
      });

      const room2 = await p2.sdk.joinRoom({ code: created.code });
      const state2 = room2.defineState({ score: 0, note: 'init' });

      let room2UpgradeCount = 0;
      let resolveRoom2Upgraded!: () => void;
      const room2Upgraded = new Promise<void>((r) => {
        resolveRoom2Upgraded = r;
      });
      room2.mesh.onPeerUpgraded(() => {
        room2UpgradeCount += 1;
        resolveRoom2Upgraded();
      });
      const receivedOn2: unknown[] = [];
      room2.mesh.onMessage((_from, ch, data) => {
        if (
          ch === 'ordered' &&
          data &&
          typeof data === 'object' &&
          'tag' in data
        ) {
          receivedOn2.push((data as { tag: string }).tag);
        }
      });

      expect(room1.relayAllowed).toBe(true);
      expect(room1.eagerRelay).toBe(true);
      expect(room2.relayAllowed).toBe(true);
      expect(room2.eagerRelay).toBe(true);

      // Phase 1: WebRTC is still blocked by the gate, yet both peers are IMMEDIATELY ready via WS relay.
      await room2.waitForBroadcaster();
      await world.clock.advanceBy(100);

      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(true);
      expect(room1ReadyCount).toBe(1);
      expect(room1UpgradeCount).toBe(0);
      expect(room2UpgradeCount).toBe(0);

      // SharedState & raw mesh messages work immediately over WS relay.
      await state2.ready;
      expect(state2.ordered.score.get()).toBe(1);
      const noteViaRelay = new Promise<void>((resolve) => {
        const unsub = state1.eventual.note.on((node) => {
          if (node.get() === 'via-relay') {
            unsub();
            resolve();
          }
        });
      });
      await state2.ordered.score.set(2);
      await state2.eventual.note.set('via-relay');
      room1.mesh.sendTo(room2.clientId, 'ordered', { tag: 'm1-from-1' });
      room2.mesh.sendTo(room1.clientId, 'ordered', { tag: 'm1-from-2' });
      await noteViaRelay;
      await world.clock.advanceBy(100);

      expect(state1.ordered.score.get()).toBe(2);
      expect(state1.eventual.note.get()).toBe('via-relay');
      expect(receivedOn1).toEqual(['m1-from-2']);
      expect(receivedOn2).toEqual(['m1-from-1']);
      expect(relaySendCount).toBeGreaterThan(0);
      expect(room1.mesh.consumeP2pTrafficDelta().messages).toBe(0);
      expect(room2.mesh.consumeP2pTrafficDelta().messages).toBe(0);

      // Phase 2: Allow WebRTC signaling & ICE to complete -> seamless upgrade to direct P2P.
      releaseGate(gate);
      await Promise.all([room1Upgraded, room2Upgraded]);
      await world.clock.advanceBy(100);

      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(false);
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(false);
      // onPeerReady must NOT fire a duplicate event on upgrade.
      expect(room1ReadyCount).toBe(1);
      expect(room1UpgradeCount).toBe(1);
      expect(room2UpgradeCount).toBe(1);

      const relayCountAfterUpgrade = relaySendCount;
      // Clear any ping traffic sent on upgrade before measuring post-upgrade traffic.
      room1.mesh.consumeP2pTrafficDelta();
      room2.mesh.consumeP2pTrafficDelta();

      const noteViaP2p = new Promise<void>((resolve) => {
        const unsub = state2.eventual.note.on((node) => {
          if (node.get() === 'via-p2p') {
            unsub();
            resolve();
          }
        });
      });
      room1.mesh.sendTo(room2.clientId, 'ordered', { tag: 'm2-from-1' });
      room2.mesh.sendTo(room1.clientId, 'ordered', { tag: 'm2-from-2' });
      await state2.ordered.score.set(3);
      await state1.eventual.note.set('via-p2p');
      await noteViaP2p;
      await world.clock.advanceBy(150);

      expect(receivedOn1).toEqual(['m1-from-2', 'm2-from-2']);
      expect(receivedOn2).toEqual(['m1-from-1', 'm2-from-1']);
      expect(state1.ordered.score.get()).toBe(3);
      expect(state2.eventual.note.get()).toBe('via-p2p');
      // Zero additional WS relay frames after upgrade; traffic went over direct P2P!
      expect(relaySendCount).toBe(relayCountAfterUpgrade);
      expect(room1.mesh.consumeP2pTrafficDelta().messages).toBeGreaterThan(0);
      expect(room2.mesh.consumeP2pTrafficDelta().messages).toBeGreaterThan(0);

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });

  test('continues seamlessly on WS relay if background WebRTC fails', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      relayBeforeP2p: true,
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://eager-fail.example.com';

    try {
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_f1',
        'alice'
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_f2',
        'bob'
      );

      // Block direct WebRTC (symmetric NAT without TURN) before joining.
      world.blockWebRTC(p1.netClient, p2.netClient, true, 'all');

      const created = await p1.sdk.createRoom({
        name: 'Eager Fail Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const room2 = await p2.sdk.joinRoom({ code: created.code });

      let disconnects = 0;
      room1.mesh.onPeerDisconnected(() => {
        disconnects += 1;
      });
      room2.mesh.onPeerDisconnected(() => {
        disconnects += 1;
      });

      const receivedOn1: string[] = [];
      room1.mesh.onMessage((_from, ch, data) => {
        if (
          ch === 'ordered' &&
          data &&
          typeof data === 'object' &&
          'msg' in data
        ) {
          receivedOn1.push((data as { msg: string }).msg);
        }
      });

      await room2.waitForBroadcaster();
      room2.mesh.sendTo(room1.clientId, 'ordered', { msg: 'before-ice-fail' });
      await world.clock.advanceBy(300);

      // Background WebRTC has failed and closed, yet both peers remain seamlessly on WS relay.
      expect(disconnects).toBe(0);
      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(true);

      room2.mesh.sendTo(room1.clientId, 'ordered', { msg: 'after-ice-fail' });
      await world.clock.advanceBy(100);
      expect(receivedOn1).toEqual(['before-ice-fail', 'after-ice-fail']);

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });

  test('does not enable eager relay when origin policy is p2p_only', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      relayBeforeP2p: true,
    });
    const address = await server.listen();
    const baseUrl = 'https://eager-p2p-only.example.com';

    const gate = {
      released: false,
      pending: [] as Array<() => void>,
      instances: [] as RTCPeerConnectionInterface[],
    };
    let relaySendCount = 0;

    try {
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_p1',
        'alice',
        {
          pcGate: gate,
          onWsSend: (msg) => {
            if (msg.type === 'signal.relay') relaySendCount += 1;
          },
        }
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_p2',
        'bob',
        {
          pcGate: gate,
          onWsSend: (msg) => {
            if (msg.type === 'signal.relay') relaySendCount += 1;
          },
        }
      );

      const created = await p1.sdk.createRoom({
        name: 'P2P Only Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const room2 = await p2.sdk.joinRoom({ code: created.code });

      expect(room1.relayAllowed).toBe(false);
      expect(room1.eagerRelay).toBe(false);
      expect(room2.relayAllowed).toBe(false);
      expect(room2.eagerRelay).toBe(false);

      await world.clock.advanceBy(100);
      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(false);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(false);
      expect(relaySendCount).toBe(0);

      releaseGate(gate);
      await Promise.all([
        room2.waitForBroadcaster(),
        room1.mesh.waitForPeers([room2.clientId]),
      ]);

      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(false);
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(false);
      expect(relaySendCount).toBe(0);

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });

  test('defers broadcasterOnlyWs detach until eager-relayed peer upgrades to direct P2P', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      relayBeforeP2p: true,
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://eager-detach.example.com';

    const gate = {
      released: false,
      pending: [] as Array<() => void>,
      instances: [] as RTCPeerConnectionInterface[],
    };

    try {
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_d1',
        'alice',
        { pcGate: gate }
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_d2',
        'bob',
        { pcGate: gate, broadcasterOnlyWs: true }
      );

      const created = await p1.sdk.createRoom({
        name: 'Eager Detach Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const room2 = await p2.sdk.joinRoom({ code: created.code });

      let resolveRoom1Upgraded!: () => void;
      const room1Upgraded = new Promise<void>((r) => {
        resolveRoom1Upgraded = r;
      });
      room1.mesh.onPeerUpgraded(() => {
        resolveRoom1Upgraded();
      });

      let resolveRoom2Upgraded!: () => void;
      const room2Upgraded = new Promise<void>((r) => {
        resolveRoom2Upgraded = r;
      });
      room2.mesh.onPeerUpgraded(() => {
        resolveRoom2Upgraded();
      });

      await room2.waitForBroadcaster();
      await world.clock.advanceBy(100);

      // Still relayed -> must NOT detach server WS yet!
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(true);
      expect(room2.isServerWsConnected).toBe(true);

      // Release WebRTC -> upgrades to direct P2P -> deferred detach completes cleanly!
      releaseGate(gate);
      await Promise.all([room1Upgraded, room2Upgraded]);
      await world.clock.advanceBy(100);

      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(false);
      expect(room2.isServerWsConnected).toBe(false);

      // Direct P2P messaging still works after WS detach.
      const received: string[] = [];
      room1.mesh.onMessage((_from, ch, data) => {
        if (
          ch === 'ordered' &&
          data &&
          typeof data === 'object' &&
          'ok' in data
        ) {
          received.push((data as { ok: string }).ok);
        }
      });
      room2.mesh.sendTo(room1.clientId, 'ordered', { ok: 'post-detach-p2p' });
      await world.clock.advanceBy(100);
      expect(received).toEqual(['post-detach-p2p']);

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });

  test('automatically retries direct WebRTC upgrade from WS relay after transient failure and supports retryRelayedUpgrades()', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      relayBeforeP2p: true,
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://eager-retry.example.com';

    try {
      // 1. Automatic backed-off retry succeeds when transient WebRTC block clears before retry #1.
      let offerCount = 0;
      let unblockOnSecondOffer: (() => void) | null = null;
      const onWsSend = (msg: Record<string, unknown>) => {
        if (msg.type === 'signal.offer') {
          offerCount += 1;
          if (offerCount === 2 && unblockOnSecondOffer) {
            unblockOnSecondOffer();
            unblockOnSecondOffer = null;
          }
        }
      };

      const retrySchedule = [5_000, 15_000, 30_000, 60_000, 120_000];
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_r1',
        'alice',
        { onWsSend, meshRelayUpgradeRetryDelaysMs: retrySchedule }
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_r2',
        'bob',
        { onWsSend, meshRelayUpgradeRetryDelaysMs: retrySchedule }
      );

      world.blockWebRTC(p1.netClient, p2.netClient, true, 'all');
      unblockOnSecondOffer = () => {
        world.blockWebRTC(p1.netClient, p2.netClient, false, 'all');
      };

      const created = await p1.sdk.createRoom({
        name: 'Retry Upgrade Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });

      let room1Upgrades = 0;
      let room2Upgrades = 0;
      let room1TransportChanges = 0;
      let resolveRoom1Upgraded!: () => void;
      const room1Upgraded = new Promise<void>((r) => {
        resolveRoom1Upgraded = r;
      });
      room1.mesh.onPeerUpgraded(() => {
        room1Upgrades += 1;
        resolveRoom1Upgraded();
      });
      room1.mesh.onPeerTransportChange(() => {
        room1TransportChanges += 1;
      });

      const room2 = await p2.sdk.joinRoom({ code: created.code });
      let resolveRoom2Upgraded!: () => void;
      const room2Upgraded = new Promise<void>((r) => {
        resolveRoom2Upgraded = r;
      });
      if (!room2.mesh.isPeerRelayed(room1.clientId)) {
        room2Upgrades = 1;
        resolveRoom2Upgraded();
      } else {
        room2.mesh.onPeerUpgraded(() => {
          room2Upgrades += 1;
          resolveRoom2Upgraded();
        });
      }

      await room2.waitForBroadcaster();
      await world.clock.advanceBy(6_000);
      await Promise.all([room1Upgraded, room2Upgraded]);
      await world.clock.advanceBy(100);

      // Initial offer failed, automatic 5s backoff retry fired (offerCount >= 2),
      // and both sides seamlessly upgraded from WS relay to direct P2P!
      expect(offerCount).toBeGreaterThanOrEqual(2);
      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(false);
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(false);
      expect(room1Upgrades).toBe(1);
      expect(room2Upgrades).toBe(1);
      expect(room1TransportChanges).toBeGreaterThanOrEqual(1);

      // Direct P2P messaging works after automatic upgrade.
      const received: string[] = [];
      room1.mesh.onMessage((_from, ch, data) => {
        if (ch === 'ordered' && data && typeof data === 'object' && 'v' in data) {
          received.push((data as { v: string }).v);
        }
      });
      room2.mesh.sendTo(room1.clientId, 'ordered', { v: 'upgraded-p2p' });
      await world.clock.advanceBy(100);
      expect(received).toEqual(['upgraded-p2p']);

      await room2.leave();
      await room1.leave();

      // 2. When all automatic retries exhaust while blocked, retryRelayedUpgrades()
      // (e.g. triggered on wake/online) resets backoff and upgrades cleanly!
      let exhaustedOfferCount = 0;
      const p3 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_r3',
        'cathy',
        {
          meshRelayUpgradeRetryDelaysMs: retrySchedule,
          onWsSend: (msg) => {
            if (msg.type === 'signal.offer') exhaustedOfferCount += 1;
          },
        }
      );
      const p4 = await createPlayer(
        world,
        address,
        baseUrl,
        'eager_r4',
        'donald',
        {
          meshRelayUpgradeRetryDelaysMs: retrySchedule,
          onWsSend: (msg) => {
            if (msg.type === 'signal.offer') exhaustedOfferCount += 1;
          },
        }
      );

      world.blockWebRTC(p3.netClient, p4.netClient, true, 'all');
      const created2 = await p3.sdk.createRoom({
        name: 'Exhausted Retry Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room3 = await p3.sdk.joinRoom({ roomId: created2.id });
      const room4 = await p4.sdk.joinRoom({ code: created2.code });

      await room4.waitForBroadcaster();
      await world.clock.advanceBy(300_000);

      // 1 initial offer + 5 automatic retries = 6 offers while blocked; still on WS relay.
      expect(exhaustedOfferCount).toBe(6);
      expect(room3.mesh.isPeerRelayed(room4.clientId)).toBe(true);
      expect(room4.mesh.isPeerRelayed(room3.clientId)).toBe(true);

      let resolveRoom3Upgraded!: () => void;
      const room3Upgraded = new Promise<void>((r) => {
        resolveRoom3Upgraded = r;
      });
      room3.mesh.onPeerUpgraded(() => resolveRoom3Upgraded());
      let resolveRoom4Upgraded!: () => void;
      const room4Upgraded = new Promise<void>((r) => {
        resolveRoom4Upgraded = r;
      });
      room4.mesh.onPeerUpgraded(() => resolveRoom4Upgraded());

      world.blockWebRTC(p3.netClient, p4.netClient, false, 'all');
      const initiated =
        room3.mesh.retryRelayedUpgrades() + room4.mesh.retryRelayedUpgrades();
      expect(initiated).toBe(1);
      await Promise.all([room3Upgraded, room4Upgraded]);
      await world.clock.advanceBy(100);

      expect(room3.mesh.isPeerReady(room4.clientId)).toBe(true);
      expect(room4.mesh.isPeerReady(room3.clientId)).toBe(true);
      expect(room3.mesh.isPeerRelayed(room4.clientId)).toBe(false);
      expect(room4.mesh.isPeerRelayed(room3.clientId)).toBe(false);

      await room4.leave();
      await room3.leave();
    } finally {
      await server.close();
    }
  });

  test('broadcaster initiates reconnectPeer and restores direct P2P when its mesh link drops', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'relayed',
      relayBeforeP2p: false,
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://broadcaster-reconnect.example.com';

    const p1Gate = {
      released: true,
      pending: [] as Array<() => void>,
      instances: [] as RTCPeerConnectionInterface[],
    };

    try {
      const p1 = await createPlayer(
        world,
        address,
        baseUrl,
        'bcast_rec1',
        'alice',
        { pcGate: p1Gate }
      );
      const p2 = await createPlayer(
        world,
        address,
        baseUrl,
        'bcast_rec2',
        'bob'
      );

      const created = await p1.sdk.createRoom({
        name: 'Broadcaster Reconnect Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const room1 = await p1.sdk.joinRoom({ roomId: created.id });
      const room2 = await p2.sdk.joinRoom({ code: created.code });

      await Promise.all([
        room2.waitForBroadcaster(),
        room1.mesh.waitForPeers([room2.clientId]),
      ]);
      await world.clock.advanceBy(200);

      expect(room1.isBroadcaster).toBe(true);
      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(false);
      expect(p1Gate.instances.length).toBeGreaterThanOrEqual(1);

      // Simulate a one-sided failure on the broadcaster's mesh RTCPeerConnection.
      const originalPc = p1Gate.instances[p1Gate.instances.length - 1] as unknown as {
        _setFailedInternal: () => void;
      };
      originalPc._setFailedInternal();

      await world.clock.advanceBy(500);
      await Promise.all([
        room1.mesh.waitForPeers([room2.clientId]),
        room2.mesh.waitForPeers([room1.clientId]),
      ]);

      // Broadcaster must have initiated reconnectPeer (creating a new PC) and restored P2P!
      expect(p1Gate.instances.length).toBeGreaterThanOrEqual(2);
      expect(room1.mesh.isPeerReady(room2.clientId)).toBe(true);
      expect(room2.mesh.isPeerReady(room1.clientId)).toBe(true);
      expect(room1.mesh.isPeerRelayed(room2.clientId)).toBe(false);
      expect(room2.mesh.isPeerRelayed(room1.clientId)).toBe(false);

      const received: string[] = [];
      room2.mesh.onMessage((_from, ch, data) => {
        if (ch === 'ordered' && data && typeof data === 'object' && 'v' in data) {
          received.push((data as { v: string }).v);
        }
      });
      room1.mesh.sendTo(room2.clientId, 'ordered', { v: 'after-bcast-reconnect' });
      await world.clock.advanceBy(100);
      expect(received).toEqual(['after-bcast-reconnect']);

      await room2.leave();
      await room1.leave();
    } finally {
      await server.close();
    }
  });

  test('forwards mesh WebRTC signaling through other peer DataChannels when server WS is detached or offline', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 50 },
    });
    const address = await server.listen();
    const baseUrl = 'https://peer-signal-forward.example.com';

    let serverSignalCount = 0;
    const countServerSignals = (msg: Record<string, unknown>) => {
      if (
        msg.type === 'signal.offer' ||
        msg.type === 'signal.answer' ||
        msg.type === 'signal.ice'
      ) {
        serverSignalCount += 1;
      }
    };

    let serverClosed = false;
    try {
      const alice = await createPlayer(
        world,
        address,
        baseUrl,
        'psf_alice',
        'alice',
        { broadcasterOnlyWs: true, onWsSend: countServerSignals }
      );
      const bob = await createPlayer(
        world,
        address,
        baseUrl,
        'psf_bob',
        'bob',
        { broadcasterOnlyWs: true, onWsSend: countServerSignals }
      );
      const cathy = await createPlayer(
        world,
        address,
        baseUrl,
        'psf_cathy',
        'cathy',
        { broadcasterOnlyWs: true, onWsSend: countServerSignals }
      );

      const created = await alice.sdk.createRoom({
        name: 'Peer Forward Signal Room',
        visibility: 'public',
        persistenceMode: 'p2p_only',
      });
      const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
      const [bobRoom, cathyRoom] = await Promise.all([
        bob.sdk.joinRoom({ code: created.code }),
        cathy.sdk.joinRoom({ code: created.code }),
      ]);

      const allIds = [aliceRoom.clientId, bobRoom.clientId, cathyRoom.clientId];
      await Promise.all([
        aliceRoom.waitForMesh(allIds),
        bobRoom.waitForMesh(allIds),
        cathyRoom.waitForMesh(allIds),
      ]);
      await world.clock.advanceBy(150);

      // Non-broadcasters detached their server WS once direct mesh was ready.
      expect(aliceRoom.isBroadcaster).toBe(true);
      expect(bobRoom.isServerWsConnected).toBe(false);
      expect(cathyRoom.isServerWsConnected).toBe(false);

      // Verify internal __meshSignal envelopes never leak to app message listeners.
      let leakedSignalMessages = 0;
      const checkLeak = (_from: string, _ch: string, data: unknown) => {
        if (data && typeof data === 'object' && '__meshSignal' in data) {
          leakedSignalMessages += 1;
        }
      };
      aliceRoom.mesh.onMessage(checkLeak);
      bobRoom.mesh.onMessage(checkLeak);
      cathyRoom.mesh.onMessage(checkLeak);

      // 1. Drop Bob <-> Cathy's direct DataChannel while both have detached WS.
      // Signaling must forward through Alice's DataChannels with ZERO server WS signals!
      const signalsBeforeBobCathy = serverSignalCount;
      const droppedBC = world.dropWebRTC(
        bob.netClient,
        cathy.netClient,
        'failed',
        'data'
      );
      expect(droppedBC).toBe(1);

      await world.clock.advanceBy(600);
      await Promise.all([
        bobRoom.mesh.waitForPeers([cathyRoom.clientId]),
        cathyRoom.mesh.waitForPeers([bobRoom.clientId]),
      ]);

      expect(serverSignalCount).toBe(signalsBeforeBobCathy);
      expect(bobRoom.mesh.isPeerReady(cathyRoom.clientId)).toBe(true);
      expect(cathyRoom.mesh.isPeerReady(bobRoom.clientId)).toBe(true);
      expect(bobRoom.mesh.isPeerRelayed(cathyRoom.clientId)).toBe(false);
      expect(leakedSignalMessages).toBe(0);

      const receivedOnCathy: string[] = [];
      cathyRoom.mesh.onMessage((_from, ch, data) => {
        if (ch === 'ordered' && data && typeof data === 'object' && 'v' in data) {
          receivedOnCathy.push((data as { v: string }).v);
        }
      });
      bobRoom.mesh.sendTo(cathyRoom.clientId, 'ordered', {
        v: 'reconnected-via-alice',
      });
      await world.clock.advanceBy(100);
      expect(receivedOnCathy).toEqual(['reconnected-via-alice']);

      // 2. Shut down the Lobby server completely, then drop Alice (broadcaster) <-> Bob.
      // Alice and Bob must heal their direct DataChannel by forwarding signals via Cathy!
      await server.close();
      serverClosed = true;
      await world.clock.advanceBy(100);
      expect(aliceRoom.isServerWsConnected).toBe(false);
      expect(bobRoom.isServerWsConnected).toBe(false);

      const droppedAB = world.dropWebRTC(
        alice.netClient,
        bob.netClient,
        'failed',
        'data'
      );
      expect(droppedAB).toBe(1);

      await world.clock.advanceBy(600);
      await Promise.all([
        aliceRoom.mesh.waitForPeers([bobRoom.clientId]),
        bobRoom.mesh.waitForPeers([aliceRoom.clientId]),
      ]);

      expect(aliceRoom.mesh.isPeerReady(bobRoom.clientId)).toBe(true);
      expect(bobRoom.mesh.isPeerReady(aliceRoom.clientId)).toBe(true);
      expect(leakedSignalMessages).toBe(0);

      const receivedOnAlice: string[] = [];
      aliceRoom.mesh.onMessage((_from, ch, data) => {
        if (ch === 'ordered' && data && typeof data === 'object' && 'v' in data) {
          receivedOnAlice.push((data as { v: string }).v);
        }
      });
      bobRoom.mesh.sendTo(aliceRoom.clientId, 'ordered', {
        v: 'healed-without-server',
      });
      await world.clock.advanceBy(100);
      expect(receivedOnAlice).toEqual(['healed-without-server']);

      await Promise.all([
        bobRoom.leave().catch(() => {}),
        cathyRoom.leave().catch(() => {}),
        aliceRoom.leave().catch(() => {}),
      ]);
    } finally {
      if (!serverClosed) {
        await server.close();
      }
    }
  });
});
