# Lobby Architecture Design

This document describes the target architecture of the **Lobby** multiplayer backend, signaling layer, peer-to-peer synchronization protocol, and client SDK.

> **Status:** Living design document. Several subsystems described below are planned or partially implemented—see [PLAN.md](./PLAN.md) for current progress and phased rollout.

---

## 1. System Overview

Lobby provides a **hybrid client-server and peer-to-peer multiplayer platform** that lets web games share real-time and asynchronous game state as if they were writing to a shared serverless database, while routing live updates peer-to-peer over WebRTC.

```mermaid
flowchart TB
    subgraph Clients["Game Clients (Browser / dist/lobby.min.js)"]
        P1["Peer A (Broadcaster)"]
        P2["Peer B"]
        P3["Peer C"]
        P1 <-->|"WebRTC DataChannels<br/>(Ordered, Eventual, Transient)"| P2
        P1 <-->|"WebRTC DataChannels"| P3
        P2 <-->|"WebRTC DataChannels"| P3
    end

    subgraph Server["Lobby Server (Node.js)"]
        HTTP["HTTP API<br/>Auth, OAuth, Rooms, Friends, Snapshots"]
        WS["WebSocket Signaling<br/>Versioned Wire Protocol"]
        Jobs["Scheduled Cleanup & Stats<br/>(ClockAPI-driven)"]
    end

    DB[("PostgreSQL<br/>Users, Keys, Sessions, Rooms,<br/>Events, Snapshots, Friends")]
    SMTP["SMTP Transport"]

    P1 <-->|"WS (Signaling + Event Persistence)"| WS
    P2 -.->|"WS (Join/Discovery;<br/>optional long-term)"| WS
    P3 -.->|"WS (Join/Discovery;<br/>optional long-term)"| WS
    Clients <-->|"HTTPS / Scoped Token"| HTTP
    HTTP --> DB
    WS --> DB
    Jobs --> DB
    HTTP --> SMTP
```

### Core Design Principles
- **Peer-to-peer first, optional server-backed durability:** Live gameplay runs over WebRTC data channels for low latency and minimal server bandwidth. Rooms can run either in **peer-only mode** (no server-side events stored; state is owned entirely by currently connected players) or in **persisted mode** (ordered events and periodic snapshots stored in PostgreSQL for asynchronous gameplay), controlled by operator-configured `base_url` approval policies.
- **Shared-state developer ergonomics:** Games declare and mutate a shared state structure (similar to a serverless real-time database) and receive reactive update notifications and confirmation promises, without manually managing WebRTC or conflict resolution.
- **Cryptographically verifiable identity:** Every user generates a Web Crypto key pair on the client during registration and syncs it securely through Lobby so peers and the server can verify peer authenticity and action authorship even across relayed hops.
- **Deterministic testability:** Every component (server, signaling, crypto, client SDK, timers, storage) accepts injected interfaces so multi-client + server scenarios run deterministically in-process under `MockEnvironment` and `MockClock`.

---

## 2. Authentication & Delegated Authorization

Lobby separates **first-party account sessions** (on the Lobby web UI origin) from **third-party game sessions** (games embedding `lobby.min.js` on external origins).

### 2.1 First-Party Account Sessions
- Users can register with username/password (optional email verification), sign in, or continue as a **guest** (auto-assigned `user-<id>` username, `NULL` email/password, alias subject to `safe_names` when enabled).
- First-party Lobby UI sessions use `HttpOnly; Secure; SameSite=Strict` cookies (`sessionid`) on the Lobby origin.

### 2.2 Third-Party Game Authorization (Auth Code Flow)
Games hosted on external origins authenticate players without ever seeing the user's Lobby cookie or password:

1. **Authorization Request:**
   - **Primary flow (Redirect):** The game redirects the player to Lobby's authorization endpoint (`/#authorize` / `/oauth/authorize`) with `redirect_uri`, `scope`, `state`, and optional PKCE (`code_challenge`, `code_challenge_method=S256`).
   - **Alternate flow (Popup + `postMessage`):** Games that want to avoid a full page reload can open the same authorization URL in a popup window; upon approval, Lobby sends the authorization code back to `window.opener` via `postMessage` targeting the validated `redirect_uri` origin.
