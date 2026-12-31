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
   - **Primary flow (Redirect):** The game redirects the player to Lobby's authorization endpoint (`/authorize`) with `redirect_uri`, `scope`, `state`, and optional PKCE (`code_challenge`, `code_challenge_method=S256`). (Legacy `/#authorize?...` URLs are automatically upgraded via `history.replaceState`.)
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

    Game->>LobbyUI: Open /authorize?redirect_uri=...&scope=profile+rooms&state=...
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
- **Client-Generated, Non-Extractable Per-Session Keys:**
  - **During OAuth token exchange (`POST /api/auth/token`) or via `POST /api/keys/register`**, the client generates a fresh Web Crypto key pair locally with `extractable: false` (`crypto.subtle.generateKey(...)`) and exports **only the public JWK** (`public_key_jwk`) to register with Lobby.
  - The server **never receives, stores, or returns private keys**. Each registered public key in `user_keys` is scoped to `(user_id, session_id, base_url)`, so a compromised game origin can never sign events or authenticate peers for any other game.
  - In browsers, `LobbyClient` persists the non-extractable `CryptoKey` in IndexedDB (`IndexedDBKeyStore`, replaceable via `KeyStoreLike` for testing) so page reloads reuse the same signing key without re-authenticating; if a stored key is missing on a valid session, `restoreSession()` transparently registers a fresh key via `POST /api/keys/register`.
- **Key Lifecycle, Revocation & Cleanup:**
  - Keys are identified by `kid` in `user_keys` (with `retired_at` for normal session logout/expiry and `revoked_at` for compromise revocation).
  - Normal logout retires the session's key (rejecting new peer handshakes immediately while allowing a short 1-minute commit grace window for in-flight `events.commit` batches); compromise revocation (`POST /api/keys/revoke`) disconnects the session and immediately rejects all commits.
  - Retired/revoked public keys remain stored as long as any persisted `room_events` row references their `kid` (tracked via an indexed `room_events.kid` column) and are automatically pruned by `MaintenanceHandler.runCleanup()` once unreferenced and past the grace window.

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
- **Session, Time Sync, Liveness & Idle Keepalive:** `welcome`, `ping` / `pong` (carrying integer-ms `clientSendTime`, `serverTime`, and room-scoped `roomTime`, plus optional piggybacked broadcaster `stats`), `health.ping` / `health.pong` (server-initiated application-level JS liveness probes), `error`. After the initial join sync, clients use an idle-reset keepalive timer (default 25s in browsers) so WebSocket `ping` frames are only sent when the socket has been completely idle.
- **Room Membership, Presence & Metadata:** `room.join` (accepting optional `code` and reconnecting `roomTime`), `room.joined` (returns current peer list, peer public keys, current broadcaster + epoch, room `play_time_ms`, `lastSeq`, latest snapshot + events, `relayAllowed`, optional `eagerRelay`), `room.leave`, `room.detach` (allows non-broadcasters to drop their server WS while staying on the P2P mesh), `room.update` (broadcaster persists synced `room.description`), `room.peer_joined`, `room.peer_left`.
- **WebRTC Signaling & Relay:** `signal.offer`, `signal.answer`, `signal.ice` (addressed to a target `peerId` / `clientId`), and `signal.relay` (WS fallback when direct WebRTC fails or signaling stalls, or immediate relay-before-P2P when `RELAY_BEFORE_P2P=true`).
- **Broadcaster Coordination & Persistence:** `broadcaster.assigned` (`{ broadcasterClientId, epoch, roomTime }`), `broadcaster.claim`, `broadcaster.transfer` (`{ targetClientId, epoch, reason: 'better-connectivity' | 'manual' | 'backgrounded' }`), `broadcaster.unresponsive` (peer requests immediate server liveness probe of a stalled broadcaster), `events.commit` (broadcaster submits ordered batch to server), `events.committed` (server confirms persistence + assigned DB sequence range), `snapshot.commit`, and legacy `stats.report` (superseded by piggybacking `stats` + `rankedPeers` on broadcaster `ping`).

