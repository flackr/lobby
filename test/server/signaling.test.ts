import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment, MockClient } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import {
  generateSigningKeyPair,
  signEnvelope,
} from '../../src/common/crypto.ts';
import type {
  RTCPeerConnectionInterface,
  WebSocketCloseEvent,
  WebSocketInterface,
} from '../../src/common/interfaces.ts';
import {
  PROTOCOL_VERSION,
  WS_CLOSE_FORBIDDEN,
  WS_CLOSE_UNAUTHORIZED,
  WS_CLOSE_UNSUPPORTED_VERSION,
  type BroadcasterAssignedPayload,
  type ErrorPayload,
  type EventsCommittedPayload,
  type PeerDirectoryEntry,
  type PongPayload,
  type RoomJoinedPayload,
  type SignalPayload,
  type SnapshotCommittedPayload,
  type WelcomePayload,
  type WireMessage,
} from '../../src/common/protocol.ts';
import type {
  AuthTokenResponse,
  RoomSummary,
  UserInfo,
} from '../../src/common/types.ts';

class TestWsClient {
  ws: WebSocketInterface;
  #queue: WireMessage[] = [];
  #waiters: ((msg: WireMessage) => void)[] = [];
  closed: Promise<WebSocketCloseEvent>;

  constructor(ws: WebSocketInterface) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data as string) as WireMessage;
      const waiter = this.#waiters.shift();
      if (waiter) {
        waiter(msg);
      } else {
        this.#queue.push(msg);
      }
    });
    this.closed = new Promise<WebSocketCloseEvent>((resolve) => {
      ws.addEventListener('close', (ev) => resolve(ev), { once: true });
    });
  }

  send<T>(msg: WireMessage<T>): void {
    this.ws.send(JSON.stringify(msg));
  }

  async nextMessage<T = unknown>(
    predicate?: (msg: WireMessage) => boolean
  ): Promise<WireMessage<T>> {
    while (true) {
      if (predicate) {
        const idx = this.#queue.findIndex(predicate);
        if (idx !== -1) {
          return this.#queue.splice(idx, 1)[0] as WireMessage<T>;
        }
      } else if (this.#queue.length > 0) {
        return this.#queue.shift() as WireMessage<T>;
      }
      const next = await new Promise<WireMessage>((resolve) => {
        this.#waiters.push(resolve);
      });
      if (!predicate || predicate(next)) {
        return next as WireMessage<T>;
      }
      this.#queue.push(next);
    }
  }
}

