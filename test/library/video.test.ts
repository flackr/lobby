import { beforeAll, describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import type {
  MediaStreamLike,
  MediaStreamTrackLike,
} from '../../src/common/interfaces.ts';
import { LobbyClient } from '../../src/library/index.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

class MockVideoTrack implements MediaStreamTrackLike {
  readonly id: string;
  readonly kind: string;
  enabled: boolean = true;
  stopped: boolean = false;
  #listeners = new Map<string, Set<() => void>>();

  constructor(id: string, kind: 'video' | 'audio') {
    this.id = id;
    this.kind = kind;
  }

  stop(): void {
    this.stopped = true;
  }

  addEventListener(type: string, listener: () => void): void {
    if (!this.#listeners.has(type)) {
      this.#listeners.set(type, new Set());
    }
    this.#listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  triggerEnded(): void {
    for (const fn of Array.from(this.#listeners.get('ended') ?? [])) {
      fn();
    }
  }
}

function createMockVideoStream(
  id: string,
  tracks: MockVideoTrack[]
): MediaStreamLike {
  return {
    id,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  };
}

async function authenticateUser(
  world: MockEnvironment,
  address: string,
  username: string,
  alias: string,
  options: {
    getUserMedia?: (constraints: {
      audio?: boolean | MediaTrackConstraints;
      video?: boolean | MediaTrackConstraints;
    }) => Promise<MediaStreamLike>;
    getDisplayMedia?: (constraints: {
      audio?: boolean | MediaTrackConstraints;
      video?: boolean | MediaTrackConstraints;
    }) => Promise<MediaStreamLike>;
  } = {}
) {
  const uiClient = world.createClient({ latency: 5 });
  const appClient = world.createClient({ latency: 10 });

  const keyPair = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'Password123!');
  formData.set('alias', alias);
  formData.set('algorithm', keyPair.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keyPair.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keyPair.privateKeyJwk));
  const regResp = await uiClient.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(regResp.status).toBe(200);

  const sdk = new LobbyClient({
    serverUrl: address,
    fetch: appClient.fetch.bind(appClient),
    WebSocket: appClient.WebSocket,
    RTCPeerConnection: appClient.RTCPeerConnection,
    clock: world.clock.api(),
    autoStatsReporting: false,
    getUserMedia: options.getUserMedia,
    getDisplayMedia: options.getDisplayMedia,
  });

  const baseUrl = 'https://video-app.example';
  const redirectUri = `${baseUrl}/callback`;
  const authReq = await sdk.buildAuthorizeUrl({
    redirectUri,
    baseUrl,
    scopes: ['profile', 'rooms'],
  });

  const authParams = new URLSearchParams(authReq.url.split('?')[1]);
  const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uri: redirectUri,
      base_url: baseUrl,
      scope: 'profile rooms',
      state: authReq.state,
      code_challenge: authParams.get('code_challenge'),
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

  return { sdk, appClient };
}