---

## 5. Peer Topology, Broadcaster Model & Failover

### 5.1 Topology Evolution
- **Phase 1 — Full Mesh:** Every active peer in a room establishes a WebRTC `RTCPeerConnection` to every other active peer. Simple, minimal hops, ideal for typical lobby games (2–12 players).
- **Phase 2 — Partial Mesh (k-Connected Overlay):** For larger rooms, each peer maintains direct WebRTC connections to at least `k` peers (target degree with redundancy). Messages are forwarded across the overlay with deduplication (`eventId`) and originator signatures verifying authenticity across hops.
- **Fallback & Eager Relay:** If direct WebRTC fails (strict symmetric NAT/firewall without TURN), peers can fall back to relaying signaling/events via the WebSocket server or a configured TURN server. Operators can also enable `RELAY_BEFORE_P2P=true` in `.env` (advertised as `eagerRelay: true` in `room.joined` when `relayAllowed` is `true`) so peers immediately exchange mesh messages over the WebSocket relay while negotiating WebRTC in the background, seamlessly upgrading to direct P2P once all data channels open and pass Web Crypto authentication (or remaining on WS relay with zero disruption if background WebRTC fails).

### 5.2 Broadcaster Nomination & Failover
- Each active room has at most one nominated **broadcaster** at a given **monotonic `epoch`** (stored/tracked by the server).
- **Initial nomination:** When the first active peer joins an empty room, the server nominates it as broadcaster (`epoch = N + 1`).
- **Ordered event persistence:** In **`persisted`** rooms, only the broadcaster for the current `epoch` is authorized to submit `events.commit` and `snapshot.commit` to the server. In **`p2p_only`** rooms, the broadcaster still orders events for active peers and serves live snapshots over WebRTC to late joiners, but does **not** persist events or snapshots to the server.
- **Long-term WS offloading:**
  - Initially, all peers maintain a WebSocket connection for signaling and presence.
  - Long-term, once a non-broadcaster peer has joined the mesh and received peer connections, **only the broadcaster needs to maintain a persistent WebSocket connection to the Lobby server**. Other peers can disconnect their WS and reconnect on demand (e.g., if they lose contact with the broadcaster and need to request/claim a new broadcaster epoch, or to discover newly joining peers relayed through the broadcaster).
- **Connectivity-Aware Broadcaster Election & Anti-Flap Hysteresis:** Using the shared connectivity scoring engine (`src/common/connectivity.ts`) fed by the pairwise P2P RTT matrix, direct-vs-relayed peer graph, and tab visibility flags (Section 6.2), the active broadcaster periodically evaluates whether another peer has strictly higher direct reachability (fewer server-relayed edges) or substantially lower effective average pairwise RTT to the room (default: **≥ 30% AND ≥ 30 ms** lower, with a **+150 ms** penalty applied to hidden/backgrounded tabs). To prevent disruptive flapping, live connectivity transfers require **both** a sustained confirmation streak (default **3** consecutive evaluations) **and** a cooldown window since the last broadcaster change (default **60 s**, enforced on both client and server). When satisfied, the broadcaster sends `broadcaster.transfer` to the server, which atomically increments `epoch` and broadcasts `broadcaster.assigned` to the room with zero split-brain.
- **Failover:** The broadcaster also piggybacks its connectivity-ranked backup peers (`rankedPeers`) onto periodic `ping` stats reports. If the broadcaster abruptly disconnects or misses heartbeats, the server increments `epoch`, nominates the highest-ranked remaining connected peer (falling back to insertion order), and notifies the room. Any stale broadcaster attempting to commit under an old `epoch` is rejected by the server (`409 Stale Epoch`).

