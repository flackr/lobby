# Game Author Guide

Build multiplayer web games on top of **Lobby** without writing custom backend servers, signaling code, or WebRTC plumbing. Define your game's shared state structure, subscribe to updates, and mutate it—Lobby handles authentication, room discovery, WebRTC peer connections, cryptographic action signing, and optional server persistence automatically.

> **Complete Runnable Example:** See [`examples/chat/`](../examples/chat/index.html) ([`app.js`](../examples/chat/app.js)) for a working ~180-line P2P chat app using every SDK primitive below.

---

## 1. Load the Lobby Client SDK

You don't need to run your own Lobby server to get started—you can use the hosted Lobby server at **`https://lobby.serializer.ca/`** directly (or swap in the URL of your own self-hosted Lobby instance later).

Include the bundled SDK (`lobby.min.js`) directly from the Lobby server:

```html
<script src="https://lobby.serializer.ca/lobby.min.js"></script>
```

Or import directly in a TypeScript/ESM project:

```ts
import { LobbyClient } from './src/library/index.ts';
```

Initialize a client pointing at the Lobby server (pass `persistSession: true` so the player stays signed in across reloads):

```js
const client = new lobby.LobbyClient({
  serverUrl: 'https://lobby.serializer.ca',
  persistSession: true,
});
```

---

## 2. Authenticate the Player

Lobby uses an **OAuth authorization code + PKCE** flow so your game gets a scoped session token (and the player's synced Web Crypto signing key) without ever touching their Lobby password or account cookie.

### Option A: Redirect Flow *(Recommended Primary Flow)*

On page load, check `handleRedirectCallback()` first and fall back to `restoreSession()` (which restores and validates any saved session in `localStorage`). Trigger `startRedirectAuth()` when the player clicks **Sign In**, and call `logout()` when they click **Log Out**:

```js
// On page load: complete OAuth redirect or restore saved session
const auth =
  (await client.handleRedirectCallback()) || (await client.restoreSession());
if (auth) {
  console.log('Signed in as', auth.user.alias);
}

// On "Sign In" button click:
await client.startRedirectAuth({
  scopes: ['profile', 'rooms'],
});

// On "Log Out" button click (revokes the token on the server & clears storage):
await client.logout();
```

### Option B: Popup + `postMessage` Flow *(No Page Reload)*

```js
const auth = await client.authenticateWithPopup({
  scopes: ['profile', 'rooms'],
});
console.log('Signed in as', auth.user.alias);
```

### Scopes & Room Isolation
- **`profile`**: Read the player's alias, username, and signing key.
- **`rooms`** / **`rooms:read`**: Create, list, and join rooms **scoped to your game's `base_url`** (derived automatically from your page's origin + path excluding query parameters and hash, e.g. `https://user.github.io/my-game`, or pass `baseUrl` explicitly to broaden to a parent path prefix).
- **`friends:read`**: Read-only access to the player's unidirectional friends list.

---

## 3. Create, Discover, and Join Rooms

```js
// Create a room (generates a shareable room code automatically)
const created = await client.createRoom({
  name: 'Friday Night Match',
  visibility: 'public',         // 'public' | 'friends' | 'private'
  persistenceMode: 'p2p_only',  // 'p2p_only' | 'persisted'
  signingMode: 'all',           // 'all' | 'ordered' | 'none' (default: 'all')
});

// List visible rooms for this game
const rooms = await client.listRooms();

// Join by room ID or by shareable room code
const room = await client.joinRoom({ roomId: created.id });
// Or: const room = await client.joinRoom({ code: 'ABC123' });

// Inspect all room members (includes departed members by default so historical
// moves/messages by players who left still resolve cleanly by userId)
const allMembers = room.getMembers(); // { userId, username, alias, active, connected, leftAt, clientIds }
const activeMembers = room.getMembers({ includeLeft: false });
const author = room.getMember(someUserId);
const unsubMembers = room.onMembersChange((members) => renderMembers(members));

// Explicitly leave a room (or call client.leaveRoom(roomId) when not connected)
await room.leave();
```

### Visibility Rules
Room listings and room-code joins (`joinRoom({ code })`) are **strictly isolated per game `base_url`** — a room code created in one game (or path) can never join or collide with a room belonging to another game.

| Visibility | Listed in `listRooms()`? | Who Can Join? |
| :--- | :--- | :--- |
| **`public`** | Anyone authorized for your game | Anyone authorized for your game |
| **`friends`** | Creator + players in the creator's friends list | Creator's friends, **or** anyone with the room `code` |
| **`private`** | Creator & anyone who has joined the room (until closed/cleaned up) | Creator, previous members, or anyone with the room `code` |