2. **Consent & Auth Code Issuance:**
   - The user approves the requested scopes (or signs in as a guest).
   - Lobby generates a short-lived, single-use **authorization code** bound to `(user_id, base_url/origin, scopes, redirect_uri, code_challenge, expires_at)`.
3. **Token / Scoped Session Exchange:**
   - The game exchanges the auth code (plus PKCE `code_verifier` if used) at `POST /api/auth/token` for a **scoped session token** (stored in `sessions` with its bound `url` / `base_url` and granted `scopes`).
   - API calls from the game send `Authorization: Bearer <token>` (avoiding cross-origin cookie/CSRF issues).
4. **Scope & Room Isolation:**
   - Every scoped session is associated with its authorized **app `base_url`** and **scopes** (e.g., `profile`, `rooms`, `rooms:read`, `friends:read`).
   - Room listing, creation, lookup, and joining endpoints enforce that a scoped token can only view and interact with rooms belonging to its authorized `base_url` / scope (except when joining by explicit room code if permitted by scope).

```mermaid
sequenceDiagram
    participant Game as Game Origin (lobby.min.js)
    participant LobbyUI as Lobby UI (Redirect or Popup)
    participant API as Lobby Server

    Game->>LobbyUI: Open /#authorize?redirect_uri=...&scope=profile+rooms&state=...
    LobbyUI->>API: User logs in / consents (First-party cookie)
    API-->>LobbyUI: Issue short-lived auth_code (bound to user, base_url, scope)
    LobbyUI-->>Game: Redirect ?code=...&state=... (or window.opener.postMessage)
    Game->>API: POST /api/auth/token (code, redirect_uri, code_verifier)
    API-->>Game: { token, user, publicKey, privateKey, serverTime }
    Game->>API: GET /api/rooms (Authorization: Bearer <token>)
    API-->>Game: Rooms scoped to token's base_url & visibility rules
```

---

## 3. Cryptographic Identity & Peer Authenticity

To prevent peer impersonation in P2P meshes and guarantee that relayed actions genuinely came from the claimed player, Lobby uses the **Web Crypto API (`SubtleCrypto`)**.

### 3.1 Key Generation, Storage & Distribution
- **Algorithm:** Asymmetric signing key pair (e.g., **ECDSA P-256** with SHA-256 for universal browser and Node.js Web Crypto support, versioned via `algorithm` and key ID `kid` for future upgrades such as Ed25519).
- **Client-Generated, Server-Synced Key Pair:**
  - **During registration**, the client generates the user's Web Crypto key pair locally (`crypto.subtle.generateKey(...)`) and exports the public and private JWK to pass to the server as part of the registration payload (for both standard accounts and guest registrations).
  - The server validates that the submitted public and private keys are well-formed and match (e.g., via key validation / proof-of-possession), stores the public key (`public_key_jwk`) in PostgreSQL for distribution to room peers, and encrypts the private key at rest (using a server master key from environment/KMS).
  - On subsequent logins or token exchanges from any device, browser, or tab, the server **returns the encrypted user's private key to the authenticated user** over TLS, where the client imports it into Web Crypto (`extractable: false` in memory when possible).
  - This ensures every connection for a given user automatically shares the same signing identity without requiring out-of-band key transfer between devices.
- **Key Rotation:** Keys are identified by `kid` in a `user_keys` table so a client can generate and upload a replacement key pair without invalidating verification of older persisted events.

### 3.2 How Keys Are Used
1. **Peer Connection Authenticity:**
   - When two peers establish a WebRTC connection, each peer knows the other's `user_id` and `public_key` from the Lobby server (or signed peer directory).
   - Over the newly opened data channel, peers exchange a lightweight challenge-response handshake (signing a random nonce + room ID + peer IDs + optional SDP fingerprint) to prove possession of the private key corresponding to their `user_id`.