### 5.3 Media Resilience: P2P Retry & Peer-to-Peer Track Relaying
- **Direct Media Retry over `PeerMesh`:** `VoiceChat` (`__lobbyVoice`) and `VideoChat` (`__lobbyVideo`) exchange offers, answers, ICE candidates, and retry signals directly over `PeerMesh`'s ordered channel without requiring Lobby server signaling round-trips. Both buffer/re-solicit offers across startup `getUserMedia()` races and run bounded `ClockAPI` connect watchdogs + exponential backoff retries whenever any peer's media `RTCPeerConnection` stalls or fails (not only the broadcaster).
- **Automatic P2P Media Track Relaying:** If direct WebRTC media between two peers `A` and `B` still fails after `mediaMaxDirectRetries` (e.g., incompatible symmetric NATs without TURN), Lobby uses the same shared connectivity scorer (`selectBestRelayPeer`) to pick the best mutually connected peer `C` (preferring the lowest 2-hop RTT `rtt(A, C) + rtt(C, B)` with a small stability preference for the current broadcaster) to forward `A`'s and `B`'s `MediaStreamTrack`s over unidirectional relayed `RTCPeerConnection`s:
  - In `VoiceChat`, `B` requests `A`'s audio track from `C` (and `A` requests `B`'s audio track from `C`), attaching each relayed track to its original peer's Web Audio pipeline so per-peer volume, mute, spatial pan/attenuation, and speaking indicators work identically (`relayed: true`, `relayedBy: C`).
  - In `VideoChat`, the sharer asks a connected viewer `C` to forward its camera/screen tracks to unreachable viewers (`relayedBy: C`).
  - If the relay peer `C` leaves or fails, endpoints automatically fail over to the next best eligible relay peer, and relayed outbound RTP bytes are included in `consumeMediaBytesSentDelta()`.

### 5.4 Server Restart Recovery, Event Outbox & Split-Brain Divergence
Lobby is designed so active P2P rooms (both `p2p_only` and `persisted`) continue playing seamlessly across Lobby server restarts or transient outages and reconcile cleanly once the server returns:
- **Uninterrupted P2P & Background WS Reconnection:** When only the Lobby WebSocket drops (`server-ws-lost`) while the local client is the broadcaster or still has a healthy P2P mesh link to the broadcaster, `SharedState` is **not** paused—P2P mesh traffic, ordered/eventual state updates, `room.description` edits, and media continue uninterrupted. Clients automatically reconnect their WebSocket (reusing their `clientId`) using capped exponential backoff (`reconnectBaseDelayMs = 1s`, `reconnectMaxDelayMs = 15s`, `maxReconnectAttempts = 16`, covering ~3 minutes of downtime) and retry again on browser `online` events or manual `room.reconnect()`.
- **Startup-Anchored Broadcaster Reconnect Grace Period:**
  - PostgreSQL stores each active room's current `rooms.broadcaster_client_id`. During graceful shutdown (`SignalingHandler.stop()`), the server preserves `broadcaster_client_id` and `broadcaster_epoch` (rather than churning nominations as sockets close) and flushes active rooms' `play_time_ms`; hard crashes likewise leave `broadcaster_client_id` intact. Only when a room cleanly empties during normal operation is `broadcaster_client_id` cleared to `NULL`.
  - After a restart, if a room had a previous `broadcaster_client_id` and another peer or a brand-new player connects before the previous broadcaster returns, the server holds broadcaster nomination (`broadcasterClientId: null`) for the remaining portion of `broadcasterReconnectGraceMs` measured from **server startup** (`default 20s`, strictly longer than client `reconnectMaxDelayMs = 15s`).
  - Waiting clients remain in connecting/`reconnecting` state (`waitForBroadcaster()` and `state.ready` stay pending) until either the previous broadcaster reconnects and is restored, or `startedAt + broadcasterReconnectGraceMs` expires and the server elects a waiting peer. Clients joining after the startup grace window has already elapsed incur zero wait.
- **Unpersisted Event Outbox & Snapshot Fallback (`persisted` rooms):**
  - Every peer in a `persisted` room retains signed `ordered.event` packets with `seq > persistedSeq` (bounded by `maxUnpersistedEvents`, default `500`), pruned as `persistedSeq` advances.
  - Because every event carries its originator's end-to-end ECDSA signature, when the broadcaster reconnects (or a surviving peer is elected after the grace period expires) and sees `serverLastSeq <= persistedSeq`, it flushes the contiguous missing sequence range in batches of up to 50 events via `events.commit` under the new `epoch` and broadcasts `ordered.persisted` over the mesh to resolve awaiting durability promises.
  - If the unpersisted outbox overflowed during a long outage or the server's `lastSeq` fell behind the oldest buffered event, the broadcaster automatically syncs full state via `snapshot.commit`.