async function setupPlayer(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  options: { latency?: number; scope?: string; ip?: string } = {}
) {
  const uiClient = world.createClient({ ip: options.ip });
  const gameClient = world.createClient({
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
  const infoResp = await uiClient.fetch(`${address}/api/userinfo`);
  const userInfo = (await infoResp.json()) as UserInfo;

  const redirectUri = `${baseUrl}/cb`;
  const authResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      base_url: baseUrl,
      scope: options.scope ?? 'profile rooms',
    }),
  });
  expect(authResp.status).toBe(200);
  const { code } = (await authResp.json()) as { code: string };

  const keyPair = await generateSigningKeyPair();
  const tokenResp = await gameClient.fetch(`${address}/api/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code,
      redirect_uri: redirectUri,
      algorithm: keyPair.algorithm,
      public_key_jwk: keyPair.publicKeyJwk,
    }),
  });
  expect(tokenResp.status).toBe(200);
  const auth = (await tokenResp.json()) as AuthTokenResponse;

  return { uiClient, gameClient, userInfo, auth, privateKey: keyPair.privateKey };
}

async function createRoom(
  gameClient: MockClient,
  address: string,
  token: string,
  name: string,
  persistenceMode: 'p2p_only' | 'persisted'
): Promise<RoomSummary> {
  const resp = await gameClient.fetch(`${address}/api/rooms`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      visibility: 'public',
      persistence_mode: persistenceMode,
    }),
  });
  expect(resp.status).toBe(200);
  return ((await resp.json()) as { room: RoomSummary }).room;
}

describe('WebSocket signaling, wire protocol & broadcaster coordination', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('Rejects mismatched protocol versions and invalid/revoked/under-scoped tokens on connect', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const wsBase = address.replace('http://', 'ws://');

    const baseUrl = 'https://sig-auth.example';
    const player = await setupPlayer(
      world,
      address,
      baseUrl,
      'sig-auth-alice',
      'Alice',
      { latency: 20 }
    );
    const profileOnly = await setupPlayer(
      world,
      address,
      baseUrl,
      'sig-auth-bob',
      'Bob',
      { scope: 'profile' }
    );

    // 1. Unsupported protocol version -> 4000.
    const badVersion = new TestWsClient(
      new player.gameClient.WebSocket(
        `${wsBase}/ws?v=999&token=${player.auth.token}`
      )
    );
    expect((await badVersion.closed).code).toBe(WS_CLOSE_UNSUPPORTED_VERSION);

    // 2. Missing / invalid token -> 4001.
    const badToken = new TestWsClient(
      new player.gameClient.WebSocket(
        `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=invalid-token`
      )
    );
    expect((await badToken.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    // 3. Profile-only token -> 4003.
    const noScope = new TestWsClient(
      new profileOnly.gameClient.WebSocket(
        `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${profileOnly.auth.token}`
      )
    );
    expect((await noScope.closed).code).toBe(WS_CLOSE_FORBIDDEN);

    // 4. Valid connection receives welcome and responds to ping with serverTime.
    const valid = new TestWsClient(
      new player.gameClient.WebSocket(
        `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${player.auth.token}`
      )
    );
    const welcome = await valid.nextMessage<WelcomePayload>(
      (m) => m.type === 'welcome'
    );
    expect(welcome.payload!.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(welcome.payload!.userId).toBe(player.userInfo.user.id);
    expect(welcome.payload!.baseUrl).toBe(baseUrl);

    const beforePing = world.clock.now();
    valid.send({
      v: PROTOCOL_VERSION,
      type: 'ping',
      id: 'p1',
      payload: { clientSendTime: beforePing },
    });
    const pong = await valid.nextMessage<PongPayload>((m) => m.type === 'pong');
    expect(pong.id).toBe('p1');
    expect(pong.payload!.clientSendTime).toBe(beforePing);
    expect(typeof pong.payload!.serverTime).toBe('number');
    // Client latency is 20ms (half each way with 0ms server = 10ms one-way -> 20ms RTT).
    expect(world.clock.now() - beforePing).toBe(20);

    valid.ws.close();
    await valid.closed;

    // 5. Revoking the session prevents reconnecting.
    await player.gameClient.fetch(`${address}/api/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${player.auth.token}` },
    });
    const revokedWs = new TestWsClient(
      new player.gameClient.WebSocket(
        `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${player.auth.token}`
      )
    );
    expect((await revokedWs.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

    await server.close();
  });

  test('Relays WebRTC signaling across 3 peers with asymmetric latencies in one test', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();
    const wsBase = address.replace('http://', 'ws://');
    const baseUrl = 'https://sig-mesh.example';

    const alice = await setupPlayer(
      world,
      address,
      baseUrl,
      'mesh-alice',
      'Alice',
      { latency: 20 }
    );
    const bob = await setupPlayer(world, address, baseUrl, 'mesh-bob', 'Bob', {
      latency: 50,
    });
    const cathy = await setupPlayer(
      world,
      address,
      baseUrl,
      'mesh-cathy',
      'Cathy',
      { latency: 80 }
    );

    const room = await createRoom(
      alice.gameClient,
      address,
      alice.auth.token,
      '3-Peer Mesh Room',
      'p2p_only'
    );

    const connectAndJoin = async (
      player: Awaited<ReturnType<typeof setupPlayer>>
    ) => {
      const wsClient = new TestWsClient(
        new player.gameClient.WebSocket(
          `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${player.auth.token}`
        )
      );
      const welcome = await wsClient.nextMessage<WelcomePayload>(
        (m) => m.type === 'welcome'
      );
      wsClient.send({
        v: PROTOCOL_VERSION,
        type: 'room.join',
        roomId: room.id,
      });
      const joined = await wsClient.nextMessage<RoomJoinedPayload>(
        (m) => m.type === 'room.joined'
      );
      return {
        wsClient,
        clientId: welcome.payload!.clientId,
        joined: joined.payload!,
      };
    };

    const aConn = await connectAndJoin(alice);
    const bConn = await connectAndJoin(bob);
    const cConn = await connectAndJoin(cathy);

    // All peers see Alice as broadcaster with epoch 1 and receive peer public keys.
    expect(aConn.joined.broadcasterClientId).toBe(aConn.clientId);
    expect(bConn.joined.broadcasterClientId).toBe(aConn.clientId);
    expect(cConn.joined.broadcasterClientId).toBe(aConn.clientId);
    expect(cConn.joined.peers.length).toBe(3);
    for (const peer of cConn.joined.peers) {
      expect(peer.publicKeys.length).toBe(1);
    }

    // Helper: establish a WebRTC data channel between two peers via the signaling server.
    const establishPair = async (
      offerer: { client: MockClient; wsClient: TestWsClient; clientId: string },
      answerer: { client: MockClient; wsClient: TestWsClient; clientId: string }
    ) => {
      const pcOffer = new offerer.client.RTCPeerConnection();
      const pcAnswer = new answerer.client.RTCPeerConnection();

      const forwardIce = (
        pc: RTCPeerConnectionInterface,
        senderWs: TestWsClient,
        targetClientId: string
      ) => {
        pc.addEventListener('icecandidate', (ev) => {
          if (ev.candidate) {
            senderWs.send<SignalPayload>({
              v: PROTOCOL_VERSION,
              type: 'signal.ice',
              roomId: room.id,
              payload: { targetClientId, data: ev.candidate.toJSON() },
            });
          }
        });
      };

      forwardIce(pcOffer, offerer.wsClient, answerer.clientId);
      forwardIce(pcAnswer, answerer.wsClient, offerer.clientId);

      const dcOffer = pcOffer.createDataChannel('game');
      const dcAnswerPromise = new Promise<RTCDataChannel>((resolve) => {
        pcAnswer.addEventListener('datachannel', (ev) => resolve(ev.channel), {
          once: true,
        });
      });

      const offer = await pcOffer.createOffer();
      await pcOffer.setLocalDescription(offer);
      offerer.wsClient.send<SignalPayload>({
        v: PROTOCOL_VERSION,
        type: 'signal.offer',
        roomId: room.id,
        payload: { targetClientId: answerer.clientId, data: offer },
      });

      const offerMsg = await answerer.wsClient.nextMessage<SignalPayload>(
        (m) =>
          m.type === 'signal.offer' &&
          (m.payload as SignalPayload).fromClientId === offerer.clientId
      );
      await pcAnswer.setRemoteDescription(
        offerMsg.payload!.data as RTCSessionDescriptionInit
      );
      const answer = await pcAnswer.createAnswer();
      await pcAnswer.setLocalDescription(answer);
      answerer.wsClient.send<SignalPayload>({
        v: PROTOCOL_VERSION,
        type: 'signal.answer',
        roomId: room.id,
        payload: { targetClientId: offerer.clientId, data: answer },
      });

      const answerMsg = await offerer.wsClient.nextMessage<SignalPayload>(
        (m) =>
          m.type === 'signal.answer' &&
          (m.payload as SignalPayload).fromClientId === answerer.clientId
      );
      await pcOffer.setRemoteDescription(
        answerMsg.payload!.data as RTCSessionDescriptionInit
      );

      // Exchange ICE candidates relayed through the signaling server.
      const iceToAnswerer = await answerer.wsClient.nextMessage<SignalPayload>(
        (m) =>
          m.type === 'signal.ice' &&
          (m.payload as SignalPayload).fromClientId === offerer.clientId
      );
      await pcAnswer.addIceCandidate(
        iceToAnswerer.payload!.data as RTCIceCandidateInit
      );

      const iceToOfferer = await offerer.wsClient.nextMessage<SignalPayload>(
        (m) =>
          m.type === 'signal.ice' &&
          (m.payload as SignalPayload).fromClientId === answerer.clientId
      );
      await pcOffer.addIceCandidate(
        iceToOfferer.payload!.data as RTCIceCandidateInit
      );

      const dcAnswer = await dcAnswerPromise;
      return { pcOffer, pcAnswer, dcOffer, dcAnswer };
    };

    const ab = await establishPair(
      {
        client: alice.gameClient,
        wsClient: aConn.wsClient,
        clientId: aConn.clientId,
      },
      {
        client: bob.gameClient,
        wsClient: bConn.wsClient,
        clientId: bConn.clientId,
      }
    );
    const ac = await establishPair(
      {
        client: alice.gameClient,
        wsClient: aConn.wsClient,
        clientId: aConn.clientId,
      },
      {
        client: cathy.gameClient,
        wsClient: cConn.wsClient,
        clientId: cConn.clientId,
      }
    );
    const bc = await establishPair(
      {
        client: bob.gameClient,
        wsClient: bConn.wsClient,
        clientId: bConn.clientId,
      },
      {
        client: cathy.gameClient,
        wsClient: cConn.wsClient,
        clientId: cConn.clientId,
      }
    );

    // Exchange P2P messages across all 3 mesh links.
    const msgAB = new Promise<string>((r) =>
      ab.dcAnswer.addEventListener('message', (e) => r(e.data as string), {
        once: true,
      })
    );
    const msgAC = new Promise<string>((r) =>
      ac.dcAnswer.addEventListener('message', (e) => r(e.data as string), {
        once: true,
      })
    );
    const msgBC = new Promise<string>((r) =>
      bc.dcAnswer.addEventListener('message', (e) => r(e.data as string), {
        once: true,
      })
    );

    ab.dcOffer.send('hi-bob-from-alice');
    ac.dcOffer.send('hi-cathy-from-alice');
    bc.dcOffer.send('hi-cathy-from-bob');

    expect(await msgAB).toBe('hi-bob-from-alice');
    expect(await msgAC).toBe('hi-cathy-from-alice');
    expect(await msgBC).toBe('hi-cathy-from-bob');

    // Verify p2p_only room rejects events.commit and snapshot.commit with 403.
    const signed = await signEnvelope(
      alice.userInfo.user.id,
      alice.auth.key!.kid,
      { move: 'a1' },
      alice.privateKey
    );
    aConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'p2p-ev',
      roomId: room.id,
      payload: {
        epoch: aConn.joined.epoch,
        events: [
          {
            seq: 1,
            senderId: signed.senderId,
            kid: signed.kid,
            payload: signed.payload,
            signature: signed.signature,
          },
        ],
      },
    });
    const commitErr = await aConn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'p2p-ev'
    );
    expect(commitErr.payload!.code).toBe(403);

    aConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'snapshot.commit',
      id: 'p2p-snap',
      roomId: room.id,
      payload: { epoch: aConn.joined.epoch, lastSeq: 0, state: { ok: true } },
    });
    const snapErr = await aConn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'p2p-snap'
    );
    expect(snapErr.payload!.code).toBe(403);

    ab.pcOffer.close();
    ac.pcOffer.close();
    bc.pcOffer.close();
    await server.close();
  });

  test('Handles broadcaster failover, stale epoch rejection, snapshot commits, and forged/revoked signature rejection', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const wsBase = address.replace('http://', 'ws://');
    const baseUrl = 'https://sig-failover.example';

    const alice = await setupPlayer(
      world,
      address,
      baseUrl,
      'failover-alice',
      'Alice',
      { latency: 10 }
    );
    const bob = await setupPlayer(
      world,
      address,
      baseUrl,
      'failover-bob',
      'Bob',
      { latency: 10 }
    );
    const cathy = await setupPlayer(
      world,
      address,
      baseUrl,
      'failover-cathy',
      'Cathy',
      { latency: 10 }
    );

    const room = await createRoom(
      alice.gameClient,
      address,
      alice.auth.token,
      'Persisted Failover Match',
      'persisted'
    );

    const connectAndJoin = async (
      player: Awaited<ReturnType<typeof setupPlayer>>
    ) => {
      const wsClient = new TestWsClient(
        new player.gameClient.WebSocket(
          `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${player.auth.token}`
        )
      );
      const welcome = await wsClient.nextMessage<WelcomePayload>(
        (m) => m.type === 'welcome'
      );
      wsClient.send({
        v: PROTOCOL_VERSION,
        type: 'room.join',
        roomId: room.id,
      });
      const joined = await wsClient.nextMessage<RoomJoinedPayload>(
        (m) => m.type === 'room.joined'
      );
      return {
        wsClient,
        clientId: welcome.payload!.clientId,
        joined: joined.payload!,
      };
    };

    const aConn = await connectAndJoin(alice);
    const bConn = await connectAndJoin(bob);

    expect(aConn.joined.broadcasterClientId).toBe(aConn.clientId);
    expect(aConn.joined.epoch).toBe(1);
    expect(bConn.joined.broadcasterClientId).toBe(aConn.clientId);

    const privAlice = alice.privateKey;
    const privBob = bob.privateKey;

    // 1. Forged event test: Alice (broadcaster) tries to commit an action claiming senderId=Bob signed with Alice's key -> 403.
    const forged = await signEnvelope(
      bob.userInfo.user.id,
      bob.auth.key!.kid,
      { move: 'cheat' },
      privAlice
    );
    aConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'forged-1',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 1,
            senderId: forged.senderId,
            kid: forged.kid,
            payload: forged.payload,
            signature: forged.signature,
          },
        ],
      },
    });
    const forgedErr = await aConn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'forged-1'
    );
    expect(forgedErr.payload!.code).toBe(403);

    // 2. Validly signed event by Bob committed by broadcaster Alice -> succeeds.
    const validEv1 = await signEnvelope(
      bob.userInfo.user.id,
      bob.auth.key!.kid,
      { move: 'e2e4' },
      privBob
    );
    aConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'commit-1',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 1,
            senderId: validEv1.senderId,
            kid: validEv1.kid,
            payload: validEv1.payload,
            signature: validEv1.signature,
          },
        ],
      },
    });
    const committed1 =
      await aConn.wsClient.nextMessage<EventsCommittedPayload>(
        (m) => m.type === 'events.committed' && m.id === 'commit-1'
      );
    expect(committed1.payload!.epoch).toBe(1);
    expect(committed1.payload!.lastSeq).toBe(1);

    // 3. Broadcaster Alice disconnects -> Bob automatically promoted to epoch 2.
    aConn.wsClient.ws.close();
    await aConn.wsClient.closed;

    const assigned =
      await bConn.wsClient.nextMessage<BroadcasterAssignedPayload>(
        (m) => m.type === 'broadcaster.assigned'
      );
    expect(assigned.payload!.broadcasterClientId).toBe(bConn.clientId);
    expect(assigned.payload!.epoch).toBe(2);

    // 4. Alice reconnects and attempts a stale-epoch commit (epoch 1) -> rejected with 409.
    const aReconn = await connectAndJoin(alice);
    expect(aReconn.joined.broadcasterClientId).toBe(bConn.clientId);
    expect(aReconn.joined.epoch).toBe(2);

    const staleEv = await signEnvelope(
      alice.userInfo.user.id,
      alice.auth.key!.kid,
      { move: 'stale' },
      privAlice
    );
    aReconn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'stale-1',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 2,
            senderId: staleEv.senderId,
            kid: staleEv.kid,
            payload: staleEv.payload,
            signature: staleEv.signature,
          },
        ],
      },
    });
    const staleErr = await aReconn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'stale-1'
    );
    expect(staleErr.payload!.code).toBe(409);

    // 5. New broadcaster Bob commits seq 2 (signed by Alice) and commits a snapshot.
    const validEv2 = await signEnvelope(
      alice.userInfo.user.id,
      alice.auth.key!.kid,
      { move: 'e7e5' },
      privAlice
    );
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'commit-2',
      roomId: room.id,
      payload: {
        epoch: 2,
        events: [
          {
            seq: 2,
            senderId: validEv2.senderId,
            kid: validEv2.kid,
            payload: validEv2.payload,
            signature: validEv2.signature,
          },
        ],
      },
    });
    const committed2 =
      await bConn.wsClient.nextMessage<EventsCommittedPayload>(
        (m) => m.type === 'events.committed' && m.id === 'commit-2'
      );
    expect(committed2.payload!.lastSeq).toBe(2);

    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'snapshot.commit',
      id: 'snap-1',
      roomId: room.id,
      payload: {
        epoch: 2,
        lastSeq: 2,
        state: { moves: ['e2e4', 'e7e5'] },
      },
    });
    const snapCommitted =
      await bConn.wsClient.nextMessage<SnapshotCommittedPayload>(
        (m) => m.type === 'snapshot.committed' && m.id === 'snap-1'
      );
    expect(snapCommitted.payload!.lastSeq).toBe(2);

    // 6. Late joiner Cathy receives Bob's persisted snapshot on room.joined.
    const cConn = await connectAndJoin(cathy);
    expect(cConn.joined.snapshot).not.toBeNull();
    expect(
      (cConn.joined.snapshot!.event_data as { state: unknown }).state
    ).toEqual({ moves: ['e2e4', 'e7e5'] });
    expect(cConn.joined.lastSeq).toBe(2);

    // Also verify Bob received Cathy's room.peer_joined notification.
    const peerJoined = await bConn.wsClient.nextMessage<PeerDirectoryEntry>(
      (m) =>
        m.type === 'room.peer_joined' &&
        (m.payload as PeerDirectoryEntry).userId === cathy.userInfo.user.id
    );
    expect(peerJoined.payload!.userId).toBe(cathy.userInfo.user.id);

    // 7. Revoking Alice's key causes subsequent commits signed by Alice's revoked key to fail with 403.
    const revokeForm = new FormData();
    revokeForm.set('kid', alice.auth.key!.kid);
    const revokeResp = await alice.uiClient.fetch(`${address}/api/keys/revoke`, {
      method: 'POST',
      body: revokeForm,
    });
    expect(revokeResp.status).toBe(200);

    const evAfterRevoke = await signEnvelope(
      alice.userInfo.user.id,
      alice.auth.key!.kid,
      { move: 'after-revoke' },
      privAlice
    );
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'revoked-ev',
      roomId: room.id,
      payload: {
        epoch: 2,
        events: [
          {
            seq: 3,
            senderId: evAfterRevoke.senderId,
            kid: evAfterRevoke.kid,
            payload: evAfterRevoke.payload,
            signature: evAfterRevoke.signature,
          },
        ],
      },
    });
    const revokedErr = await bConn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'revoked-ev'
    );
    expect(revokedErr.payload!.code).toBe(403);

    await server.close();
  });

  test('Enforces p2p_only vs relayed approval level on signal.relay and tracks server relay stats', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    // Default approval level is relayed.
    const { server } = createLobbyServer(world, {
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const wsBase = address.replace('http://', 'ws://');

    const p2pOnlyUrl = 'https://strict-p2p.example';
    const relayUrl = 'https://default-relay.example';
    await server.rooms.setBaseUrlPolicy(p2pOnlyUrl, 'p2p_only');

    // 1. p2p_only base_url sets relayAllowed=false and rejects signal.relay with 403.
    const a1 = await setupPlayer(world, address, p2pOnlyUrl, 'rel-p2p-a', 'alice');
    const b1 = await setupPlayer(world, address, p2pOnlyUrl, 'rel-p2p-b', 'bob');
    const p2pRoom = await createRoom(
      a1.gameClient,
      address,
      a1.auth.token,
      'Strict P2P Room',
      'p2p_only'
    );

    const joinWs = async (
      player: Awaited<ReturnType<typeof setupPlayer>>,
      roomId: number
    ) => {
      const wsClient = new TestWsClient(
        new player.gameClient.WebSocket(
          `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${player.auth.token}`
        )
      );
      const welcome = await wsClient.nextMessage<WelcomePayload>(
        (m) => m.type === 'welcome'
      );
      wsClient.send({
        v: PROTOCOL_VERSION,
        type: 'room.join',
        roomId,
      });
      const joined = await wsClient.nextMessage<RoomJoinedPayload>(
        (m) => m.type === 'room.joined'
      );
      return {
        wsClient,
        clientId: welcome.payload!.clientId,
        joined: joined.payload!,
      };
    };

    const a1Conn = await joinWs(a1, p2pRoom.id);
    const b1Conn = await joinWs(b1, p2pRoom.id);
    expect(a1Conn.joined.relayAllowed).toBe(false);
    expect(b1Conn.joined.relayAllowed).toBe(false);

    a1Conn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'signal.relay',
      id: 'blocked-relay',
      roomId: p2pRoom.id,
      payload: {
        targetClientId: b1Conn.clientId,
        channel: 'ordered',
        data: { hello: 'blocked' },
      },
    });
    const relayErr = await a1Conn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'blocked-relay'
    );
    expect(relayErr.payload!.code).toBe(403);
    expect((await server.signaling.getServerStats()).relayMessagesTotal).toBe(0);

    // 2. Unlisted base_url uses default relayed: allows signal.relay, tracks relay stats,
    //    and still rejects persisted rooms and events.commit with 403.
    const a2 = await setupPlayer(world, address, relayUrl, 'rel-ok-a', 'alice');
    const b2 = await setupPlayer(world, address, relayUrl, 'rel-ok-b', 'bob');

    const persistedAttempt = await a2.gameClient.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${a2.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Denied Persisted',
        visibility: 'public',
        persistence_mode: 'persisted',
      }),
    });
    expect(persistedAttempt.status).toBe(403);

    const relayRoom = await createRoom(
      a2.gameClient,
      address,
      a2.auth.token,
      'Relay Allowed Room',
      'p2p_only'
    );
    const a2Conn = await joinWs(a2, relayRoom.id);
    const b2Conn = await joinWs(b2, relayRoom.id);
    expect(a2Conn.joined.relayAllowed).toBe(true);
    expect(b2Conn.joined.relayAllowed).toBe(true);

    a2Conn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'signal.relay',
      id: 'allowed-relay',
      roomId: relayRoom.id,
      payload: {
        targetClientId: b2Conn.clientId,
        channel: 'ordered',
        data: { hello: 'relayed-world' },
      },
    });
    const relayed = await b2Conn.wsClient.nextMessage<{
      fromClientId: string;
      channel: string;
      data: { hello: string };
    }>((m) => m.type === 'signal.relay');
    expect(relayed.payload!.fromClientId).toBe(a2Conn.clientId);
    expect(relayed.payload!.data).toEqual({ hello: 'relayed-world' });

    const stats = await server.signaling.getServerStats({ includeHistory: true });
    expect(stats.defaultApprovalLevel).toBe('relayed');
    expect(stats.relayMessagesTotal).toBe(1);
    expect(stats.relayBytesTotal).toBeGreaterThan(100);
    expect(stats.relayMessagesPerSec).toBeGreaterThan(0);
    expect(stats.relayBytesPerSec).toBeGreaterThan(0);
    expect(
      stats.history![stats.history!.length - 1].relayBytesPerSec
    ).toBeGreaterThan(0);
    const relayOrigin = stats.byBaseUrl.find((e) => e.baseUrl === relayUrl);
    expect(relayOrigin).toBeDefined();
    expect(relayOrigin!.approvalLevel).toBe('relayed');
    expect(relayOrigin!.relayMessagesTotal).toBe(1);
    expect(relayOrigin!.relayBytesTotal).toBeGreaterThan(100);

    await server.close();
  });

  test('Supports multiple session keys in one room, logout commit grace window, and base_url key isolation', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const wsBase = address.replace('http://', 'ws://');
    const gameAUrl = 'https://multi-key-game-a.example';
    const gameBUrl = 'https://multi-key-game-b.example';

    const alice = await setupPlayer(
      world,
      address,
      gameAUrl,
      'multikey-alice',
      'Alice'
    );
    const bob = await setupPlayer(
      world,
      address,
      gameAUrl,
      'multikey-bob',
      'Bob'
    );

    // Also authorize Alice on a second game origin (game B) with its own signing key.
    const authBResp = await alice.uiClient.fetch(
      `${address}/api/auth/authorize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: `${gameBUrl}/cb`,
          base_url: gameBUrl,
          scope: 'profile rooms',
        }),
      }
    );
    expect(authBResp.status).toBe(200);
    const { code: codeB } = (await authBResp.json()) as { code: string };
    const keyPairB = await generateSigningKeyPair();
    const tokenBResp = await alice.gameClient.fetch(
      `${address}/api/auth/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: codeB,
          redirect_uri: `${gameBUrl}/cb`,
          algorithm: keyPairB.algorithm,
          public_key_jwk: keyPairB.publicKeyJwk,
        }),
      }
    );
    expect(tokenBResp.status).toBe(200);
    const authGameB = (await tokenBResp.json()) as AuthTokenResponse;

    const room = await createRoom(
      bob.gameClient,
      address,
      bob.auth.token,
      'Multi-Key Persisted Match',
      'persisted'
    );

    const joinAs = async (
      gameClient: MockClient,
      token: string
    ) => {
      const wsClient = new TestWsClient(
        new gameClient.WebSocket(
          `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${token}`
        )
      );
      const welcome = await wsClient.nextMessage<WelcomePayload>(
        (m) => m.type === 'welcome'
      );
      wsClient.send({
        v: PROTOCOL_VERSION,
        type: 'room.join',
        roomId: room.id,
      });
      const joined = await wsClient.nextMessage<RoomJoinedPayload>(
        (m) => m.type === 'room.joined'
      );
      return {
        wsClient,
        clientId: welcome.payload!.clientId,
        joined: joined.payload!,
      };
    };

    // Bob is broadcaster; Alice joins with session 1 (kid1).
    const bConn = await joinAs(bob.gameClient, bob.auth.token);
    const aConn1 = await joinAs(alice.gameClient, alice.auth.token);
    const kid1 = alice.auth.key!.kid;

    // Peer directory for Game A must NOT include Alice's Game B key.
    const alicePeerEntry = aConn1.joined.peers.find(
      (p) => p.userId === alice.userInfo.user.id
    )!;
    expect(alicePeerEntry.publicKeys.map((k) => k.kid)).toEqual([kid1]);

    // 1. Cross-base_url key isolation: signing with Alice's Game B key for Game A's room is rejected (403).
    const crossOriginEv = await signEnvelope(
      alice.userInfo.user.id,
      authGameB.key!.kid,
      { move: 'wrong-origin' },
      keyPairB.privateKey
    );
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'cross-origin',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 1,
            senderId: crossOriginEv.senderId,
            kid: crossOriginEv.kid,
            payload: crossOriginEv.payload,
            signature: crossOriginEv.signature,
          },
        ],
      },
    });
    const crossErr = await bConn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'cross-origin'
    );
    expect(crossErr.payload!.code).toBe(403);

    // 2. Alice signs move 1 with kid1 and commits.
    const ev1 = await signEnvelope(
      alice.userInfo.user.id,
      kid1,
      { move: 'turn-1' },
      alice.privateKey
    );
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'mk-1',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 1,
            senderId: ev1.senderId,
            kid: ev1.kid,
            payload: ev1.payload,
            signature: ev1.signature,
          },
        ],
      },
    });
    const c1 = await bConn.wsClient.nextMessage<EventsCommittedPayload>(
      (m) => m.type === 'events.committed' && m.id === 'mk-1'
    );
    expect(c1.payload!.lastSeq).toBe(1);

    // 3. Alice signs move 2 with kid1, then logs out session 1 BEFORE Bob commits move 2.
    const ev2 = await signEnvelope(
      alice.userInfo.user.id,
      kid1,
      { move: 'turn-2-before-logout' },
      alice.privateKey
    );
    const logoutResp = await alice.gameClient.fetch(`${address}/api/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(logoutResp.status).toBe(200);
    // Logging out disconnects Alice's active WS for that session.
    await aConn1.wsClient.closed;

    // In-flight commit for move 2 within the 1-minute logout grace window SUCCEEDS!
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'mk-2',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 2,
            senderId: ev2.senderId,
            kid: ev2.kid,
            payload: ev2.payload,
            signature: ev2.signature,
          },
        ],
      },
    });
    const c2 = await bConn.wsClient.nextMessage<EventsCommittedPayload>(
      (m) => m.type === 'events.committed' && m.id === 'mk-2'
    );
    expect(c2.payload!.lastSeq).toBe(2);

    // 4. Alice logs back in with a new session and new key (kid2) and signs move 3.
    const authA2Resp = await alice.uiClient.fetch(
      `${address}/api/auth/authorize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: `${gameAUrl}/cb`,
          base_url: gameAUrl,
          scope: 'profile rooms',
        }),
      }
    );
    const { code: codeA2 } = (await authA2Resp.json()) as { code: string };
    const keyPairA2 = await generateSigningKeyPair();
    const tokenA2Resp = await alice.gameClient.fetch(
      `${address}/api/auth/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: codeA2,
          redirect_uri: `${gameAUrl}/cb`,
          algorithm: keyPairA2.algorithm,
          public_key_jwk: keyPairA2.publicKeyJwk,
        }),
      }
    );
    const authA2 = (await tokenA2Resp.json()) as AuthTokenResponse;
    const kid2 = authA2.key!.kid;
    expect(kid2).not.toBe(kid1);

    const aConn2 = await joinAs(alice.gameClient, authA2.token);
    expect(aConn2.joined.events.length).toBe(2);

    const ev3 = await signEnvelope(
      alice.userInfo.user.id,
      kid2,
      { move: 'turn-3-new-session' },
      keyPairA2.privateKey
    );
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'mk-3',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 3,
            senderId: ev3.senderId,
            kid: ev3.kid,
            payload: ev3.payload,
            signature: ev3.signature,
          },
        ],
      },
    });
    const c3 = await bConn.wsClient.nextMessage<EventsCommittedPayload>(
      (m) => m.type === 'events.committed' && m.id === 'mk-3'
    );
    expect(c3.payload!.lastSeq).toBe(3);

    // Persisted room_events rows record the exact kid column for each move.
    const storedEvs = await lobbyDb.query<{ kid: string | null }>(
      `SELECT kid FROM room_events WHERE room_id = $1 ORDER BY id ASC;`,
      [room.id]
    );
    expect(storedEvs.rows.map((r) => r.kid)).toEqual([kid1, kid1, kid2]);

    // 5. After the 1-minute logout grace window expires, retired kid1 can no longer commit new events (403).
    await clock.advanceBy(65_000);
    const staleKid1Ev = await signEnvelope(
      alice.userInfo.user.id,
      kid1,
      { move: 'too-late-for-kid1' },
      alice.privateKey
    );
    bConn.wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'mk-expired-kid1',
      roomId: room.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 4,
            senderId: staleKid1Ev.senderId,
            kid: staleKid1Ev.kid,
            payload: staleKid1Ev.payload,
            signature: staleKid1Ev.signature,
          },
        ],
      },
    });
    const staleKid1Err = await bConn.wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'mk-expired-kid1'
    );
    expect(staleKid1Err.payload!.code).toBe(403);

    await server.close();
  });

  test('Enforces room signing_mode on persisted events.commit (allows unsigned only when signing_mode=none)', async () => {
    await lobbyDb.initialized;
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const wsBase = address.replace('http://', 'ws://');
    const baseUrl = 'https://signing-mode-commit.example';

    const alice = await setupPlayer(
      world,
      address,
      baseUrl,
      'sigmode-alice',
      'Alice',
      { ip: '10.66.0.1' }
    );

    // 1. Create a persisted room with default signing_mode='all' -> unsigned commit MUST fail with 403.
    const signedRoomResp = await alice.gameClient.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Strict Signed Persisted Room',
        visibility: 'public',
        persistence_mode: 'persisted',
      }),
    });
    expect(signedRoomResp.status).toBe(200);
    const signedRoom = ((await signedRoomResp.json()) as { room: RoomSummary })
      .room;
    expect(signedRoom.signing_mode).toBe('all');

    // 2. Create a persisted room with signing_mode='none' -> unsigned commit SUCCEEDS.
    const unsignedRoomResp = await alice.gameClient.fetch(
      `${address}/api/rooms`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Unsigned Fast Persisted Room',
          visibility: 'public',
          persistence_mode: 'persisted',
          signing_mode: 'none',
        }),
      }
    );
    expect(unsignedRoomResp.status).toBe(200);
    const unsignedRoom = (
      (await unsignedRoomResp.json()) as { room: RoomSummary }
    ).room;
    expect(unsignedRoom.signing_mode).toBe('none');

    // Invalid signing_mode is rejected with 400.
    const badModeResp = await alice.gameClient.fetch(`${address}/api/rooms`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${alice.auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Invalid Mode Room',
        signing_mode: 'bogus',
      }),
    });
    expect(badModeResp.status).toBe(400);

    const wsClient = new TestWsClient(
      new alice.gameClient.WebSocket(
        `${wsBase}/ws?v=${PROTOCOL_VERSION}&token=${alice.auth.token}`
      )
    );
    await wsClient.nextMessage<WelcomePayload>((m) => m.type === 'welcome');

    // Join signed room and attempt unsigned commit -> 403.
    wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'room.join',
      roomId: signedRoom.id,
    });
    await wsClient.nextMessage<RoomJoinedPayload>(
      (m) => m.type === 'room.joined' && m.roomId === signedRoom.id
    );
    wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'unsigned-in-signed-room',
      roomId: signedRoom.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 1,
            senderId: alice.userInfo.user.id,
            payload: { move: 'should-fail' },
          },
        ],
      },
    });
    const downgradeErr = await wsClient.nextMessage<ErrorPayload>(
      (m) => m.type === 'error' && m.id === 'unsigned-in-signed-room'
    );
    expect(downgradeErr.payload!.code).toBe(403);

    // Join unsigned room and commit unsigned event -> succeeds and persists with kid = NULL.
    wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'room.join',
      roomId: unsignedRoom.id,
    });
    const joinedUnsigned = await wsClient.nextMessage<RoomJoinedPayload>(
      (m) => m.type === 'room.joined' && m.roomId === unsignedRoom.id
    );
    expect(joinedUnsigned.payload!.room.signing_mode).toBe('none');

    wsClient.send({
      v: PROTOCOL_VERSION,
      type: 'events.commit',
      id: 'unsigned-ok',
      roomId: unsignedRoom.id,
      payload: {
        epoch: 1,
        events: [
          {
            seq: 1,
            senderId: alice.userInfo.user.id,
            payload: { move: 'fast-persisted' },
          },
        ],
      },
    });
    const committed = await wsClient.nextMessage<EventsCommittedPayload>(
      (m) => m.type === 'events.committed' && m.id === 'unsigned-ok'
    );
    expect(committed.payload!.lastSeq).toBe(1);

    const row = await lobbyDb.query<{ kid: string | null }>(
      `SELECT kid FROM room_events WHERE room_id = $1;`,
      [unsignedRoom.id]
    );
    expect(row.rows.length).toBe(1);
    expect(row.rows[0].kid).toBeNull();

    await server.close();
  });
});