2. **Signed Actions & Events:**
   - Every ordered or eventually consistent mutation carries `{ senderId, keyId, payloadHash/canonicalPayload, signature }`.
   - Receiving peers and the broadcaster verify signatures before applying or ordering an action.
   - When the broadcaster posts ordered events back to the Lobby server, the server can independently verify the originator's signature—ensuring **a malicious broadcaster cannot forge actions on behalf of another player**.

---

## 4. WebSocket Signaling & Versioned Wire Protocol

### 4.1 Connection & Authentication
- Authentication is performed **as part of establishing the WebSocket connection** rather than leaving unauthenticated sockets open:
  - Clients connect to e.g. `wss://<lobby-host>/ws?v=1&token=<ws-token>` (or `Sec-WebSocket-Protocol: lobby.v1, auth.<token>`), where `<ws-token>` is the scoped session token or a short-lived WebSocket ticket obtained from the HTTP API.
  - Non-browser clients / same-origin clients may also authenticate via `Authorization` or session cookie on the HTTP upgrade request.
- The server validates the protocol version and token during the upgrade/connection handshake:
  - If the protocol version is unsupported, the server fails the connection immediately with a dedicated close code (e.g., `4000 Unsupported Protocol Version`) and structured reason so the client can prompt a reload/upgrade.
  - On success, the server sends a `welcome` message containing `{ protocolVersion, serverTime, clientId, userId }`.

### 4.2 Wire Protocol Envelope
All messages use a compact JSON envelope (extensible to binary/CBOR in a future protocol version):

```json
{
  "v": 1,
  "type": "room.signal",
  "id": "req-42",
  "roomId": 101,
  "payload": { ... }
}
```

Core message categories (v1):
- **Session, Time Sync & Idle Keepalive:** `welcome`, `ping` / `pong` (carrying integer-ms `clientSendTime`, `serverTime`, and room-scoped `roomTime`, plus optional piggybacked broadcaster `stats`), `error`. After the initial join sync, clients use an idle-reset keepalive timer (default 45s in browsers) so WebSocket `ping` frames are only sent when the socket has been completely idle.
- **Room Membership, Presence & Metadata:** `room.join`, `room.joined` (returns current peer list, peer public keys, current broadcaster + epoch, room `play_time_ms`, latest snapshot pointer), `room.leave`, `room.detach` (allows non-broadcasters to drop their server WS while staying on the P2P mesh), `room.update` (broadcaster persists synced `room.description`), `room.peer_joined`, `room.peer_left`.
- **WebRTC Signaling & Relay:** `signal.offer`, `signal.answer`, `signal.ice` (addressed to a target `peerId` / `clientId`), and `signal.relay` (WS fallback when direct WebRTC fails).
- **Broadcaster Coordination & Persistence:** `broadcaster.assigned` (`{ broadcasterClientId, epoch }`), `broadcaster.claim`, `broadcaster.transfer` (`{ targetClientId, epoch, reason }`), `events.commit` (broadcaster submits ordered batch to server), `events.committed` (server confirms persistence + assigned DB sequence range), `snapshot.commit`, and legacy `stats.report` (superseded by piggybacking `stats` + `rankedPeers` on broadcaster `ping`).

---

## 5. Peer Topology, Broadcaster Model & Failover

### 5.1 Topology Evolution
- **Phase 1 — Full Mesh:** Every active peer in a room establishes a WebRTC `RTCPeerConnection` to every other active peer. Simple, minimal hops, ideal for typical lobby games (2–12 players).
- **Phase 2 — Partial Mesh (k-Connected Overlay):** For larger rooms, each peer maintains direct WebRTC connections to at least `k` peers (target degree with redundancy). Messages are forwarded across the overlay with deduplication (`eventId`) and originator signatures verifying authenticity across hops.
- **Fallback Relay:** If direct WebRTC fails (strict symmetric NAT/firewall without TURN), peers can fall back to relaying signaling/events via the WebSocket server or a configured TURN server.