- **Monotonic Room Clock Continuity:** Reconnecting clients report their current `room.now()` in `room.join`. On restart recovery, the server adopts `Math.max(dbPlayTimeMs, reportedRoomTime)` and includes `roomTime` in `broadcaster.assigned`, ensuring `p2p_only` and `persisted` games never experience backward `room.now()` jumps and newly joining players align to the live play-time clock.
- **Split-Brain Divergence Detection (`room.onStateDiverged`):**
  - If a reconnecting client holds unpersisted local ordered events (`lastSeq > previousPersistedSeq`) and discovers that the server has already persisted newer history whose `opId`s do **not** match its local unpersisted events (or a compacted snapshot past `previousPersistedSeq`), or it lost broadcaster status while partitioned from the new broadcaster, it treats its unpersisted local state as **out of date**.
  - `SharedState` discards its stale unpersisted events, resets cleanly to the authoritative server snapshot + events, rejects the diverged local confirmation promises with `StateConflictError` (`code: 'STATE_DIVERGED'`), and `LobbyRoom` emits `room.onStateDiverged(event)` (`{ localLastSeq, previousPersistedSeq, serverLastSeq, broadcasterClientId, epoch }`) so applications with extra local simulation state can reload or re-initialize cleanly.
  - If the server's newer events carry the exact same `opId`s (e.g., persisted by another peer that reconnected first), no divergence is raised and `persistedSeq` simply advances.
  - When a reconnecting client opens a new socket replacing a stale half-open socket on the server, the server broadcasts `room.peer_joined` so peers with an offerer-side non-ready record immediately re-initiate a fresh WebRTC offer instead of stalling in `waiting-signal`.

