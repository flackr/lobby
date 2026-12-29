import { beforeAll, describe, expect, test } from '@jest/globals';

import { MockEnvironment } from '../mock/environment.ts';
import { clock, lobbyDb, createLobbyServer } from '../mock/lobby.ts';
import { generateUserKeyPair } from '../../src/common/crypto.ts';
import {
  LobbyClient,
  MemoryKeyStore,
  type StorageLike,
} from '../../src/library/index.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

class MockMessageTarget {
  #listeners: Set<(event: MessageEvent) => void> = new Set();

  addEventListener(
    _type: 'message',
    listener: (event: MessageEvent) => void
  ): void {
    this.#listeners.add(listener);
  }

  removeEventListener(
    _type: 'message',
    listener: (event: MessageEvent) => void
  ): void {
    this.#listeners.delete(listener);
  }

  dispatch(origin: string, data: unknown): void {
    const event = { origin, data } as MessageEvent;
    for (const listener of Array.from(this.#listeners)) {
      listener(event);
    }
  }
}

async function registerUser(
  client: ReturnType<MockEnvironment['createClient']>,
  address: string,
  username: string,
  alias: string
) {
  const keys = await generateUserKeyPair();
  const formData = new FormData();
  formData.set('username', username);
  formData.set('password', 'supersecret');
  formData.set('alias', alias);
  formData.set('algorithm', keys.algorithm);
  formData.set('publicKeyJwk', JSON.stringify(keys.publicKeyJwk));
  formData.set('privateKeyJwk', JSON.stringify(keys.privateKeyJwk));
  const resp = await client.fetch(`${address}/api/register`, {
    method: 'POST',
    body: formData,
  });
  expect(resp.status).toBe(200);
}

describe('SDK convenience auth helpers & chat example schema', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('startRedirectAuth and handleRedirectCallback complete PKCE flow and reject state mismatch', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const uiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(uiClient, address, 'helper-redirect-alice', 'Alice');

    const sdk = new LobbyClient({
      serverUrl: address,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
    });

    const storage = createMemoryStorage();
    const redirectUri = 'https://chat-example.example/index.html?room=ABC123';

    // No callback query params -> returns null cleanly.
    expect(
      await sdk.handleRedirectCallback({ url: redirectUri, storage })
    ).toBeNull();

    // Start redirect flow -> captures authorize URL (preserving ?room=ABC123 in redirect_uri) and saves PKCE state.
    let navigatedUrl = '';
    await sdk.startRedirectAuth({
      redirectUri,
      scopes: ['profile', 'rooms'],
      storage,
      navigate: (url) => {
        navigatedUrl = url;
      },
    });
    expect(navigatedUrl).toContain('/#authorize?');

    // Simulate user approving on Lobby UI.
    const authParams = new URL(
      navigatedUrl.replace('/#authorize?', '/authorize?')
    ).searchParams;
    expect(authParams.get('redirect_uri')).toBe(redirectUri);
    const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: authParams.get('redirect_uri'),
        scope: authParams.get('scope'),
        state: authParams.get('state'),
        code_challenge: authParams.get('code_challenge'),
        code_challenge_method: authParams.get('code_challenge_method'),
      }),
    });
    expect(approveResp.status).toBe(200);
    const { code, state } = (await approveResp.json()) as {
      code: string;
      state: string;
    };

    // Wrong state is rejected (CSRF protection).
    const storageTampered = createMemoryStorage();
    await sdk.startRedirectAuth({
      redirectUri,
      scopes: ['profile'],
      storage: storageTampered,
      navigate: () => {},
    });
    await expect(
      sdk.handleRedirectCallback({
        url: `${redirectUri}&code=${encodeURIComponent(code)}&state=wrong-state`,
        storage: storageTampered,
      })
    ).rejects.toThrow(/state mismatch/i);

    // Valid callback exchanges code and authenticates the SDK client while preserving ?room=ABC123!
    const auth = await sdk.handleRedirectCallback({
      url: `${redirectUri}&code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      storage,
    });
    expect(auth).not.toBeNull();
    expect(auth!.user.username).toBe('helper-redirect-alice');
    expect(sdk.session?.token).toBe(auth!.token);

    await server.close();
  });

  test('authenticateWithPopup ignores wrong origins/states and completes popup postMessage flow', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const uiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(uiClient, address, 'helper-popup-bob', 'Bob');

    const sdk = new LobbyClient({
      serverUrl: address,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
    });

    const messageTarget = new MockMessageTarget();
    const redirectUri = 'https://chat-popup.example/index.html';
    const serverOrigin = new URL(address).origin;
    let resolvePopupUrl!: (url: string) => void;
    const popupUrlPromise = new Promise<string>((resolve) => {
      resolvePopupUrl = resolve;
    });

    const authPromise = sdk.authenticateWithPopup({
      redirectUri,
      scopes: ['profile', 'rooms'],
      messageTarget,
      openPopup: (url) => {
        resolvePopupUrl(url);
        return {};
      },
    });

    const popupUrl = await popupUrlPromise;
    expect(popupUrl).toContain('mode=popup');

    const authParams = new URL(
      popupUrl.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: authParams.get('redirect_uri'),
        scope: authParams.get('scope'),
        state: authParams.get('state'),
        code_challenge: authParams.get('code_challenge'),
        code_challenge_method: authParams.get('code_challenge_method'),
      }),
    });
    const { code, state } = (await approveResp.json()) as {
      code: string;
      state: string;
    };

    // Wrong origin and wrong state messages are ignored.
    messageTarget.dispatch('https://evil.example', {
      type: 'lobby:auth',
      code: 'fake',
      state,
    });
    messageTarget.dispatch(serverOrigin, {
      type: 'lobby:auth',
      code: 'fake',
      state: 'wrong-state',
    });

    // Legitimate message from Lobby server origin resolves popup auth.
    messageTarget.dispatch(serverOrigin, {
      type: 'lobby:auth',
      code,
      state,
    });

    const auth = await authPromise;
    expect(auth.user.username).toBe('helper-popup-bob');
    expect(sdk.session?.token).toBe(auth.token);

    await server.close();
  });

  test('Chat example schema: concurrent orderedList.push preserves all messages in identical order with LWW, counterMap, and transient typing', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'persisted',
    });
    const address = await server.listen();
    const baseUrl = 'https://chat-example-test.example';

    const chatDefaults = {
      messages: [] as { alias: string; text: string }[],
      topic: 'General',
      reactions: {} as Record<string, number>,
      presence: {} as Record<string, { alias: string; typing: boolean }>,
    };

    const makeChatter = async (
      username: string,
      alias: string,
      latency: number
    ) => {
      const ui = world.createClient();
      const net = world.createClient({ latency });
      await registerUser(ui, address, username, alias);
      const sdk = new LobbyClient({
        serverUrl: address,
        fetch: net.fetch.bind(net),
        WebSocket: net.WebSocket,
        RTCPeerConnection: net.RTCPeerConnection,
        clock: world.clock.api(),
      });
      const storage = createMemoryStorage();
      let navUrl = '';
      await sdk.startRedirectAuth({
        redirectUri: `${baseUrl}/index.html`,
        scopes: ['profile', 'rooms'],
        storage,
        navigate: (u) => {
          navUrl = u;
        },
      });
      const params = new URL(
        navUrl.replace('/#authorize?', '/authorize?')
      ).searchParams;
      const approveResp = await ui.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: params.get('redirect_uri'),
          scope: params.get('scope'),
          state: params.get('state'),
          code_challenge: params.get('code_challenge'),
          code_challenge_method: params.get('code_challenge_method'),
        }),
      });
      const { code, state } = (await approveResp.json()) as {
        code: string;
        state: string;
      };
      await sdk.handleRedirectCallback({
        url: `${baseUrl}/index.html?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
        storage,
      });
      return sdk;
    };

    const aliceSdk = await makeChatter('chat-alice', 'Alice', 10);
    const bobSdk = await makeChatter('chat-bob', 'Bob', 25);
    const cathySdk = await makeChatter('chat-cathy', 'Cathy', 40);

    const created = await aliceSdk.createRoom({
      name: 'General Chat',
      visibility: 'public',
      persistenceMode: 'persisted',
    });

    const aliceRoom = await aliceSdk.joinRoom({ roomId: created.id });
    const bobRoom = await bobSdk.joinRoom({ code: created.code! });
    const aliceChat = aliceRoom.defineState(chatDefaults);
    const bobChat = bobRoom.defineState(chatDefaults);
    await Promise.all([aliceChat.ready, bobChat.ready]);
    await Promise.all([
      aliceRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
      bobRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId]),
    ]);

    // Concurrent chat messages from Alice and Bob -> ordered push preserves BOTH in identical order!
    await Promise.all([
      aliceChat.ordered.messages.push({ alias: 'Alice', text: 'Hi Bob!' }),
      bobChat.ordered.messages.push({ alias: 'Bob', text: 'Hi Alice!' }),
      aliceChat.ordered.messages.push({
        alias: 'Alice',
        text: 'Ready to play?',
      }),
    ]);
    await aliceChat.topic.set('Lobby Launch Party');
    await Promise.all([
      aliceChat.reactions.at('🔥').add(1),
      bobChat.reactions.at('🔥').add(1),
      bobChat.reactions.at('🎉').add(1),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceChat.flush(), bobChat.flush()]);

    // All 3 messages preserved with identical ordering on both peers!
    expect(aliceChat.messages.get().length).toBe(3);
    expect(bobChat.messages.get()).toEqual(aliceChat.messages.get());
    expect(bobChat.topic.get()).toBe('Lobby Launch Party');
    expect(aliceChat.reactions.get()).toEqual({ '🔥': 2, '🎉': 1 });
    expect(bobChat.reactions.get()).toEqual({ '🔥': 2, '🎉': 1 });

    // Transient typing indicator arrives live on Bob.
    const bobSawTyping = new Promise<boolean>((resolve) => {
      bobChat.presence.on((node) => {
        if (node.get()[aliceRoom.clientId]?.typing) resolve(true);
      });
    });
    await aliceChat.transient.presence
      .at(aliceRoom.clientId)
      .set({ alias: 'Alice', typing: true });
    expect(await bobSawTyping).toBe(true);

    // Late joiner Cathy joins -> receives all 3 persisted chat messages + topic + reactions!
    await aliceRoom.commitSnapshot();
    const cathyRoom = await cathySdk.joinRoom({ roomId: created.id });
    const cathyChat = cathyRoom.defineState(chatDefaults);
    await cathyChat.ready;
    expect(cathyChat.messages.get()).toEqual(aliceChat.messages.get());
    expect(cathyChat.topic.get()).toBe('Lobby Launch Party');
    expect(cathyChat.reactions.get()).toEqual({ '🔥': 2, '🎉': 1 });

    await Promise.all([
      aliceRoom.leave(),
      bobRoom.leave(),
      cathyRoom.leave(),
    ]);
    await server.close();
  });

  test('persistSession, restoreSession, and logout remember auth across reloads and revoke on server', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world);
    const address = await server.listen();

    const uiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(uiClient, address, 'helper-persist-donald', 'Donald');

    const pkceStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    const redirectUri = 'https://chat-persist.example/index.html';

    // 1. Initial sign-in with persistSession: true.
    const sdk1 = new LobbyClient({
      serverUrl: address,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage,
    });

    let authUrl = '';
    await sdk1.startRedirectAuth({
      redirectUri,
      scopes: ['profile', 'rooms'],
      storage: pkceStorage,
      navigate: (url) => {
        authUrl = url;
      },
    });
    const params = new URL(
      authUrl.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: params.get('redirect_uri'),
        scope: params.get('scope'),
        state: params.get('state'),
        code_challenge: params.get('code_challenge'),
        code_challenge_method: params.get('code_challenge_method'),
      }),
    });
    expect(approveResp.status).toBe(200);
    const { code, state } = (await approveResp.json()) as {
      code: string;
      state: string;
    };

    const initialAuth = await sdk1.handleRedirectCallback({
      url: `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      storage: pkceStorage,
    });
    expect(initialAuth).not.toBeNull();

    // 2. Simulate page reload with a brand-new LobbyClient sharing the same storage.
    const sdk2 = new LobbyClient({
      serverUrl: address,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage,
    });
    expect(sdk2.session).toBeNull();
    const restored = await sdk2.restoreSession();
    expect(restored).not.toBeNull();
    expect(restored!.token).toBe(initialAuth!.token);
    expect(restored!.user.username).toBe('helper-persist-donald');
    // Can make authenticated API calls immediately after restore (including signing key).
    const rooms = await sdk2.listRooms();
    expect(Array.isArray(rooms)).toBe(true);

    // 3. Logout revokes the token on the server and clears local storage.
    const revokedToken = restored!.token;
    await sdk2.logout();
    expect(sdk2.session).toBeNull();
    expect(await sdk2.restoreSession()).toBeNull();

    // Even if a stale copy of the revoked token was re-injected into storage,
    // restoreSession() detects the 401 from the server and clears it!
    sessionStorage.setItem(
      `lobby:session:${address}`,
      JSON.stringify(initialAuth)
    );
    expect(await sdk2.restoreSession()).toBeNull();
    expect(sessionStorage.getItem(`lobby:session:${address}`)).toBeNull();

    // Direct call with revoked token fails with 401 on the server.
    const probe = await gameClient.fetch(`${address}/api/userinfo`, {
      headers: { Authorization: `Bearer ${revokedToken}` },
    });
    expect(probe.status).toBe(401);

    await server.close();
  });

  test('Isolates persisted sessions in shared localStorage across different app paths on the same origin', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();

    const uiClient = world.createClient();
    const gameClient = world.createClient();
    await registerUser(uiClient, address, 'helper-multipath-alice', 'Alice');

    // Simulate one browser origin's shared localStorage & sessionStorage across two apps:
    // https://pages.example/wormy/ and https://pages.example/foo/
    const sharedLocalStorage = createMemoryStorage();
    const sharedPkceStorage = createMemoryStorage();

    const authorizeApp = async (appPathUrl: string) => {
      const sdk = new LobbyClient({
        serverUrl: address,
        baseUrl: appPathUrl,
        fetch: gameClient.fetch.bind(gameClient),
        WebSocket: gameClient.WebSocket,
        RTCPeerConnection: gameClient.RTCPeerConnection,
        clock: world.clock.api(),
        persistSession: true,
        sessionStorage: sharedLocalStorage,
      });
      let authUrl = '';
      await sdk.startRedirectAuth({
        redirectUri: `${appPathUrl}/`,
        scopes: ['profile', 'rooms'],
        storage: sharedPkceStorage,
        navigate: (url) => {
          authUrl = url;
        },
      });
      const params = new URL(
        authUrl.replace('/#authorize?', '/authorize?')
      ).searchParams;
      const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uri: params.get('redirect_uri'),
          base_url: params.get('base_url'),
          scope: params.get('scope'),
          state: params.get('state'),
          code_challenge: params.get('code_challenge'),
          code_challenge_method: params.get('code_challenge_method'),
        }),
      });
      expect(approveResp.status).toBe(200);
      const { code, state } = (await approveResp.json()) as {
        code: string;
        state: string;
      };
      const auth = await sdk.handleRedirectCallback({
        url: `${appPathUrl}/?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
        storage: sharedPkceStorage,
      });
      expect(auth).not.toBeNull();
      return sdk;
    };

    const wormySdk = await authorizeApp('https://pages.example/wormy');
    const fooSdk = await authorizeApp('https://pages.example/foo');

    await wormySdk.createRoom({ name: 'Wormy Arena', visibility: 'public' });
    await fooSdk.createRoom({ name: 'Foo Lounge', visibility: 'public' });

    // Simulate reloading both tabs from the same shared localStorage:
    // each restores its own scoped session and only lists its own path's rooms!
    const wormyReloaded = new LobbyClient({
      serverUrl: address,
      baseUrl: 'https://pages.example/wormy',
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage: sharedLocalStorage,
    });
    const fooReloaded = new LobbyClient({
      serverUrl: address,
      baseUrl: 'https://pages.example/foo',
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage: sharedLocalStorage,
    });

    const restoredWormy = await wormyReloaded.restoreSession();
    const restoredFoo = await fooReloaded.restoreSession();
    expect(restoredWormy?.baseUrl).toBe('https://pages.example/wormy');
    expect(restoredFoo?.baseUrl).toBe('https://pages.example/foo');
    expect(restoredWormy?.token).not.toBe(restoredFoo?.token);

    expect((await wormyReloaded.listRooms()).map((r) => r.name)).toEqual([
      'Wormy Arena',
    ]);
    expect((await fooReloaded.listRooms()).map((r) => r.name)).toEqual([
      'Foo Lounge',
    ]);

    // Logging out of /foo does NOT disturb /wormy's persisted session.
    await fooReloaded.logout();
    expect(await fooReloaded.restoreSession()).toBeNull();
    expect((await wormyReloaded.restoreSession())?.baseUrl).toBe(
      'https://pages.example/wormy'
    );

    await server.close();
  });

  test('Persists non-extractable keys in KeyStore, auto-upgrades legacy sessions, and cleans up on logout', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
    });
    const address = await server.listen();

    const uiClient = world.createClient({ ip: '10.88.0.1' });
    const gameClient = world.createClient({ ip: '10.88.0.2' });
    await registerUser(uiClient, address, 'helper-keystore-alice', 'Alice');

    const baseUrl = 'https://keystore-test.example/game';
    const sessionStorage = createMemoryStorage();
    const pkceStorage = createMemoryStorage();
    const keyStore = new MemoryKeyStore();

    const sdk1 = new LobbyClient({
      serverUrl: address,
      baseUrl,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage,
      keyStore,
    });

    let authUrl = '';
    await sdk1.startRedirectAuth({
      redirectUri: `${baseUrl}/`,
      scopes: ['profile', 'rooms'],
      storage: pkceStorage,
      navigate: (url) => {
        authUrl = url;
      },
    });
    const params = new URL(
      authUrl.replace('/#authorize?', '/authorize?')
    ).searchParams;
    const approveResp = await uiClient.fetch(`${address}/api/auth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uri: params.get('redirect_uri'),
        base_url: params.get('base_url'),
        scope: params.get('scope'),
        state: params.get('state'),
        code_challenge: params.get('code_challenge'),
        code_challenge_method: params.get('code_challenge_method'),
      }),
    });
    const { code, state } = (await approveResp.json()) as {
      code: string;
      state: string;
    };
    const auth = await sdk1.handleRedirectCallback({
      url: `${baseUrl}/?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      storage: pkceStorage,
    });
    expect(auth?.key?.kid).toBeTruthy();

    // 1. Private key stored in KeyStore is non-extractable and NEVER written to localStorage!
    const storedPrivateKey = await keyStore.get(auth!.key!.kid);
    expect(storedPrivateKey).not.toBeNull();
    expect(storedPrivateKey!.extractable).toBe(false);
    const rawSavedSession = sessionStorage.getItem(
      `lobby:session:${address}:${baseUrl}`
    )!;
    expect(rawSavedSession).not.toContain('privateKeyJwk');
    expect(rawSavedSession).not.toContain('"d":');

    // 2. Reloading into a fresh LobbyClient restores the exact same kid from KeyStore without rotating.
    const sdk2 = new LobbyClient({
      serverUrl: address,
      baseUrl,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage,
      keyStore,
    });
    const restored = await sdk2.restoreSession();
    expect(restored?.key?.kid).toBe(auth!.key!.kid);

    // 3. Simulate a legacy pre-migration session in localStorage (with privateKeyJwk) and an empty KeyStore:
    //    restoreSession() strips privateKeyJwk and seamlessly registers a fresh non-extractable key!
    const legacyPair = await generateUserKeyPair();
    sessionStorage.setItem(
      `lobby:session:${address}:${baseUrl}`,
      JSON.stringify({
        ...auth,
        key: {
          ...auth!.key,
          privateKeyJwk: legacyPair.privateKeyJwk,
        },
      })
    );
    const freshKeyStore = new MemoryKeyStore();
    const sdk3 = new LobbyClient({
      serverUrl: address,
      baseUrl,
      fetch: gameClient.fetch.bind(gameClient),
      WebSocket: gameClient.WebSocket,
      RTCPeerConnection: gameClient.RTCPeerConnection,
      clock: world.clock.api(),
      persistSession: true,
      sessionStorage,
      keyStore: freshKeyStore,
    });
    const upgraded = await sdk3.restoreSession();
    expect(upgraded?.key?.kid).toBeTruthy();
    expect(upgraded!.key!.kid).not.toBe(auth!.key!.kid);
    expect(
      sessionStorage.getItem(`lobby:session:${address}:${baseUrl}`)
    ).not.toContain('privateKeyJwk');
    const upgradedPrivKey = await freshKeyStore.get(upgraded!.key!.kid);
    expect(upgradedPrivKey?.extractable).toBe(false);

    // Can immediately create & join a room with the auto-registered non-extractable key.
    const createdRoom = await sdk3.createRoom({
      name: 'KeyStore Room',
      visibility: 'public',
    });
    const joinedRoom = await sdk3.joinRoom({ roomId: createdRoom.id });
    expect(joinedRoom.isBroadcaster).toBe(true);
    await joinedRoom.leave();

    // 4. Logout deletes the non-extractable key from KeyStore and retires it on the server.
    const upgradedKid = upgraded!.key!.kid;
    await sdk3.logout();
    expect(await freshKeyStore.get(upgradedKid)).toBeNull();
    const serverKeyRow = await lobbyDb.query<{
      retired_at: Date | null;
      session_id: number | null;
    }>(`SELECT retired_at, session_id FROM user_keys WHERE kid = $1;`, [
      upgradedKid,
    ]);
    expect(serverKeyRow.rows[0].retired_at).not.toBeNull();
    expect(serverKeyRow.rows[0].session_id).toBeNull();

    await server.close();
  });
});
