# Game Author Guide

Build multiplayer web games on top of **Lobby** without writing custom backend servers, signaling code, or WebRTC plumbing. Define your game's shared state structure, subscribe to updates, and mutate it—Lobby handles authentication, room discovery, WebRTC peer connections, cryptographic action signing, and optional server persistence automatically.

> **Complete Runnable Example:** See [`examples/chat/`](../examples/chat/index.html) ([`app.js`](../examples/chat/app.js)) for a working ~180-line P2P chat app using every SDK primitive below.

---

## 1. Load the Lobby Client SDK

Include the bundled SDK (`lobby.min.js`) from your Lobby server (which serves `dist/` statically) or copy `dist/lobby.min.js` into your game:

```html
<script src="https://your-lobby-server.example/lobby.min.js"></script>
```

Or import directly in a TypeScript/ESM project:

```ts
import { LobbyClient, State } from './src/library/index.ts';
```

Initialize a client pointing at your Lobby server (pass `persistSession: true` so the player stays signed in across reloads):

```js
const client = new lobby.LobbyClient({
  serverUrl: 'https://your-lobby-server.example',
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
- **`rooms`** / **`rooms:read`**: Create, list, and join rooms **scoped to your game's `base_url`** (derived automatically from your origin, or pass `baseUrl` for path-scoped apps like `https://user.github.io/my-game`).
- **`friends:read`**: Read-only access to the player's unidirectional friends list.

---

## 3. Create, Discover, and Join Rooms

```js
// Create a room (generates a shareable room code automatically)
const created = await client.createRoom({
  name: 'Friday Night Match',
  visibility: 'public',         // 'public' | 'friends' | 'private'
  persistenceMode: 'p2p_only',  // 'p2p_only' | 'persisted'
});

// List visible rooms for this game
const rooms = await client.listRooms();

// Join by room ID or by shareable room code
const room = await client.joinRoom({ roomId: created.id });
// Or: const room = await client.joinRoom({ code: 'ABC123' });
```

### Visibility Rules
| Visibility | Listed in `listRooms()`? | Who Can Join? |
| :--- | :--- | :--- |
| **`public`** | Anyone authorized for your game | Anyone authorized for your game |
| **`friends`** | Creator + players in the creator's friends list | Creator's friends, **or** anyone with the room `code` |
| **`private`** | Creator & current members only | Anyone with the room `code` |

### Persistence Modes & Server Operator Approval
The Lobby server operator sets a default and per-`base_url` approval policy (`denied`, `p2p_only`, or `persisted`):
- **`p2p_only` (ephemeral):** Zero events saved on the server. State lives exclusively among connected peers (late joiners fetch a live snapshot directly from the broadcaster over WebRTC) and resets once everyone leaves.
- **`persisted` (async-capable):** The nominated broadcaster commits ordered events and periodic snapshots to PostgreSQL so players can close their tabs and resume days later.

---

## 4. Define Shared State

Declare your game's shared state with `room.defineState(schema)` using the consistency primitive that fits each field:

| Primitive | Mutator | Ordering & Consistency | Persisted? | Best For |
| :--- | :--- | :--- | :--- | :--- |
| `State.ordered(initial)` | `await state.set(field, value)` | Strict global broadcaster order (`seq`) | Yes (in `persisted` rooms) | Game phase, board state, turn index |
| `State.orderedList(initial)` | `await state.push(field, item)` | Strict global broadcaster append (safe under concurrency) | Yes (in `persisted` rooms) | Chat messages, move log, event feed |
| `State.lww(initial)` | `await state.set(field, value)` | Eventually consistent Last-Write-Wins (server-anchored HLC) | In snapshots | Room topic, banner, player status |
| `State.counterMap()` | `await state.add(field, key, delta)` | Eventually consistent commutative sums (deduplicated) | In snapshots | Votes, emoji reactions, score tallies |
| `State.transient()` | `state.sendTransient(field, value)` | Unreliable, unordered WebRTC channel (per-peer map) | **Never** | Typing indicators, mouse cursors, aiming |

### Example Schema (from `examples/chat/app.js`)

```js
const state = room.defineState({
  messages: lobby.State.orderedList([]),
  topic: lobby.State.lww('General'),
  reactions: lobby.State.counterMap(),
  presence: lobby.State.transient(),
});

// Subscribe to reactive updates (fires for local, remote, snapshot, and replay updates)
state.on('change:messages', (messages) => renderMessages(messages));
state.on('change:topic', (topic) => renderTopic(topic));
state.on('change:reactions', (reactions) => renderReactions(reactions));
state.on('change:presence', (presenceMap) => renderTyping(presenceMap));

// Wait for initial hydration (from PostgreSQL in persisted rooms, or broadcaster over WebRTC in p2p_only rooms)
await state.ready;
```

### Mutating State & Confirmation Promises

All non-transient mutations return a **Promise** that resolves once confirmed:

```js
// Ordered append — resolves after broadcaster orders (and server persists in persisted rooms)
await state.push('messages', { alias: 'Alice', text: 'Hello!' });

// LWW assignment — anchored to synchronized server time (HLC)
await state.set('topic', 'Tournament Round 1');

// Commutative addition — converges identically regardless of arrival order
await state.add('reactions', '🔥', 1);

// Transient — fire-and-forget over unreliable WebRTC data channel
state.sendTransient('presence', { alias: 'Alice', typing: true });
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

## 6. Broadcaster Failover, Leaving & Scaling Options

- **Automatic Broadcaster Failover:** If the current broadcaster disconnects, Lobby promotes another connected peer (`epoch + 1`) and retries in-flight ordered mutations transparently. Listen to `room.onBroadcasterChange((clientId, epoch) => ...)` if you want to display host status.
- **Leaving Cleanly:** Call `await room.leave()` when the player exits to close WebRTC connections and notify peers.
- **Optional Scaling Settings** on `new LobbyClient({ ... })`:
  - `broadcasterOnlyWs: true` — non-broadcaster peers detach their server WebSocket once connected to the peer mesh and reconnect automatically only if the broadcaster drops.
  - `partialMeshThreshold` & `partialMeshDegree` — switches rooms larger than the threshold from a full mesh to a bounded k-connected peer overlay with signed multi-hop forwarding.
  - `snapshotIntervalMs` & `snapshotEventThreshold` — tunes how often the broadcaster persists snapshots in `persisted` rooms.

---

## 7. Running the Chat Example Locally

1. Build the SDK bundle and start the Lobby server:
   ```bash
   npm run build
   npm run initialize
   npm run start
   ```
2. Add your local game origin (e.g. `ALLOWED_ORIGINS=http://localhost:8080`) in `.env` if serving the example on a different port, and ensure `DEFAULT_BASE_URL_APPROVAL=p2p_only` (or `persisted` to test async chat persistence).
3. Serve the repository root (or `examples/chat/`):
   ```bash
   npx serve . -l 8080
   ```
4. Open `http://localhost:8080/examples/chat/` in two browser windows, sign in as two users (or guests), create a room in one window, and join by room list or code in the other!

---

## 8. Testing Your Game Deterministically

`LobbyClient` accepts injected `fetch`, `WebSocket`, `RTCPeerConnection`, `clock`, `crypto`, `getUserMedia`, and `createAudioContext` implementations, so you can test multi-player game logic and voice chat deterministically in a single Jest test with `MockEnvironment` and `MockClock`—no real browser, microphone, sockets, or timers required. See [`test/library/helpers.test.ts`](../test/library/helpers.test.ts), [`test/library/lobby.test.ts`](../test/library/lobby.test.ts), and [`test/library/voice.test.ts`](../test/library/voice.test.ts) for examples.