### Persistence Modes & Server Operator Approval
The Lobby server operator sets a default and per-`base_url` approval policy (`denied`, `p2p_only`, `relayed`, or `persisted`):
- **`p2p_only` (direct P2P only):** Zero events saved on the server and no WebSocket message relay fallback (`signal.relay` disabled). Empty `p2p_only` rooms are automatically cleaned up shortly after all peers leave (default 5 minutes).
- **`relayed` (ephemeral + WS relay fallback, default):** Zero events saved on the server, with automatic WebSocket relay fallback if direct WebRTC between two peers fails.
- **`persisted` (async-capable):** The nominated broadcaster commits ordered events and periodic snapshots to PostgreSQL so players can close their tabs and resume days later.

### Per-Message Signing Modes & Performance Trade-offs
Every WebRTC peer link is always authenticated once at handshake time using a client-generated, non-extractable Web Crypto key (`Ed25519` when supported by the browser, with automatic fallback to `ECDSA-P256`). When creating a room, you can choose how per-message signing is applied to `SharedState` mutations via `signingMode` (works with both `p2p_only` and `persisted` rooms):
- **`'all'` *(default, recommended for persisted/competitive rooms)*:** Signs and verifies both `ordered` and `eventual` mutations (`transient` and raw `room.mesh` messages are always unsigned).
- **`'ordered'`:** Signs and verifies `ordered` mutations only; `eventual` mutations skip per-message signing and rely on the authenticated DTLS peer link.
- **`'none'`:** Handshake-only peer authentication with zero per-message signing on `ordered`, `eventual`, and `transient` — ideal for 60–90 Hz action or VR games with many peers where frame budget is tighter than broadcaster non-repudiation.

See [docs/BENCHMARKS.md](./BENCHMARKS.md) for measured Quest 3, Pixel 9, and desktop signing/verification latencies and 60 Hz frame-budget breakdowns.

---

## 4. Shared Game State

Every joined room exposes a live shared dictionary at **`room.state`** (and you can optionally set default initial values with `room.defineState(defaults)`). Navigate to any key directly as a property (`state.messages`, `state.topic`)—or via `.at(key)` for dynamic keys like emojis, usernames, or client IDs—and call operations directly on that key:

| Operation | Behavior |
| :--- | :--- |
| `.get()` | Reads the current plain JS value at this key (or the full dictionary at root `state.get()`). |
| `.set(value, opts?)` | Sets/clobbers the target key (newest `(seq, hlc)` wins). |
| `.push(item, opts?)` | Appends `item` to an array (auto-initializes `[]` if unset; rejects with `TypeError` if the target holds a non-array). |
| `.add(delta, opts?)` | Adds `delta` to a number (auto-initializes `0` if unset; rejects with `TypeError` if the target holds a non-number; resets cleanly after a newer `.set()`). |
| `.delete(opts?)` | Deletes the target key. |
| `.on((node, change) => ...)` | Subscribes to changes at this key or any nested descendant; receives the subscribed `node` and a `change` descriptor (`op`, `path`, `relativePath`, `item`, `delta`, `value`, `source`, `seq`), and returns an `unsubscribe()` function. |

### Consistency Tiers (`ordered`, `eventual`, `transient`)

Every operation defaults to **`eventual`** and can target any of Lobby's three consistency tiers via a prefix (`state.ordered.*`, `state.eventual.*`, `state.transient.*`) or `{ consistency }` option:

| Tier | Delivery & Persistence | Conflict Resolution | Best For |
| :--- | :--- | :--- | :--- |
| **`ordered`** | Sequenced by broadcaster (`seq`); persisted to PostgreSQL in `persisted` rooms | Strict global order; supersedes any older `eventual` or `transient` writes | Chat log, turns, board updates, match results |
| **`eventual`** *(default)* | Direct signed P2P broadcast; included in snapshots | Causal `(baseSeq, hlc)` comparison; rejects updates based on stale ordered state | Room topic, emoji reactions, votes, scores |
| **`transient`** | Unreliable, unordered WebRTC channel; **never** persisted or snapshotted | Causal `(baseSeq, hlc)` comparison; rejects stale/out-of-order packets | Typing indicators, mouse cursors, aiming |

### Example (from `examples/chat/app.js`)