### 5.2 Broadcaster Nomination & Failover
- Each active room has at most one nominated **broadcaster** at a given **monotonic `epoch`** (stored/tracked by the server).
- **Initial nomination:** When the first active peer joins an empty room, the server nominates it as broadcaster (`epoch = N + 1`).
- **Ordered event persistence:** In **`persisted`** rooms, only the broadcaster for the current `epoch` is authorized to submit `events.commit` and `snapshot.commit` to the server. In **`p2p_only`** rooms, the broadcaster still orders events for active peers and serves live snapshots over WebRTC to late joiners, but does **not** persist events or snapshots to the server.
- **Long-term WS offloading:**
  - Initially, all peers maintain a WebSocket connection for signaling and presence.
  - Long-term, once a non-broadcaster peer has joined the mesh and received peer connections, **only the broadcaster needs to maintain a persistent WebSocket connection to the Lobby server**. Other peers can disconnect their WS and reconnect on demand (e.g., if they lose contact with the broadcaster and need to request/claim a new broadcaster epoch, or to discover newly joining peers relayed through the broadcaster).
- **Connectivity-Aware Broadcaster Election & Anti-Flap Hysteresis:** Using the shared connectivity scoring engine (`src/common/connectivity.ts`) fed by the pairwise P2P RTT matrix and direct-vs-relayed peer graph (Section 6.2), the active broadcaster periodically evaluates whether another peer has strictly higher direct reachability (fewer server-relayed edges) or substantially lower average pairwise RTT to the room (default: **≥ 30% AND ≥ 30 ms** lower). To prevent disruptive flapping, live transfers require **both** a sustained confirmation streak (default **3** consecutive evaluations) **and** a cooldown window since the last broadcaster change (default **60 s**, enforced on both client and server). When satisfied, the broadcaster sends `broadcaster.transfer` to the server, which atomically increments `epoch` and broadcasts `broadcaster.assigned` to the room with zero split-brain.
- **Failover:** The broadcaster also piggybacks its connectivity-ranked backup peers (`rankedPeers`) onto periodic `ping` stats reports. If the broadcaster abruptly disconnects or misses heartbeats, the server increments `epoch`, nominates the highest-ranked remaining connected peer (falling back to insertion order), and notifies the room. Any stale broadcaster attempting to commit under an old `epoch` is rejected by the server (`409 Stale Epoch`).

### 5.3 Media Resilience: P2P Retry & Peer-to-Peer Track Relaying
- **Direct Media Retry over `PeerMesh`:** `VoiceChat` (`__lobbyVoice`) and `VideoChat` (`__lobbyVideo`) exchange offers, answers, ICE candidates, and retry signals directly over `PeerMesh`'s ordered channel without requiring Lobby server signaling round-trips. Both buffer/re-solicit offers across startup `getUserMedia()` races and run bounded `ClockAPI` connect watchdogs + exponential backoff retries whenever any peer's media `RTCPeerConnection` stalls or fails (not only the broadcaster).
- **Automatic P2P Media Track Relaying:** If direct WebRTC media between two peers `A` and `B` still fails after `mediaMaxDirectRetries` (e.g., incompatible symmetric NATs without TURN), Lobby uses the same shared connectivity scorer (`selectBestRelayPeer`) to pick the best mutually connected peer `C` (preferring the lowest 2-hop RTT `rtt(A, C) + rtt(C, B)` with a small stability preference for the current broadcaster) to forward `A`'s and `B`'s `MediaStreamTrack`s over unidirectional relayed `RTCPeerConnection`s:
  - In `VoiceChat`, `B` requests `A`'s audio track from `C` (and `A` requests `B`'s audio track from `C`), attaching each relayed track to its original peer's Web Audio pipeline so per-peer volume, mute, spatial pan/attenuation, and speaking indicators work identically (`relayed: true`, `relayedBy: C`).
  - In `VideoChat`, the sharer asks a connected viewer `C` to forward its camera/screen tracks to unreachable viewers (`relayedBy: C`).
  - If the relay peer `C` leaves or fails, endpoints automatically fail over to the next best eligible relay peer, and relayed outbound RTP bytes are included in `consumeMediaBytesSentDelta()`.

---

## 6. Event Consistency Model, Time Sync & Snapshots

Lobby supports three event classes mapped onto separate WebRTC data channels and persistence rules.