describe('VideoChat (opt-in P2P camera & screen sharing in Lobby SDK)', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('streams camera & screen share with audio to peers and late joiners, cleans up on track ended & leave, and reports media bandwidth stats', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();

    const aliceCamTrack = new MockVideoTrack('alice-cam-v', 'video');
    const aliceCamRearTrack = new MockVideoTrack('alice-cam-rear-v', 'video');
    const aliceScreenV = new MockVideoTrack('alice-scr-v', 'video');
    const aliceScreenA = new MockVideoTrack('alice-scr-a', 'audio');
    const bobCamTrack = new MockVideoTrack('bob-cam-v', 'video');
    const seenFacing: string[] = [];

    const alice = await authenticateUser(world, address, 'vid-alice', 'Alice', {
      getUserMedia: async (constraints) => {
        const facing =
          typeof constraints.video === 'object'
            ? String(constraints.video.facingMode ?? 'user')
            : 'user';
        seenFacing.push(facing);
        return createMockVideoStream(
          `alice-cam-${facing}`,
          [facing === 'environment' ? aliceCamRearTrack : aliceCamTrack]
        );
      },
      getDisplayMedia: async () =>
        createMockVideoStream('alice-screen', [aliceScreenV, aliceScreenA]),
    });

    const bob = await authenticateUser(world, address, 'vid-bob', 'Bob', {
      getUserMedia: async () =>
        createMockVideoStream('bob-cam', [bobCamTrack]),
    });

    const created = await alice.sdk.createRoom({
      name: 'Video Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    // 1. Two-way camera + Alice's screen share with audio (no voice needed!)
    await aliceRoom.video.startCamera();
    await bobRoom.video.startCamera();
    await aliceRoom.video.startScreenShare({ audio: true });

    await Promise.all([
      aliceRoom.video.waitForStreams((s) =>
        s.some((x) => x.key === `${bobRoom.clientId}:camera`)
      ),
      bobRoom.video.waitForStreams(
        (s) =>
          s.some((x) => x.key === `${aliceRoom.clientId}:camera`) &&
          s.some((x) => x.key === `${aliceRoom.clientId}:screen`)
      ),
    ]);

    const bobReceivedScreen = bobRoom.video
      .getStreams()
      .find((s) => s.key === `${aliceRoom.clientId}:screen`);
    expect(bobReceivedScreen).toBeDefined();
    expect(bobReceivedScreen?.hasAudio).toBe(true);
    expect(bobReceivedScreen?.alias).toBe('Alice');

    // 2. Video/screen outbound bytes are reported to Lobby's P2P media bandwidth stats!
    const statsBefore = server.signaling.getLiveStats();
    const updatedCount = alice.appClient.addMockMediaBytesSent(
      50_000,
      bob.appClient
    );
    // Alice has 2 outbound video PCs (camera + screen) + 1 inbound PC (Bob's camera) = 3 media PCs,
    // and VideoChat.consumeMediaBytesSentDelta() counts ONLY the 2 outbound PCs (2 * 50_000 = 100_000)!
    expect(updatedCount).toBe(3);
    await aliceRoom.reportStatsNow();
    await clock.advanceUntilIdle();

    const statsAfter = server.signaling.getLiveStats();
    expect(statsAfter.mediaBytesTotal - statsBefore.mediaBytesTotal).toBe(
      100_000
    );

    // 3. Late joiner Carol automatically receives Alice's camera + screen & Bob's camera!
    const carol = await authenticateUser(world, address, 'vid-carol', 'Cathy');
    const carolRoom = await carol.sdk.joinRoom({ roomId: created.id });
    await carolRoom.waitForMesh([
      aliceRoom.clientId,
      bobRoom.clientId,
      carolRoom.clientId,
    ]);
    await carolRoom.video.waitForStreams(
      (s) =>
        s.some((x) => x.key === `${aliceRoom.clientId}:camera`) &&
        s.some((x) => x.key === `${aliceRoom.clientId}:screen`) &&
        s.some((x) => x.key === `${bobRoom.clientId}:camera`)
    );

    // 4. Flipping Alice's camera switches facingMode cleanly.
    expect(aliceRoom.video.facingMode).toBe('user');
    await aliceRoom.video.flipCamera();
    expect(aliceRoom.video.facingMode).toBe('environment');
    expect(seenFacing).toEqual(['user', 'environment']);
    expect(aliceCamTrack.stopped).toBe(true);

    // 5. Browser "Stop sharing" fires track 'ended' -> removes screen everywhere.
    aliceScreenV.triggerEnded();
    await Promise.all([
      bobRoom.video.waitForStreams(
        (s) => !s.some((x) => x.key === `${aliceRoom.clientId}:screen`)
      ),
      carolRoom.video.waitForStreams(
        (s) => !s.some((x) => x.key === `${aliceRoom.clientId}:screen`)
      ),
    ]);
    expect(aliceRoom.video.isSharing('screen')).toBe(false);
    expect(aliceScreenV.stopped).toBe(true);
    expect(aliceScreenA.stopped).toBe(true);

    // 6. Leaving room drops Bob's camera from Alice & Carol and stops Bob's local track.
    await bobRoom.leave();
    await Promise.all([
      aliceRoom.video.waitForStreams(
        (s) => !s.some((x) => x.key === `${bobRoom.clientId}:camera`)
      ),
      carolRoom.video.waitForStreams(
        (s) => !s.some((x) => x.key === `${bobRoom.clientId}:camera`)
      ),
    ]);
    expect(bobCamTrack.stopped).toBe(true);

    await Promise.all([aliceRoom.leave(), carolRoom.leave()]);
    await server.close();
  });
});