### 5.5 Handling Inactive, Frozen & Backgrounded Clients
Browser power management (such as Chrome Tab Freeze / Memory Saver or mobile background suspension) can freeze a tab's JavaScript event loop while its network process continues answering RFC 6455 WebSocket `ping` frames—otherwise leaving a "zombie broadcaster" that locks a room from accepting new players. Lobby prevents this with three complementary layers:
- **Application-Level Server Liveness Probes (`health.ping` / `health.pong`):**
  - The server tracks `lastAppActivityAtMs` on each connected client (updated on any JSON application message, including the client's 25s idle keepalive `ping`).
  - Unlike protocol-level WS pings, JSON `health.ping` requires a running JS event loop to reply with `health.pong`. Probes fire in three situations:
    1. **Peer-reported (`broadcaster.unresponsive`):** Always triggers an immediate `health.ping` to the room's broadcaster.
    2. **Peer join pre-check:** When `appLivenessIdleMs > 0` and a peer joins a room whose broadcaster has had no app-level activity for `>= appLivenessRecentThresholdMs` (default `5s`), the server proactively probes the broadcaster immediately.
    3. **Idle zombie sweep:** In production (`APP_LIVENESS_IDLE_MS`, default `90s`), silent clients are periodically probed so frozen/overnight tabs are automatically evicted rather than holding rooms hostage or inflating player counts.
  - If no `health.pong` arrives within `appLivenessProbeTimeoutMs` (default `5s`), the server terminates and evicts the unresponsive client and immediately promotes the next healthy peer (`epoch + 1`). When the frozen tab later wakes up, its WS is closed and it cleanly reconnects as a regular peer.
- **Broadcaster Handshake Watchdog & Symmetric Relay Fallback:**
  - `PeerMesh.getPeerHandshakeState(clientId)` distinguishes `'waiting-signal'` / `'missing'` (no remote SDP offer/answer ever received, where `RTCPeerConnection` stays `'new'` forever and will never fire `'failed'`) from `'negotiating'` (remote SDP already received and ICE is actively checking).
  - When a non-broadcaster peer is stuck in `'waiting-signal'` / `'missing'` for `broadcasterConnectWatchdogMs` (default `5s` in browsers), the watchdog retries a fresh WebRTC offer (`mesh.reconnectPeer`) and sends `broadcaster.unresponsive` so the server probes the broadcaster. If still stuck without SDP after a second interval and `relayAllowed` is true (broadcaster JS passed `health.ping`, WebRTC signaling blocked), it falls back to WS relay (`mesh.fallbackToRelay`). If the link is already `'negotiating'`, the watchdog stands down and lets WebRTC complete ICE or trigger its native `'failed'` state.
  - When `PeerMesh.handleRelayMessage` receives a relayed frame from a peer whose local link is not yet ready, it automatically promotes that peer's local link to `viaRelay` so return traffic flows immediately without waiting for ICE timeout.
- **Backgrounded Tab Penalty & Proactive Handoff:**
  - Clients advertise hidden tab state (`h: 1`) on `PeerPingWire` beacons and send an immediate update on `visibilitychange`.
  - Being backgrounded applies a **scoring penalty** (`DEFAULT_BROADCASTER_HIDDEN_PENALTY_MS = 150` ms) in `evaluateBroadcasterElection` rather than strictly disqualifying a peer—so foreground peers are preferred when connectivity is comparable, while healthy background desktop tabs with better direct reachability or dramatically lower RTT can still serve as broadcaster.
  - If the active broadcaster stays hidden for `backgroundHandoffDelayMs` (default `5s` in browsers) and another peer outranks it after the hidden penalty, it proactively hands off leadership via `broadcaster.transfer` with `reason: 'backgrounded'` (bypassing the 60s connectivity switch cooldown).
- **Mobile Sleep Resilience, Transient ICE Grace & Opt-Out Screen Wake Lock (`keepAwake`):**
  - While joined in a room, `LobbyRoom` defaults to `keepAwake: true` and acquires a Screen Wake Lock (`navigator.wakeLock.request('screen')`) when visible, re-acquires it on foreground resume (`visibilitychange` / `pageshow`), and releases it on `room.leave()`. Non-gaming apps (e.g. shared documents) can opt out via `keepAwake: false` on `LobbyClient` or `joinRoom()`, or toggle dynamically with `room.setKeepAwake(enabled)`.
  - Returning to the foreground automatically restarts recovery if `'disconnected'`, cancels any pending reconnect backoff delay immediately, or runs an immediate WS keepalive probe to catch zombie half-open sockets left behind by OS sleep. When a client reconnects with `?clientId=<id>` while its old half-open socket is still open on the server, the server verifies the matching `userId` and session ID, cleanly evicts the stale socket (`4009 Superseded by reconnect`), and lets the new socket reuse the exact same `clientId`.
  - Browser clients default to a **25 s** WebSocket keepalive interval (under typical mobile carrier NAT and reverse-proxy timeouts), and `PeerMesh` waits a **5 s** grace window (`meshDisconnectedGraceMs`) on transient WebRTC `iceConnectionState: 'disconnected'` blips so brief Wi-Fi/cellular hiccups self-heal without dropping the peer connection.

---

## 6. Event Consistency Model, Time Sync & Snapshots

Lobby supports three event classes mapped onto separate WebRTC data channels and persistence rules.

| Event Class | Transport | Ordering | Persistence | Typical Use Cases |
| :--- | :--- | :--- | :--- | :--- |
| **Ordered** | Reliable, ordered `RTCDataChannel` -> Broadcaster -> All Peers | Strict global sequence (`seq`) assigned by Broadcaster | Persisted to `room_events` by Broadcaster | Turn actions, inventory trades, game-over, authoritative transitions |
| **Eventually Consistent** | Reliable `RTCDataChannel` (direct P2P / mesh broadcast) | Server-anchored Hybrid Logical Clock (HLC) + CRDT merge rules | Optional / periodic inclusion in snapshots & `room_events` | LWW field assignments, votes, counters, chat, player ready state |
| **Transient** | Unreliable, unordered `RTCDataChannel` (`ordered: false, maxRetransmits: 0`) | Best-effort / latest packet | Never persisted | Mouse/cursor positions, aiming vectors, live drag previews |

### 6.1 Ordered Events Flow & Confirmation Guarantees
1. Peer constructs an ordered mutation (recording its `baseSeq`, strict-ancestor `parentStamp`, and optional `expectedVersion` when `{ ifUnmodified: true }` is set), signs it with its Web Crypto private key (when signing is enabled), and sends `ordered.propose` once over the reliable `ordered` channel (returning a **confirmation Promise** to game code).
2. Broadcaster verifies the signature, deduplicates via `opId` (re-sending the prior `ordered.event`, or a snapshot + `ordered.already_committed` if the `opId` was evicted from the 500-event replay cache), validates type/version/strict-ancestor guards atomically (rejecting via `ordered.rejected` with `StateConflictError` if an ancestor object was replaced/deleted or `{ ifUnmodified: true }` mismatched), assigns `(epoch, seq)`, applies it, and broadcasts `ordered.event` to peers.
   - In **`persisted`** rooms, the broadcaster also posts the ordered batch to the server (`events.commit`) for durable storage in `room_events` and broadcasts cumulative `ordered.persisted { lastSeq }` (and sends the current `ordered.persisted` watermark whenever a peer becomes ready).
   - In **`p2p_only`** rooms, no server-side events are stored—the state lives solely among connected peers.
3. Peers verify the originator signature and broadcaster epoch, apply events strictly in `seq` order, and emit local change notifications.
4. Once acknowledged by the broadcaster (`ordered.event` in `p2p_only`, plus `ordered.persisted` in `persisted` rooms), the originator's confirmation Promise resolves.
5. **Stall Detection & Terminal Rejection (Zero Redundant Channel Retries):** Because `ordered` and `eventual` use reliable ordered SCTP channels, Lobby never spams duplicate payloads onto the same open channel. Pending confirmations are re-flushed automatically (`opId`-deduplicated) only when the transport or broadcaster changes (`setReconnecting(false)`, `onBroadcasterChanged`, `#handlePeerReady`). If any pending confirmation remains unacknowledged past `confirmationStallTimeoutMs` (default `4000 ms`), `SharedState` escalates to `LobbyRoom`, which tears down a silently black-holed WebRTC connection (`PeerMesh.forceDisconnectPeer`), notifies `broadcaster.unresponsive`, and runs recovery. If reconnection is exhausted (`connectionStatus === 'disconnected'`), the room closes, or `room.leave()` is called, all pending and subsequent `ordered`/`eventual` promises reject immediately with `RoomDisconnectedError`.

### 6.2 Per-Room Active Play-Time Clock, Pairwise P2P RTT & Eventually Consistent Transactions
To avoid wall-clock shifts and minimize drift between clients:
- **Per-Room Monotonic Play-Time Clock (`room.now()`):** Each room maintains an independent monotonic `play_time_ms` clock starting at `0` when the room is created. It advances using monotonic `performance.now()` deltas only while at least one peer is connected, freezes and persists to `rooms.play_time_ms` when the room empties, and resumes seamlessly on rejoin—making gameplay timers immune to wall-clock adjustments (DST/NTP jumps) and isolating rooms from each other. On `joinRoom()`, each client runs a single integer-ms RTT-compensated `ping`/`pong` to anchor `ServerTimeSync` to the room's current `play_time_ms`.
- **Pairwise 2-Way P2P RTT via Shared Unclamped Deltas:**
  - Rather than pinging the Lobby server to measure gameplay latency, each connected peer periodically broadcasts a compact internal control beacon over the WebRTC `transient` channel (default every 10s in browsers, plus an immediate reciprocal exchange on initial peer connect):
    ```json
    { "__lobbyPing": "time", "t": 123456, "d": { "c-2": 18, "c-3": -190 } }
    ```
    where `t` is the sender's integer-ms `room.now()`, `d` maps peer `clientId`s to the sender's most recent **unclamped** one-way timestamp delta ($\Delta_{P \to \text{me}} = \text{round}(\text{myNow} - t_P)$), optional `r` lists any peer `clientId`s currently connected via server relay, and optional `h: 1` indicates the sender's document/tab is currently hidden (both omitted in normal direct foreground meshes so there is zero extra overhead).
  - Adding reciprocal deltas cancels any clock offset or drift completely:
    $$\Delta_{A \to B} + \Delta_{B \to A} = (d_{AB} + \varepsilon_B - \varepsilon_A) + (d_{BA} + \varepsilon_A - \varepsilon_B) = d_{AB} + d_{BA} = \text{RTT}_{AB}$$
  - **Single-Packet Cap & Shifting Subset:** To prevent large rooms from fragmenting beacons across multiple UDP/SCTP packets (which would inflate measured latency), beacons are capped to `maxPeerPingBytes` (default **900 bytes**). When a peer tracks more neighbors than fit in one packet, a round-robin cursor rotates a shifting subset of `d` entries across successive ticks, and receivers merge incoming slices into their pairwise delta table.
  - **Developer Isolation & API:** Internal Lobby control payloads (`__lobbyPing`, `__lobbyStats`, `__lobbyRoomMeta`, `__lobbyVoice`) are filtered out by `SharedState` (`room.state`) so they never appear in developer state or trigger `room.state.*.on(...)` listeners. Games read peer RTTs through `room.getPeerPing(clientId)`, `room.getPeerPings()`, `room.getPairPing(clientIdA, clientIdB)`, and `room.onPeerPingUpdate(listener)`.
- **Hybrid Logical Clock (HLC):** Each eventually consistent event carries an HLC timestamp `(physicalMs, logicalCounter, peerId)` where `physicalMs` is anchored to `room.now()` and advances monotonically whenever a peer receives a higher timestamp from another peer. This ensures:
  - Timestamps closely reflect synchronized room time across all clients.
  - Ties and small residual clock skews still produce a **deterministic, identical total order** on every peer.
- **Built-in Eventually Consistent Transaction Types & Broadcaster Cumulative ACKs:**
  - **Last-Write-Wins (LWW) Assignment:** Setting a scalar/object field (`state.round.topic.set('cats')`) where the highest `(orderedSeq, hlc)` wins.
  - **Additive / Commutative Accumulators (e.g., Votes, Counters):** Operations such as incrementing/adding values (`state.votes.at('optionA').add(1)`) that converge identically regardless of message arrival order.
  - **Strict-Ancestor Replacement Guard:** Every nested mutation records its observed `baseSeq` and strict-ancestor `parentStamp`. If an ancestor object is concurrently replaced or deleted (`ordered` or `eventual`), stale child writes do not apply onto the new object (nor resurrect a deleted parent) and prune incompatible subtrees deterministically across all arrival orders.
  - **Immediate Local Apply + Coalesced Broadcaster ACK:** `eventual` mutations apply locally synchronously for responsive UI, while the returned Promise stays pending until the active broadcaster receives and acknowledges them via coalesced cumulative sequence acks (`eventual.ack { upToSeq, rejected? }`, coalesced over `eventualAckCoalesceMs`, default `16 ms`, using per-sender `evSeq` + `minPendingEvSeq` so handoffs and bursts produce a single tiny ack packet). Conflicting eventual writes (superseded by a newer ordered write or replaced parent) reject with `StateConflictError`.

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
| **`relayed`** | Yes (`p2p_only` rooms only) | Yes | No | Default tier: WebRTC signaling plus WebSocket message relay fallback (`signal.relay`) when direct WebRTC fails, with zero DB event persistence (`events.commit`/`snapshot.commit` rejected). Per-origin relay volume is visible to admins on `/admin/stats`. |
| **`persisted`** | Yes (`p2p_only` or `persisted`) | Yes | Yes (for `persisted` rooms) | Full access: games may create either ephemeral `p2p_only` rooms or server-persisted rooms supporting full asynchronous gameplay, with relay fallback enabled. |

- **Default Approval Level:** Configured by the operator (defaults to `relayed`; configurable via `DEFAULT_BASE_URL_APPROVAL=denied|p2p_only|relayed|persisted` in server config / `.env`) and applied to any `base_url` without an explicit row in `base_url_policies`.
- **Admin Dashboard (`/admin/stats` & `/admin/users`):** Users have an `access_level` (`'user' | 'admin'`, default `'user'`) and optional suspension fields (`banned_at`, `ban_reason`). Aggregate lobby stats live on `/stats`, while per-origin (`base_url`) traffic, approval policies, stored persistence usage (`rooms.stored_bytes` & `rooms.stored_events` aggregated per origin), and server-relayed traffic live exclusively under `/admin/stats`, `/api/admin/*`, and `/ws?stream=adminstats`, restricted to first-party Lobby sessions belonging to `'admin'` users. The `/admin/stats` table supports client-side column sorting, customizable column visibility, inline reversible policy updates (`POST /api/admin/policy`, including resetting to the server default without deleting existing data), an explicit **Drop** action (`POST /api/admin/purge-data`) to purge an origin's persisted `room_events`, and per-origin room drill-down (`GET /api/admin/rooms?baseUrl=...`) showing individual room peers, play time, traffic, and storage with admin **Close** (`POST /api/admin/rooms/:id/close`), **Drop** (`POST /api/admin/rooms/:id/purge-data`), and **Delete** (`DELETE /api/admin/rooms/:id`) operations. User administration lives at `/admin/users` (`GET /api/admin/users`, `GET /api/admin/users/:id`) with searchable/filterable/paginated account listings, live WebSocket presence, active session inspection and force sign-out, account recovery password setting (`POST /api/admin/users/:id/password`), account suspension/unbanning (`POST /api/admin/users/:id/ban`), role/alias/email management, and safe or forced account deletion (`DELETE /api/admin/users/:id`).
- **Per-Room Mode:** Each room records its `persistence_mode` (`'p2p_only' | 'persisted'`) at creation time. A `persisted`-approved `base_url` can still opt into `p2p_only` for real-time ephemeral matches where DB storage isn't needed.

---

## 8. Client SDK (`src/library/`) — Shared State Abstraction

Game authors integrate `dist/lobby.min.js` (or ES module import in tests) to authenticate, manage rooms, and interact with a **shared reactive data structure** modeled after serverless real-time databases. For the full reference of supported data structures, modification commands, and planned CRDT sequence/set/transaction extensions, see [DATA_STRUCTURES.md](./DATA_STRUCTURES.md).

### Conceptual Usage Pattern
```ts
const client = new LobbyClient({
  serverUrl: 'https://lobby.serializer.ca',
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
- **Immediate Local `eventual` vs. Confirmed `ordered` Views & Typed Errors:** `eventual` mutations apply locally synchronously while their returned `Promise` settles once acknowledged by the broadcaster (`eventual.ack { upToSeq }`); `ordered` mutations (including multi-path `state.ordered.transaction(...)`) settle once sequenced by the broadcaster (and persisted in `persisted` rooms). All pending and new writes settle cleanly with typed `RoomDisconnectedError` on terminal disconnect/`leave()` or `StateConflictError` on version/parent/divergence conflicts.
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
  - **Aggregated P2P Telemetry:** Non-broadcasters never report P2P traffic directly to the server; instead, they forward compact `{ __lobbyStats: 'p2p', messages, bytes }` deltas to the active broadcaster over the WebRTC `transient` channel (default every **45s**). The broadcaster aggregates all room P2P deltas and **piggybacks** them onto its next keepalive `ping` (omitting `stats` if no P2P traffic occurred). The server validates that the sender is the active broadcaster for the current `epoch` and ignores spoofed/stale reports.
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
- **Zero Server Private Key Custody:** Signing private keys are generated client-side with `extractable: false` (persisted in IndexedDB), scoped per `(session_id, base_url)`, and never transmitted to or stored on the Lobby server.