```js
// room.state works immediately; defineState() optionally configures default values
const state = room.defineState({
  messages: [],
  topic: 'General',
  reactions: {},
  presence: {},
});

// Subscribe directly on keys: callbacks receive (node, change) and return an unsubscribe function.
// Inspecting `change` avoids re-reading an entire array or dictionary when only one item/key changed:
const unsubMessages = state.messages.on((node, change) => {
  if (change.op === 'push' && change.relativePath.length === 0) {
    appendMessage(change.item);
  } else {
    renderMessages(node.get() || []);
  }
});
const unsubReactions = state.reactions.on((node, change) => {
  if (change.relativePath.length === 1) {
    const emoji = change.relativePath[0];
    updateReactionCount(emoji, node.at(emoji).get());
  } else {
    renderReactions(node.get() || {});
  }
});
const unsubTopic = state.topic.on((node) => renderTopic(node.get()));
const unsubPresence = state.presence.on((node) => renderTyping(node.get()));

// Wait for initial hydration (from PostgreSQL in persisted rooms, or broadcaster over WebRTC in p2p_only rooms)
await state.ready;

// Stop observing whenever a UI view unmounts or the player leaves:
unsubMessages();
unsubReactions();
unsubTopic();
unsubPresence();
```

### Mutating State, Batching & Confirmation Promises

```js
// Ordered append — resolves once sequenced by the broadcaster (and persisted in persisted rooms)
await state.ordered.messages.push({ alias: 'Alice', text: 'Hello!' });

// Atomic multi-path transaction — commits related keys under a single ordered seq:
await state.ordered.transaction((tx) => {
  tx.scores.at(playerId).set(nextScore);
  tx.match.set({ ...match, activeTurn: nextPlayer }, { ifUnmodified: true });
});

// Eventual assignment (default) applies locally right away so chained reads/writes work synchronously,
// while the returned promise resolves once at least the broadcaster receives & acknowledges it:
state.players.set({});
state.players.alice.set({ score: 0 });
await state.players.alice.score.add(10);
console.log(state.players.alice.score.get()); // 10

// Transient — fire-and-forget over unreliable WebRTC data channel (game cleans up keys as needed)
state.transient.presence.at(room.clientId).set({ alias: 'Alice', typing: true });
```

#### Error Handling & Settlement Guarantees
You do **not** need custom timeout or retry loops around `state.ordered.*` or `state.eventual.*` writes:
- Lobby tracks unacknowledged `ordered` and `eventual` mutations (`opId`-deduplicated, with coalesced cumulative sequence acks for `eventual` bursts), re-flushes them automatically on reconnect or broadcaster handoff, and detects/recovers silently stalled WebRTC connections instead of hanging.
- If the room permanently disconnects (`connectionStatus === 'disconnected'`) or `room.leave()` is called, all pending `ordered` and `eventual` promises immediately reject with `lobby.RoomDisconnectedError` so your `try / finally` guards always run.
- If a write conflicts with newer state (e.g., `{ ifUnmodified: true }` mismatch, a parent object was replaced/deleted, or a newer ordered write superseded an eventual op), the promise rejects with `lobby.StateConflictError` (distinct from disconnect errors).

```js
try {
  await state.ordered.at('match').at('activeTurn').set(nextPlayer, { ifUnmodified: true });
} catch (err) {
  if (err instanceof lobby.StateConflictError) {
    // State changed concurrently (e.g., parent replaced or turn already advanced) — re-read and continue
  } else if (err instanceof lobby.RoomDisconnectedError) {
    // Handled by global room.onConnectionChange('disconnected') UI
  } else {
    throw err;
  }
}
```

---

## 5. Opt-In Voice Chat & Spatial Audio

Voice chat is **disabled by default**—your game decides when to request microphone access and connect voice via `room.voice`:

```js
// Connect voice when the player clicks "Join Voice" (or { receiveOnly: true } to listen without a mic)
await room.voice.connect({
  mode: 'voice-activity', // 'voice-activity' | 'push-to-talk' | 'open'
  vadThreshold: 0.02,     // RMS threshold (0..1) for voice activation
  vadHoldMs: 300,         // Hangover time (ms) before closing the mic gate
});

// Transmission controls
room.voice.setMuted(true);                  // Mute / unmute local microphone
room.voice.setMode('push-to-talk');         // Switch between 'voice-activity', 'push-to-talk', 'open'
room.voice.setPushToTalkActive(true);       // Open mic while PTT key/button is held

// Per-participant volume, mute, and manual stereo pan (-1 left .. +1 right)
room.voice.setMasterVolume(1.0);
room.voice.setPeerAudio(peerClientId, { volume: 0.8, muted: false, pan: -0.5 });

// 2D / 3D Spatial audio (automatic left/right panning + distance fade-out)
room.voice.setSpatialConfig({
  distanceModel: 'linear', // 'linear' | 'inverse' | 'exponential'
  refDistance: 1,
  maxDistance: 20,
  rolloffFactor: 1,
});
room.voice.setListenerPosition({ x: 0, y: 0, z: 0, forwardX: 0, forwardY: 0, forwardZ: -1 });
room.voice.setPeerPosition(peerClientId, { x: 6, y: 0, z: -8 });

// Subscribe to participant voice status, local state, and mic input levels
room.voice.on('participants', (peers) => renderParticipants(peers));
room.voice.on('level', (rms, speaking) => renderMicMeter(rms, speaking));

// Disconnect voice (also runs automatically on room.leave())
room.voice.disconnect();
```

---

## 6. Player Preferred Colour & Avatars (2D & 3D)

Players can configure a **preferred colour** (validated `#rrggbb` hex) and a lightweight **parametric avatar** on their Lobby profile page (`/profile` -> **Edit Avatar**). Lobby automatically delivers both `preferredColor` and `avatar` to games for the local player and all room members:

```js
// Local player (after login / restoreSession):
const myColor = client.session.user.preferred_color || lobby.DEFAULT_PREFERRED_COLOR;
const myAvatar = client.session.user.avatar; // null renders the neutral default using myColor

// Room members (active, offline, or departed):
const member = room.getMember(userId);
const playerColor = member?.preferredColor || lobby.DEFAULT_PREFERRED_COLOR;
```

### 2D Games: Drawing into Your Own Canvas, Portraits, or Talking Heads

Draw any player's avatar directly into a sub-rectangle of your game's existing `CanvasRenderingContext2D` without clearing the rest of the canvas:

```js
// Inside your main 2D game render loop:
lobby.renderAvatar2D(ctx, member.avatar, {
  preferredColor: member.preferredColor,
  x: player.x - 24,
  y: player.y - 24,
  size: 48, // or width / height
  circular: true,
  background: 'transparent', // or 'auto' for a subtle badge backdrop
  expression: { mouthOpen: player.voiceLevel },
});
```

Or use the convenience helpers for standalone UI elements:

```js
// Static PNG data URL for <img> tags / scoreboards:
img.src = lobby.renderAvatarToDataUrl(member.avatar, {
  preferredColor: member.preferredColor,
  size: 128,
  circular: true,
});

// Standalone voice-reactive <canvas> talking head:
const head = lobby.createTalkingHead(canvas, member.avatar, {
  preferredColor: member.preferredColor,
  circular: true,
});
head.setAudioLevel(voiceLevel); // 0..1
```

### 3D Games (Three.js & WebXR)

Pass your game's existing `THREE` module to `lobby.createThreeAvatar` (so `lobby.min.js` stays zero-dependency and shares cached low-poly unit geometries across all players):

```js
const avatarCtrl = lobby.createThreeAvatar(THREE, member.avatar, {
  preferredColor: member.preferredColor,
  lowPowerMaterial: true, // Uses MeshLambertMaterial for Quest / mobile WebXR
  scale: 0.35,
});

playerNode.add(avatarCtrl.group);

// Rotate head independently of shoulders/body (e.g. from VR headset pose):
avatarCtrl.headGroup.quaternion.copy(remoteHeadQuat);

// Animate mouth & moustache live from voice chat (updates face meshes only):
avatarCtrl.setAudioLevel(voiceLevel);

// Smoothly fade nearby players out without sorting glitches or face resets:
avatarCtrl.setOpacity(distanceAlpha);

// Clean up materials when the player leaves:
avatarCtrl.dispose();
```

For non-Three.js engines (Babylon, PlayCanvas, custom WebGL), call `lobby.buildAvatarParts(avatar, preferredColor, { mouthOpen, blink })` to receive the flat array of low-poly primitives (`shape`, `group`, `position`, `rotation`, `scale`, `color`, `roughness`). The stored `avatar` schema is versioned (`{ type: 'parametric', version: 1, ... }`) and the controller interface (`group`, `headGroup`, `bodyGroup`, `setExpression`, `setAudioLevel`, `setOpacity`, `update`, `dispose`) is designed so future formats such as `.vrm` can plug into the same API.

---

## 7. Broadcaster Failover, Leaving & Scaling Options

