import { beforeAll, describe, expect, test } from '@jest/globals';

import { generateUserKeyPair } from '../../src/common/crypto.ts';
import { createPatch, LobbyClient } from '../../src/library/index.ts';
import { MockEnvironment } from '../mock/environment.ts';
import { clock, createLobbyServer, lobbyDb } from '../mock/lobby.ts';

async function createAuthedSdk(
  world: MockEnvironment,
  address: string,
  baseUrl: string,
  username: string,
  alias: string,
  latency: number = 0
) {
  const uiClient = world.createClient();
  const netClient = world.createClient({ latency });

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

describe('SharedState dictionary + Proxy API & unified (seq, hlc) causal consistency', () => {
  beforeAll(async () => {
    await lobbyDb.initialized;
  }, 15_000);

  test('room.state works automatically without defineState, supports Proxy navigation, .at() reserved keys, dotted keys, delete, and eventual push', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-proxy.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-proxy-alice',
      'Alice',
      10
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-proxy-bob',
      'Bob',
      10
    );

    const created = await alice.sdk.createRoom({
      name: 'Schemaless Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    // Returning room.state from an async function must NOT hang on Proxy `then` trap!
    const getStateAsync = async () => aliceRoom.state;
    const resolvedState = await getStateAsync();
    expect(resolvedState.get()).toEqual({});

    // Direct property access, dotted keys via bracket/at, and reserved method names via .at()
    await aliceRoom.state.players['alice.smith'].score.add(10);
    await bobRoom.state.players.at('alice.smith').score.add(5);
    await aliceRoom.state.at('set').set('value-under-reserved-key');
    await aliceRoom.state.at('nested').at('push').set(123);

    // Eventual push from both peers converges identically
    await aliceRoom.state.log.push('first');
    await clock.advanceBy(20);
    await bobRoom.state.log.push('second');

    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    expect(bobRoom.state.players['alice.smith'].score.get()).toBe(15);
    expect(aliceRoom.state.players['alice.smith'].score.get()).toBe(15);
    expect(bobRoom.state.at('set').get()).toBe('value-under-reserved-key');
    expect(bobRoom.state.at('nested').at('push').get()).toBe(123);
    expect(aliceRoom.state.log.get()).toEqual(['first', 'second']);
    expect(bobRoom.state.log.get()).toEqual(['first', 'second']);

    // JSON.stringify works directly via toJSON()
    expect(JSON.parse(JSON.stringify(aliceRoom.state.players))).toEqual({
      'alice.smith': { score: 15 },
    });

    // Parent subscription fires with (node, change) when a child key is deleted
    const parentUpdates: { value: unknown; op: string; rel: string[] }[] = [];
    const unsubPlayers = bobRoom.state.players.on((node, change) => {
      parentUpdates.push({
        value: node.get(),
        op: change.op,
        rel: change.relativePath,
      });
    });
    await aliceRoom.state.players['alice.smith'].delete();
    await clock.advanceUntilIdle();
    await bobRoom.state.flush();

    expect(bobRoom.state.players.get()).toEqual({});
    expect(parentUpdates).toContainEqual({
      value: {},
      op: 'delete',
      rel: ['alice.smith'],
    });
    unsubPlayers();

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('causal ordering rejects stale transient (T1) and stale eventual (E1) updates after ordered update (O2), and drops out-of-order transient packets', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-causal.example';

    // High latency (100ms) between Alice and Bob lets us inject a stale message in flight cleanly!
    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-causal-alice',
      'Alice',
      100
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-causal-bob',
      'Bob',
      100
    );

    const created = await alice.sdk.createRoom({
      name: 'Causal Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    // O1: initialize player position at seq=1.
    await aliceRoom.state.ordered.player.pos.set({ x: 0, y: 0 });
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);
    expect(aliceRoom.state.lastSeq).toBe(1);
    expect(bobRoom.state.lastSeq).toBe(1);

    // 1. Alice (broadcaster) executes O2 (seq=2): teleports player to { x: 100, y: 100 }.
    //    Meanwhile, before O2 reaches Bob (100ms away), Bob sends T1 (baseSeq=1) -> { x: 5, y: 5 }
    //    AND E1 (baseSeq=1) -> { x: 7, y: 7 }!
    //    On Alice, O2 is already applied (seq=2), so when Bob's T1 and E1 arrive 100ms later
    //    with baseSeq=1 < orderedSeq=2, BOTH must be rejected!
    const o2Promise = aliceRoom.state.ordered.player.pos.set({
      x: 100,
      y: 100,
    });
    // Bob hasn't received O2 yet (still at lastSeq === 1)!
    expect(bobRoom.state.lastSeq).toBe(1);
    await bobRoom.state.transient.player.pos.set({ x: 5, y: 5 });
    await bobRoom.state.player.pos.set({ x: 7, y: 7 });
    await o2Promise;

    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    // Both peers converge to O2 ({ x: 100, y: 100 }); stale T1 and E1 were rejected!
    expect(aliceRoom.state.player.pos.get()).toEqual({ x: 100, y: 100 });
    expect(bobRoom.state.player.pos.get()).toEqual({ x: 100, y: 100 });

    // 2. Now that Bob has seen O2 (lastSeq === 2), a NEW transient update T2 (baseSeq=2)
    //    succeeds on both peers, while an older transient packet arriving out of order is rejected!
    expect(bobRoom.state.lastSeq).toBe(2);
    await clock.advanceBy(20);
    await bobRoom.state.transient.player.pos.set({ x: 105, y: 100 });
    await clock.advanceUntilIdle();
    expect(aliceRoom.state.player.pos.get()).toEqual({ x: 105, y: 100 });

    // Inject an out-of-order older transient packet directly on Alice's mesh with an earlier HLC.
    const olderHlc = {
      physical: aliceRoom.timeSync.now() - 5000,
      counter: 0,
      peerId: bobRoom.clientId,
    };
    aliceRoom.mesh.handleRelayMessage(bobRoom.clientId, 'transient', {
      kind: 'transient.op',
      fromClientId: bobRoom.clientId,
      fromUserId: bobRoom.userId,
      op: {
        opId: 'stale-udp-packet',
        op: 'set',
        path: ['player', 'pos'],
        value: { x: -999, y: -999 },
        baseSeq: 2,
        hlc: olderHlc,
      },
    });
    await aliceRoom.state.flush();
    expect(aliceRoom.state.player.pos.get()).toEqual({ x: 105, y: 100 });

    // 3. Transient overlay never leaks into snapshots!
    const snap = aliceRoom.state.exportSnapshot();
    expect(snap.lastSeq).toBe(2);
    // Committed value in snapshot is still O2 ({ x: 100, y: 100 }), NOT transient { x: 105, y: 100 }!
    expect(
      snap.tree.children?.player?.children?.pos?.children?.x?.baseValue
    ).toBe(100);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('ancestor ordered reset rejects stale child updates & add resets cleanly across rounds', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-ancestor.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-anc-alice',
      'Alice',
      100
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-anc-bob',
      'Bob',
      100
    );

    const created = await alice.sdk.createRoom({
      name: 'Round Reset Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    // Round 1 (O1): initialize scores.
    await aliceRoom.state.ordered.scores.set({ alice: 0, bob: 0 });
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    await aliceRoom.state.scores.alice.add(10);
    await bobRoom.state.scores.alice.add(5);
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);
    expect(aliceRoom.state.scores.alice.get()).toBe(15);
    expect(bobRoom.state.scores.alice.get()).toBe(15);

    // Round 2 (O2): Alice resets the ENTIRE `scores` parent object to `{}` (ordered seq=2).
    // Before O2 reaches Bob (100ms away), Bob sends a stale eventual add(+100) to child `scores.alice`
    // and a stale transient set on `scores.bob` — both with baseSeq=1!
    const resetPromise = aliceRoom.state.ordered.scores.set({});
    expect(bobRoom.state.lastSeq).toBe(1);
    await bobRoom.state.scores.alice.add(100);
    await bobRoom.state.transient.scores.bob.set(999);
    await resetPromise;

    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    // Both peers see clean `{}` — stale child add & transient from Round 1 were rejected!
    expect(aliceRoom.state.scores.get()).toEqual({});
    expect(bobRoom.state.scores.get()).toEqual({});

    // Now Bob (at seq=2) adds +7 in Round 2 -> cleanly produces `{ alice: 7 }`!
    await clock.advanceBy(10);
    await bobRoom.state.scores.alice.add(7);
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);
    expect(aliceRoom.state.scores.get()).toEqual({ alice: 7 });
    expect(bobRoom.state.scores.get()).toEqual({ alice: 7 });

    // Descendant ordered update (O3 on `scores.alice`) blocks stale ancestor clobber (`scores.set({})` at baseSeq=2)!
    const o3Promise = aliceRoom.state.ordered.scores.alice.set(50);
    expect(bobRoom.state.lastSeq).toBe(2);
    await bobRoom.state.scores.set({ alice: 0 });
    await o3Promise;

    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);
    expect(aliceRoom.state.scores.alice.get()).toBe(50);
    expect(bobRoom.state.scores.alice.get()).toBe(50);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('strict type checks reject push on non-arrays and add on non-numbers; un-awaited batching preserves order; (node, change) and unsubscribe work', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-batch.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-batch-alice',
      'Alice',
      15
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'state-batch-bob',
      'Bob',
      15
    );

    const created = await alice.sdk.createRoom({
      name: 'Batch & Types Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });
    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([
      aliceRoom.waitForMesh(ids),
      bobRoom.waitForMesh(ids),
    ]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    // 1. Strict type rejection for eventual, transient, and remote ordered ops.
    await aliceRoom.state.ordered.title.set('Hello');
    await clock.advanceUntilIdle();
    await bobRoom.state.flush();

    // Eventual & transient push/add on string reject immediately with TypeError.
    await expect(aliceRoom.state.title.push('bad')).rejects.toThrow(TypeError);
    await expect(aliceRoom.state.title.add(1)).rejects.toThrow(TypeError);
    await expect(
      aliceRoom.state.transient.title.push('bad')
    ).rejects.toThrow(TypeError);
    await expect(
      aliceRoom.state.transient.title.add(1)
    ).rejects.toThrow(TypeError);

    // Remote ordered push/add on a string are rejected by broadcaster Alice -> Bob's promise rejects!
    await expect(bobRoom.state.ordered.title.push('bad')).rejects.toThrow(
      TypeError
    );
    await expect(bobRoom.state.ordered.title.add(1)).rejects.toThrow(TypeError);
    expect(aliceRoom.state.title.get()).toBe('Hello');
    expect(bobRoom.state.title.get()).toBe('Hello');

    // 2. Un-awaited eventual batching: set([]) + push + push AND set({}) + nested sets
    //    apply synchronously locally and converge in exact order on remote peer!
    const p1 = aliceRoom.state.items.set([]);
    const p2 = aliceRoom.state.items.push('one');
    const p3 = aliceRoom.state.items.push('two');
    // Immediately readable synchronously without awaiting!
    expect(aliceRoom.state.items.get()).toEqual(['one', 'two']);

    const p4 = aliceRoom.state.config.set({});
    const p5 = aliceRoom.state.config.difficulty.set('hard');
    const p6 = aliceRoom.state.config.lives.add(3);
    expect(aliceRoom.state.config.get()).toEqual({
      difficulty: 'hard',
      lives: 3,
    });
    await Promise.all([p1, p2, p3, p4, p5, p6]);
    await clock.advanceUntilIdle();
    await bobRoom.state.flush();

    expect(bobRoom.state.items.get()).toEqual(['one', 'two']);
    expect(bobRoom.state.config.get()).toEqual({
      difficulty: 'hard',
      lives: 3,
    });

    // 3. Un-awaited ordered batching from a NON-broadcaster (Bob):
    //    converts `title` (previously a string!) to [] and immediately pushes 3 items without awaiting!
    const observedPushes: unknown[] = [];
    const unsubTitle = aliceRoom.state.title.on((_node, change) => {
      if (change.op === 'push' && change.relativePath.length === 0) {
        observedPushes.push(change.item);
      }
    });

    const o1 = bobRoom.state.ordered.title.set([]);
    const o2 = bobRoom.state.ordered.title.push('a');
    const o3 = bobRoom.state.ordered.title.push('b');
    const o4 = bobRoom.state.ordered.title.push('c');
    await Promise.all([o1, o2, o3, o4]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceRoom.state.flush(), bobRoom.state.flush()]);

    expect(aliceRoom.state.title.get()).toEqual(['a', 'b', 'c']);
    expect(bobRoom.state.title.get()).toEqual(['a', 'b', 'c']);
    // Observer received each pushed item incrementally via change.item!
    expect(observedPushes).toEqual(['a', 'b', 'c']);

    // 4. Stopping observation via unsubscribe() prevents further notifications.
    unsubTitle();
    await bobRoom.state.ordered.title.push('d');
    await clock.advanceUntilIdle();
    await aliceRoom.state.flush();
    expect(aliceRoom.state.title.get()).toEqual(['a', 'b', 'c', 'd']);
    expect(observedPushes).toEqual(['a', 'b', 'c']);

    // 5. Dictionary observer receives relativePath + delta so it can update a single key without reading all keys.
    const keyChanges: { key: string; op: string; delta?: number; val: unknown }[] = [];
    const unsubScores = aliceRoom.state.scores.on((node, change) => {
      if (change.relativePath.length === 1) {
        const key = change.relativePath[0];
        keyChanges.push({
          key,
          op: change.op,
          delta: change.delta,
          val: node.at(key).get(),
        });
      }
    });
    await bobRoom.state.scores.bob.add(4);
    await clock.advanceUntilIdle();
    await aliceRoom.state.flush();
    expect(keyChanges).toEqual([{ key: 'bob', op: 'add', delta: 4, val: 4 }]);
    unsubScores();

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('Transparent item-ID CRDT lists handle concurrent insert/remove/move/setItem/pop/shift cleanly', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-list.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-list-alice',
      'Alice',
      20
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-list-bob',
      'Bob',
      20
    );

    const created = await alice.sdk.createRoom({
      name: 'CRDT List Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([aliceRoom.waitForMesh(ids), bobRoom.waitForMesh(ids)]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    type Card = { suit: string; rank: string; tag?: string };
    const aliceCards = aliceRoom.defineState({ hand: [] as Card[], deck: [] as string[] });
    const bobCards = bobRoom.defineState({ hand: [] as Card[], deck: [] as string[] });

    const cardA: Card = { suit: 'spades', rank: 'A' };
    const cardB: Card = { suit: 'hearts', rank: 'A' };
    const cardB2: Card = { suit: 'hearts', rank: 'A' }; // Structurally identical to cardB!
    const cardC: Card = { suit: 'clubs', rank: 'K' };

    await aliceCards.ordered.hand.set([cardA, cardB, cardB2, cardC]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);

    // 1. Concurrent remove(itemC) on Alice + unshift(itemX) on Bob:
    //    index shift MUST NOT cause the wrong item to be deleted!
    const aliceHand = aliceCards.hand.get();
    const cardX: Card = { suit: 'diamonds', rank: '2' };
    const pRemoveC = aliceCards.hand.remove(aliceHand[3]);
    const pUnshiftX = bobCards.hand.unshift(cardX);
    await Promise.all([pRemoveC, pUnshiftX]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);

    expect(aliceCards.hand.get()).toEqual([cardX, cardA, cardB, cardB2]);
    expect(bobCards.hand.get()).toEqual([cardX, cardA, cardB, cardB2]);

    // 2. WeakMap object identity disambiguates structurally identical items:
    //    Update the 2nd Ace of Hearts via setItem and remove the 1st Ace of Hearts!
    const liveHand = aliceCards.hand.get();
    const firstHeart = liveHand[2];
    const secondHeart = liveHand[3];
    expect(firstHeart).toEqual(secondHeart);
    const taggedHeart: Card = { suit: 'hearts', rank: 'A', tag: 'second' };
    await aliceCards.hand.setItem(secondHeart, taggedHeart);
    await bobCards.hand.remove(bobCards.hand.get()[2]); // removes firstHeart
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);

    expect(aliceCards.hand.get()).toEqual([cardX, cardA, taggedHeart]);
    expect(bobCards.hand.get()).toEqual([cardX, cardA, taggedHeart]);
    expect(aliceCards.hand.has(taggedHeart)).toBe(true);
    expect(aliceCards.hand.has(firstHeart)).toBe(false);

    // 3. Concurrent remove(anchor) on Alice + insertAfter(anchor, Y) on Bob:
    //    tombstone preserves anchor position so Y still lands between cardX and taggedHeart!
    const cardY: Card = { suit: 'clubs', rank: '7' };
    const aliceA = aliceCards.hand.get()[1];
    const bobA = bobCards.hand.get()[1];
    await Promise.all([
      aliceCards.hand.remove(aliceA),
      bobCards.hand.insertAfter(bobA, cardY),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);

    expect(aliceCards.hand.get()).toEqual([cardX, cardY, taggedHeart]);
    expect(bobCards.hand.get()).toEqual([cardX, cardY, taggedHeart]);

    // 4. moveAfter moving first item after last item (cycle-free!) & concurrent moveAfter (no duplication!)
    const hNow = aliceCards.hand.get();
    await aliceCards.hand.moveAfter(hNow[0], hNow[2]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);
    expect(aliceCards.hand.get()).toEqual([cardY, taggedHeart, cardX]);
    expect(bobCards.hand.get()).toEqual([cardY, taggedHeart, cardX]);

    // Concurrent moves on the same item converge identically without duplicating it!
    const aItems = aliceCards.hand.get();
    const bItems = bobCards.hand.get();
    await Promise.all([
      aliceCards.hand.moveAfter(aItems[2], null),
      bobCards.hand.moveAfter(bItems[2], bItems[0]),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);
    expect(aliceCards.hand.get()).toEqual(bobCards.hand.get());
    expect(aliceCards.hand.get().length).toBe(3);

    // 5. insertBefore, insertAt, removeAt, moveAt
    const cardZ: Card = { suit: 'spades', rank: 'Q' };
    await aliceCards.hand.insertBefore(aliceCards.hand.get()[0], cardZ);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);
    expect(bobCards.hand.get()[0]).toEqual(cardZ);

    await aliceCards.hand.moveAt(0, 3);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);
    expect(bobCards.hand.get()[3]).toEqual(cardZ);

    await bobCards.hand.removeAt(3);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);
    expect(aliceCards.hand.get().length).toBe(3);

    // 6. Ordered pop() and shift() atomically draw distinct cards!
    await aliceCards.ordered.deck.set(['c1', 'c2', 'c3']);
    await clock.advanceUntilIdle();
    await Promise.all([aliceCards.flush(), bobCards.flush()]);

    const [drawnA, drawnB] = await Promise.all([
      aliceCards.ordered.deck.pop(),
      bobCards.ordered.deck.pop(),
    ]);
    expect(new Set([drawnA, drawnB])).toEqual(new Set(['c3', 'c2']));
    const shifted = await bobCards.ordered.deck.shift();
    expect(shifted).toBe('c1');
    const emptyPop = await aliceCards.ordered.deck.pop();
    expect(emptyPop).toBeUndefined();
    expect(bobCards.deck.get()).toEqual([]);

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('patch() and createPatch() handle nested objects, undefined deletes, null values, and resilient array patching', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-patch.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-patch-alice',
      'Alice',
      15
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-patch-bob',
      'Bob',
      15
    );

    const created = await alice.sdk.createRoom({
      name: 'Patch Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([aliceRoom.waitForMesh(ids), bobRoom.waitForMesh(ids)]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    type PlayerState = {
      name: string;
      hp: number;
      shield?: number;
      target: string | null;
      items: Array<{ id: string; qty: number }>;
    };
    const aliceState = aliceRoom.defineState<{ player?: PlayerState }>({});
    const bobState = bobRoom.defineState<{ player?: PlayerState }>({});

    await aliceState.ordered.player.set({
      name: 'Hero',
      hp: 100,
      shield: 25,
      target: 'goblin',
      items: [
        { id: 'sword', qty: 1 },
        { id: 'potion', qty: 3 },
        { id: 'torch', qty: 2 },
      ],
    });
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    // 1. Object patch preserves untouched sibling keys (name), deletes undefined (shield), and stores null (target).
    const before = aliceState.player.get()!;
    const after: PlayerState = {
      ...before,
      hp: 80,
      target: null,
      items: [before.items[0], { id: 'potion', qty: 2 }, before.items[2]],
    };
    delete after.shield;

    const generated = createPatch(before, after);
    expect(generated).toEqual({
      hp: 80,
      shield: undefined,
      target: null,
      items: { '1': { id: 'potion', qty: 2 } },
    });

    // Concurrently while Alice applies the patch, Bob unshifts a new item into `items`
    // and updates `name` — neither edit should be clobbered!
    await Promise.all([
      aliceState.player.patch(generated),
      bobState.player.patch({ name: 'Champion' }),
      bobState.player.items.unshift({ id: 'map', qty: 1 }),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);

    const finalAlice = aliceState.player.get()!;
    const finalBob = bobState.player.get()!;
    expect(finalAlice).toEqual(finalBob);
    expect(finalAlice.name).toBe('Champion');
    expect(finalAlice.hp).toBe(80);
    expect('shield' in finalAlice).toBe(false);
    expect(finalAlice.target).toBeNull();
    expect(finalAlice.items).toEqual([
      { id: 'map', qty: 1 },
      { id: 'sword', qty: 1 },
      { id: 'potion', qty: 2 },
      { id: 'torch', qty: 2 },
    ]);

    // 2. Sparse numeric-index deletion ({ 2: undefined }) & array diff patch preserving WeakMap IDs!
    await aliceState.player.items.patch({ '2': undefined }); // removes 'potion'
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(bobState.player.items.get().map((x) => x.id)).toEqual([
      'map',
      'sword',
      'torch',
    ]);

    // Array diff via createPatch removing 'sword' while Bob concurrently pushes 'ring':
    const snap = aliceState.player.get()!;
    const withoutSword = {
      ...snap,
      items: [snap.items[0], snap.items[2]],
    };
    const arrPatch = createPatch(snap, withoutSword);
    await Promise.all([
      aliceState.player.patch(arrPatch),
      bobState.player.items.push({ id: 'ring', qty: 1 }),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.player.items.get().map((x) => x.id)).toEqual([
      'map',
      'torch',
      'ring',
    ]);
    expect(bobState.player.items.get()).toEqual(aliceState.player.items.get());

    await Promise.all([aliceRoom.leave(), bobRoom.leave()]);
    await server.close();
  });

  test('Supports setMax/setMin, clamped add, toggle, OR-Sets, ifUnmodified (ABA-safe), and atomic transactions', async () => {
    const world = new MockEnvironment(clock);
    const { server } = createLobbyServer(world, {
      defaultBaseUrlApproval: 'p2p_only',
      limits: { maxCreatedUsersPerIPPerHour: 100 },
    });
    const address = await server.listen();
    const baseUrl = 'https://state-ext.example';

    const alice = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-ext-alice',
      'Alice',
      15
    );
    const bob = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-ext-bob',
      'Bob',
      15
    );

    const created = await alice.sdk.createRoom({
      name: 'Extended Primitives Room',
      visibility: 'public',
      persistenceMode: 'p2p_only',
    });

    const aliceRoom = await alice.sdk.joinRoom({ roomId: created.id });
    const bobRoom = await bob.sdk.joinRoom({ roomId: created.id });
    const ids = [aliceRoom.clientId, bobRoom.clientId];
    await Promise.all([aliceRoom.waitForMesh(ids), bobRoom.waitForMesh(ids)]);
    await Promise.all([aliceRoom.state.ready, bobRoom.state.ready]);

    const defaults = {
      highScore: 10,
      bestTime: 100,
      hp: 50,
      paused: false,
      seat: null as string | null,
      readyPlayers: new Set<string>(),
      gold: 100,
      inventory: [] as string[],
    };
    const aliceState = aliceRoom.defineState(defaults);
    const bobState = bobRoom.defineState(defaults);

    // 1. Commutative setMax / setMin in eventual mode!
    await Promise.all([
      aliceState.highScore.setMax(75),
      bobState.highScore.setMax(120),
      aliceState.bestTime.setMin(42),
      bobState.bestTime.setMin(55),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.highScore.get()).toBe(120);
    expect(bobState.highScore.get()).toBe(120);
    expect(aliceState.bestTime.get()).toBe(42);
    expect(bobState.bestTime.get()).toBe(42);

    // Lower setMax / higher setMin is a no-op; subsequent set() resets cleanly.
    await aliceState.highScore.setMax(30);
    expect(aliceState.highScore.get()).toBe(120);
    await aliceState.ordered.highScore.set(0);
    await clock.advanceUntilIdle();
    await bobState.flush();
    expect(bobState.highScore.get()).toBe(0);

    // 2. Clamped ordered add({ min, max }) and ordered toggle()
    await aliceState.ordered.hp.add(-200, { min: 0, max: 100 });
    await clock.advanceUntilIdle();
    await bobState.flush();
    expect(aliceState.hp.get()).toBe(0);
    expect(bobState.hp.get()).toBe(0);

    await bobState.ordered.hp.add(500, { min: 0, max: 100 });
    await clock.advanceUntilIdle();
    await aliceState.flush();
    expect(aliceState.hp.get()).toBe(100);
    expect(bobState.hp.get()).toBe(100);

    await aliceState.ordered.paused.toggle();
    await bobState.ordered.paused.toggle();
    await bobState.ordered.paused.toggle();
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.paused.get()).toBe(true);
    expect(bobState.paused.get()).toBe(true);

    // 3. OR-Set: add, remove, has, clear, add-wins concurrency, and late-join hydration!
    await aliceState.readyPlayers.add('alice');
    await bobState.readyPlayers.add('bob');
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.readyPlayers.has('bob')).toBe(true);
    expect(bobState.readyPlayers.get()).toEqual(new Set(['alice', 'bob']));

    // Add-wins: Alice removes 'bob' concurrently while Bob re-adds 'bob' -> 'bob' survives!
    await Promise.all([
      aliceState.readyPlayers.remove('bob'),
      bobState.readyPlayers.add('bob'),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.readyPlayers.has('bob')).toBe(true);
    expect(bobState.readyPlayers.has('bob')).toBe(true);

    // Clear removes observed entries without losing a concurrent add('carol').
    await Promise.all([
      aliceState.readyPlayers.clear(),
      bobState.readyPlayers.add('carol'),
    ]);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.readyPlayers.get()).toEqual(new Set(['carol']));
    expect(bobState.readyPlayers.get()).toEqual(new Set(['carol']));

    // 4. Version-guarded { ifUnmodified: true } prevents races & ABA transitions!
    await aliceState.ordered.seat.set(null);
    await clock.advanceUntilIdle();
    await bobState.flush();

    // ABA on Alice while Bob tries to claim with stale version:
    await expect(
      aliceState.ordered.seat.set('alice', { ifUnmodified: true })
    ).resolves.toBeUndefined();
    await aliceState.ordered.seat.set(null); // back to null (ABA!)
    // Before Bob flushes Alice's ABA, Bob still sees the old version -> ifUnmodified MUST reject!
    await expect(
      bobState.ordered.seat.set('bob', { ifUnmodified: true })
    ).rejects.toThrow(/Conflict/i);
    await clock.advanceUntilIdle();
    await bobState.flush();
    // After seeing the latest version, Bob's ifUnmodified succeeds!
    await expect(
      bobState.ordered.seat.set('bob', { ifUnmodified: true })
    ).resolves.toBeUndefined();
    expect(aliceState.seat.get()).toBe('bob');

    // 5. Atomic multi-path transaction: commits under a single seq, and rolls back completely on failure!
    const seqBeforeTx = aliceState.lastSeq;
    await aliceState.ordered.transaction((tx) => {
      tx.gold.add(-50, { min: 0 });
      tx.inventory.push('shield');
    });
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.lastSeq).toBe(seqBeforeTx + 1);
    expect(bobState.gold.get()).toBe(50);
    expect(bobState.inventory.get()).toEqual(['shield']);

    // Failing 2nd sub-op (type error pushing onto a number) MUST roll back the 1st sub-op (gold)!
    await expect(
      bobState.ordered.transaction((tx) => {
        tx.gold.add(-40, { min: 0 });
        (tx.gold as unknown as { push: (x: unknown) => Promise<void> }).push('bad');
      })
    ).rejects.toThrow(/non-array/i);
    await clock.advanceUntilIdle();
    await Promise.all([aliceState.flush(), bobState.flush()]);
    expect(aliceState.gold.get()).toBe(50);
    expect(bobState.gold.get()).toBe(50);

    // Late joiner hydrates Set + RGA List + bounds cleanly via snapshot!
    const carol = await createAuthedSdk(
      world,
      address,
      baseUrl,
      'st-ext-carol',
      'Cathy',
      15
    );
    const carolRoom = await carol.sdk.joinRoom({ roomId: created.id });
    const carolState = carolRoom.defineState(defaults);
    await carolRoom.waitForMesh([aliceRoom.clientId, bobRoom.clientId, carolRoom.clientId]);
    await carolState.ready;
    expect(carolState.readyPlayers.get()).toEqual(new Set(['carol']));
    expect(carolState.inventory.get()).toEqual(['shield']);
    expect(carolState.gold.get()).toBe(50);
    expect(carolState.bestTime.get()).toBe(42);
    expect(carolState.paused.get()).toBe(true);

    await Promise.all([aliceRoom.leave(), bobRoom.leave(), carolRoom.leave()]);
    await server.close();
  });
});