| Event Class | Transport | Ordering | Persistence | Typical Use Cases |
| :--- | :--- | :--- | :--- | :--- |
| **Ordered** | Reliable, ordered `RTCDataChannel` -> Broadcaster -> All Peers | Strict global sequence (`seq`) assigned by Broadcaster | Persisted to `room_events` by Broadcaster | Turn actions, inventory trades, game-over, authoritative transitions |
| **Eventually Consistent** | Reliable `RTCDataChannel` (direct P2P / mesh broadcast) | Server-anchored Hybrid Logical Clock (HLC) + CRDT merge rules | Optional / periodic inclusion in snapshots & `room_events` | LWW field assignments, votes, counters, chat, player ready state |
| **Transient** | Unreliable, unordered `RTCDataChannel` (`ordered: false, maxRetransmits: 0`) | Best-effort / latest packet | Never persisted | Mouse/cursor positions, aiming vectors, live drag previews |

### 6.1 Ordered Events Flow
1. Peer constructs an ordered mutation, signs it with its Web Crypto private key, and sends it to the broadcaster (returning a **confirmation Promise** to the game code).
2. Broadcaster verifies the signature, assigns `(epoch, seq)`, applies it to its state, and broadcasts the ordered event to peers.
   - In **`persisted`** rooms, the broadcaster also posts the ordered batch to the server (`events.commit`) for durable storage in `room_events`.
   - In **`p2p_only`** rooms, no server-side events are stored—the state lives solely among connected peers.
3. Peers verify both the originator signature and broadcaster signature/epoch, apply events strictly in `seq` order, and emit local change notifications.
4. Once acknowledged by the broadcaster (and, in `persisted` rooms when requested, confirmed persisted by the server), the originator's confirmation Promise resolves.

### 6.2 Per-Room Active Play-Time Clock, Pairwise P2P RTT & Eventually Consistent Transactions
To avoid wall-clock shifts and minimize drift between clients:
- **Per-Room Monotonic Play-Time Clock (`room.now()`):** Each room maintains an independent monotonic `play_time_ms` clock starting at `0` when the room is created. It advances using monotonic `performance.now()` deltas only while at least one peer is connected, freezes and persists to `rooms.play_time_ms` when the room empties, and resumes seamlessly on rejoin—making gameplay timers immune to wall-clock adjustments (DST/NTP jumps) and isolating rooms from each other. On `joinRoom()`, each client runs a single integer-ms RTT-compensated `ping`/`pong` to anchor `ServerTimeSync` to the room's current `play_time_ms`.
- **Pairwise 2-Way P2P RTT via Shared Unclamped Deltas:**
  - Rather than pinging the Lobby server to measure gameplay latency, each connected peer periodically broadcasts a compact internal control beacon over the WebRTC `transient` channel (default every 10s in browsers, plus an immediate reciprocal exchange on initial peer connect):
    ```json
    { "__lobbyPing": "time", "t": 123456, "d": { "c-2": 18, "c-3": -190 } }
    ```
    where `t` is the sender's integer-ms `room.now()`, `d` maps peer `clientId`s to the sender's most recent **unclamped** one-way timestamp delta ($\Delta_{P \to \text{me}} = \text{round}(\text{myNow} - t_P)$), and optional `r` lists any peer `clientId`s currently connected via server relay (omitted when all edges are direct so there is zero overhead in normal meshes).
  - Adding reciprocal deltas cancels any clock offset or drift completely:
    $$\Delta_{A \to B} + \Delta_{B \to A} = (d_{AB} + \varepsilon_B - \varepsilon_A) + (d_{BA} + \varepsilon_A - \varepsilon_B) = d_{AB} + d_{BA} = \text{RTT}_{AB}$$
  - **Single-Packet Cap & Shifting Subset:** To prevent large rooms from fragmenting beacons across multiple UDP/SCTP packets (which would inflate measured latency), beacons are capped to `maxPeerPingBytes` (default **900 bytes**). When a peer tracks more neighbors than fit in one packet, a round-robin cursor rotates a shifting subset of `d` entries across successive ticks, and receivers merge incoming slices into their pairwise delta table.
  - **Developer Isolation & API:** Internal Lobby control payloads (`__lobbyPing`, `__lobbyStats`, `__lobbyRoomMeta`, `__lobbyVoice`) are filtered out by `SharedState` (`room.state`) so they never appear in developer state or trigger `room.state.*.on(...)` listeners. Games read peer RTTs through `room.getPeerPing(clientId)`, `room.getPeerPings()`, `room.getPairPing(clientIdA, clientIdB)`, and `room.onPeerPingUpdate(listener)`.