- **Automatic Broadcaster Failover:** If the current broadcaster disconnects, Lobby promotes another connected peer (`epoch + 1`) and retries in-flight ordered mutations transparently. Listen to `room.onBroadcasterChange((clientId, epoch) => ...)` if you want to display host status.
- **Leaving Cleanly:** Call `await room.leave()` when the player exits to close WebRTC connections and notify peers.
- **Optional Scaling Settings** on `new LobbyClient({ ... })`:
  - `broadcasterOnlyWs: true` — non-broadcaster peers detach their server WebSocket once connected to the peer mesh and reconnect automatically only if the broadcaster drops.
  - `keepAwake: false` — opt out of the automatic Screen Wake Lock (`navigator.wakeLock.request('screen')`) while joined in a room (defaults to `true` so mobile games stay awake; set `false` on `LobbyClient` or `joinRoom({ keepAwake: false })` for non-gaming apps like shared documents that prefer letting the screen sleep and resyncing on wake; also toggleable via `room.setKeepAwake(bool)`).
  - `meshDisconnectedGraceMs` — grace window (ms, default `5000`) allowing transient WebRTC `'disconnected'` ICE blips to self-heal before tearing down the peer connection.
  - `confirmationStallTimeoutMs` — stall threshold (ms, default `4000` in browsers/Node) before an unacknowledged `ordered` or `eventual` write triggers dead-channel teardown and broadcaster recovery.
  - `eventualAckCoalesceMs` — broadcaster coalescing window (ms, default `16` in browsers/Node) for batching multiple `eventual.op`s from a peer into a single cumulative `eventual.ack { upToSeq }`.
  - `partialMeshThreshold` & `partialMeshDegree` — switches rooms larger than the threshold from a full mesh to a bounded k-connected peer overlay with signed multi-hop forwarding.
  - `snapshotIntervalMs` & `snapshotEventThreshold` — tunes how often the broadcaster persists snapshots in `persisted` rooms.
- **Bringing Your Own TURN Server (Unrestricted by Server Policy):**
  - If the Lobby server has a TURN server configured, it automatically supplies ephemeral TURN credentials for allowed subsystems (default: `data` and `audio`, not `video`) using Standard ICE.
  - Game/app authors can also supply their own TURN server(s) via `turnServers` (either a static `RTCIceServer[]` array or an async provider callback) on `new LobbyClient({ ... })` or `client.joinRoom({ ... })`. Application-provided `turnServers` are merged with default STUN servers and are **never restricted** by the Lobby server's `base_url` TURN policy:
  ```js
  const client = new lobby.LobbyClient({
    serverUrl: 'https://lobby.serializer.ca',
    // Static TURN config or async callback fetching fresh credentials from your own backend:
    turnServers: async () => {
      const res = await fetch('/api/my-turn-credentials');
      return await res.json(); // RTCIceServer[]
    },
    // Optional: restrict which subsystems use your TURN server (all default to true):
    turnScope: { data: true, audio: true, video: true },
  });
  ```

---

## 8. Running the Chat Example

The chat example in `examples/chat/` loads the SDK from `https://lobby.serializer.ca/lobby.min.js` and defaults to `https://lobby.serializer.ca`, so it works standalone without building or running a local Lobby server:

1. Serve `examples/chat/` over HTTP (required for OAuth redirects and WebRTC):
   ```bash
   npx serve examples/chat -l 8080
   ```
2. Open `http://localhost:8080/` in two browser windows, sign in as two users (or guests), create a room in one window, and join by room list or code in the other!

> **Testing against a local self-hosted Lobby server:** If you prefer to run your own server (`npm run build && npm run initialize && npm run start`), add your local origin (e.g. `ALLOWED_ORIGINS=http://localhost:8080`) in `.env`, set the **Lobby Server** input in the chat UI to `http://localhost:8000`, and (if testing local SDK changes) swap the `<script>` tag in `examples/chat/index.html` to `../../dist/lobby.min.js`.

---

## 9. Testing Your Game Deterministically

`LobbyClient` accepts injected `fetch`, `WebSocket`, `RTCPeerConnection`, `clock`, `crypto`, `getUserMedia`, and `createAudioContext` implementations, so you can test multi-player game logic and voice chat deterministically in a single Jest test with `MockEnvironment` and `MockClock`—no real browser, microphone, sockets, or timers required. See [`test/library/helpers.test.ts`](../test/library/helpers.test.ts), [`test/library/lobby.test.ts`](../test/library/lobby.test.ts), and [`test/library/voice.test.ts`](../test/library/voice.test.ts) for examples.