- **Hybrid Logical Clock (HLC):** Each eventually consistent event carries an HLC timestamp `(physicalMs, logicalCounter, peerId)` where `physicalMs` is anchored to `room.now()` and advances monotonically whenever a peer receives a higher timestamp from another peer. This ensures:
  - Timestamps closely reflect synchronized room time across all clients.
  - Ties and small residual clock skews still produce a **deterministic, identical total order** on every peer.
- **Built-in Eventually Consistent Transaction Types:**
  - **Last-Write-Wins (LWW) Assignment:** Setting a scalar/object field (`state.round.topic.set('cats')`) where the highest `(orderedSeq, hlc)` wins.
  - **Additive / Commutative Accumulators (e.g., Votes, Counters):** Operations such as incrementing/adding values (`state.votes.at('optionA').add(1)`) that converge identically regardless of message arrival order.

### 6.3 Periodic Snapshots, Peer-Only Mode & Async Replay
Rooms operate in one of two persistence modes (constrained by the `base_url` approval policy in Section 7.3):

- **`persisted` mode (async-capable):**
  - The broadcaster periodically serializes the room's compacted state (ordered state + CRDT metadata + last applied `seq` and HLC watermark) and posts it to `room_events` with `event_type = 'snapshot'`.
  - **Late join / async resume:** A joining client fetches the latest `snapshot` row + all `room_events` with `id > snapshot_event_id` from the server, hydrates its local shared state, replays delta events, and merges buffered live P2P traffic without gaps or duplicates. Games survive even when all players disconnect and return later.
- **`p2p_only` mode (ephemeral, zero server event storage):**
  - No `room_events` or snapshots are written to PostgreSQL; state is owned entirely by the currently connected players.
  - **Late join:** A newly connected peer requests a live state snapshot directly from the current broadcaster (or an active peer) over WebRTC, hydrates its state, and merges buffered live P2P events from `snapshot.seq + 1` onward.
  - Once all players disconnect from a `p2p_only` room, its live game state is discarded.

---

## 7. Friends & Room Access Control

### 7.1 Unidirectional Friends Model
Friendships are **unidirectional** (`user_id` trusts/follows `friend_user_id`), stored in a `user_friends` table:
```sql
CREATE TABLE user_friends (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, friend_user_id),
    CHECK (user_id <> friend_user_id)
);
```
- Adding someone as a friend does not require mutual approval.
- A user can list and manage their own friends list (via the Lobby UI and authorized APIs).

### 7.2 Room Visibility & Joining Rules
Rooms are scoped to an application `base_url` and have one of three `VISIBILITY` values (`public`, `friends`, `private`), plus an optional unique room `code`:

| Visibility | Listed in Room Discovery? | Who Can Join? |
| :--- | :--- | :--- |
| **`public`** | Yes, for users with a token scoped to the room's `base_url` | Anyone authorized for `base_url` |
| **`friends`** | Yes, for the creator and users in the creator's unidirectional friends list (`creator -> user`) | Creator's friends, **or** anyone who supplies the room's generated `code` |
| **`private`** | Only for existing members / creator | Anyone who supplies the room's generated `code` (or explicit invite) |

### 7.3 Base URL Approval Levels & Persistence Policy
Because persisting game events and snapshots consumes server storage and bandwidth, the Lobby server operator controls what each external game `base_url` is permitted to do via a **per-`base_url` approval policy** and a **server-wide default approval level**:

```sql
CREATE TYPE APPROVAL_LEVEL AS ENUM('denied', 'p2p_only', 'relayed', 'persisted');
CREATE TABLE base_url_policies (
    base_url TEXT PRIMARY KEY,
    approval_level APPROVAL_LEVEL NOT NULL,
    notes TEXT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
```

| Approval Level | Room Creation Allowed? | Server WS Relay (`signal.relay`)? | Server-Side Event / Snapshot Storage? | Capabilities |
| :--- | :--- | :--- | :--- | :--- |
| **`denied`** | No (`403 Forbidden`) | No | No | `base_url` cannot create rooms/games on this Lobby server at all. |
| **`p2p_only`** | Yes (`p2p_only` rooms only) | No (`403 Forbidden`) | No | Direct WebRTC signaling only (`signal.offer`/`answer`/`ice`); state is owned entirely by connected players, and both `signal.relay` and `events.commit`/`snapshot.commit` are rejected. |
| **`relayed`** | Yes (`p2p_only` rooms only) | Yes | No | Default tier: WebRTC signaling plus WebSocket message relay fallback (`signal.relay`) when direct WebRTC fails, with zero DB event persistence (`events.commit`/`snapshot.commit` rejected). Per-origin relay volume is visible to admins on `/serverstats`. |
| **`persisted`** | Yes (`p2p_only` or `persisted`) | Yes | Yes (for `persisted` rooms) | Full access: games may create either ephemeral `p2p_only` rooms or server-persisted rooms supporting full asynchronous gameplay, with relay fallback enabled. |

- **Default Approval Level:** Configured by the operator (defaults to `relayed`; configurable via `DEFAULT_BASE_URL_APPROVAL=denied|p2p_only|relayed|persisted` in server config / `.env`) and applied to any `base_url` without an explicit row in `base_url_policies`.
- **Admin Server Stats (`/serverstats`):** Users have an `access_level` (`'user' | 'admin'`, default `'user'`). Aggregate lobby stats live on `/stats`, while per-origin (`base_url`) traffic, approval policies, and server-relayed traffic live exclusively on `/serverstats`, `/api/serverstats`, and `/ws?stream=serverstats`, restricted to first-party Lobby sessions belonging to `'admin'` users.
- **Per-Room Mode:** Each room records its `persistence_mode` (`'p2p_only' | 'persisted'`) at creation time. A `persisted`-approved `base_url` can still opt into `p2p_only` for real-time ephemeral matches where DB storage isn't needed.

---

## 8. Client SDK (`src/library/`) — Shared State Abstraction

Game authors integrate `dist/lobby.min.js` (or ES module import in tests) to authenticate, manage rooms, and interact with a **shared reactive data structure** modeled after serverless real-time databases. For the full reference of supported data structures, modification commands, and planned CRDT sequence/set/transaction extensions, see [DATA_STRUCTURES.md](./DATA_STRUCTURES.md).

### Conceptual Usage Pattern
```ts
const client = new LobbyClient({
  serverUrl: 'https://lobby.example.com',
  // Optional dependency injection for deterministic testing:
  // fetch, WebSocket, RTCPeerConnection, clock, crypto
});

await client.authenticate({ mode: 'redirect', scopes: ['profile', 'rooms'] });
const room = await client.joinRoom({ code: 'ABCD' });

// room.state is available immediately; defineState() sets optional initial defaults
const game = room.defineState({
  phase: 'lobby',
  board: initialBoard,
  motd: '',
  votes: {},
  cursors: {},
});

// Reactive notifications when state changes (local or remote); returns an unsubscribe function
const unsubBoard = game.board.on((node, change) => renderBoard(node.get(), change));
game.votes.on((node, change) => renderVotes(node.get(), change));
game.cursors.on((node, change) => renderCursors(node.get(), change));

// Operations choose consistency explicitly (default: 'eventual'), with unified (seq, hlc) causal ordering
await game.ordered.phase.set('playing');                        // Resolves when ordered & confirmed
await game.votes.at('map_forest').add(1);                       // Eventual commutative add
game.transient.cursors.at(room.clientId).set({ x: 42, y: 108 }); // Transient unreliable update
```

### Key SDK Properties
- **Optimistic vs. Confirmed Views:** Local changes can emit immediate optimistic updates (tagged with `meta.pending`) and reconcile automatically if an ordered transaction is rejected or reordered, while the returned `Promise` resolves only once confirmed.
- **Pluggable Serialization for Snapshots:** Because the SDK owns the structured state tree, the broadcaster can automatically serialize/deserialize snapshots without requiring every game to hand-roll snapshot formats.
- **Full Dependency Injection:** `LobbyClient` accepts `ClockAPI`, `fetch`, `WebSocket`, `RTCPeerConnection`, and `SubtleCrypto` so multi-player games using the real SDK run deterministically inside `MockEnvironment`.

---

## 9. Operational Infrastructure & Security

### 9.1 Database Migrations & Initialization
- Tracked sequentially in `database_migrations(version_number, applied_at, description)`.
- An idempotent `npm run initialize` / migration runner applies pending schema versions in order both in production and in `MockDB` tests.

### 9.2 Scheduled Maintenance, Server Reporting Policy & Statistics
- **Server Reporting Policy (Minimal Background Traffic):**
  - **Idle-Only WebSocket Keepalive:** After the initial join `ping`, clients only send a WebSocket `ping` if no server WS message has been received for `wsKeepaliveIntervalMs` (default **45s** in browsers), purely to prevent reverse-proxy idle timeouts and detect half-open sockets. Non-broadcasters using `broadcasterOnlyWs: true` detach their WS and send zero background traffic.
  - **Aggregated P2P Telemetry:** Non-broadcasters never report P2P traffic directly to the server; instead, they forward compact `{ __lobbyStats: 'p2p', messages, bytes }` deltas to the active broadcaster over the WebRTC `transient` channel (default every **45s**). The broadcaster aggregates all room P2P deltas and **piggybacks** them onto its next 45s keepalive `ping` (omitting `stats` if no P2P traffic occurred). The server validates that the sender is the active broadcaster for the current `epoch` and ignores spoofed/stale reports.
  - **State & Metadata Reporting:** In `p2p_only` rooms, zero game events or snapshots are sent to the server; only explicit `room.description.set(...)` updates (persisted via broadcaster `room.update`) and room `play_time_ms` checkpoints on room empty touch PostgreSQL. In `persisted` rooms, the broadcaster additionally submits `events.commit` and periodic `snapshot.commit`.
- **Scheduled Maintenance & Rollups:** Background maintenance runs on `ClockAPI` timers inside `Server` (so tests can trigger cleanup deterministically with `clock.advanceBy(...)`):
  - Delete expired `verification_emails` and expired OAuth `auth_codes`.
  - Prune unverified users (`unverifiedUserDays`), inactive sessions (`inactiveSessionDays`), inactive users (`inactiveUserDays`), and inactive rooms (`inactiveRoomDays`).
  - Record daily rollups into `daily_statistics`.
- **Telemetry Dashboard (`/stats`):**
  - **Live Tab (`/ws?stream=stats` & `GET /api/stats`):** Streams real-time active rooms, active players, server HTTP/WS message & bandwidth rates, and broadcaster-aggregated P2P message & bandwidth rates over a rolling 50s window.
  - **Daily / Weekly / Monthly Tabs (`GET /api/stats/history`):** Combines historical `daily_statistics` rollups with live current-period database queries to chart active users, active rooms, total users/rooms, and room creation trends across 30 days, 12 weeks, and 12 months.

### 9.3 Security & Hardening
- **CORS:** Replace wildcard `Access-Control-Allow-Origin: *` on authenticated routes with strict origin handling and `Authorization: Bearer` tokens for cross-origin game APIs.
- **Rate Limiting:** Enforce per-IP and global limits on user creation, verification email sending (with per-email cooldown), login attempts, room creation, and WebSocket message rates.
- **Payload Bounds:** Cap maximum event payload size, snapshot size, and events-per-second per room/user to prevent storage and memory abuse.
- **Private Key Protection:** Encrypt user private keys at rest using authenticated encryption (AES-256-GCM) with a server-side master key (`KEY_ENCRYPTION_SECRET`), never logging or exposing them to other users.
