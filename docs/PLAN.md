# Lobby Implementation Plan

This document outlines a phased roadmap to implement the architecture described in [ARCHITECTURE.md](./ARCHITECTURE.md). Each phase is structured to deliver a testable vertical slice verified deterministically in-process via `MockEnvironment`, `MockClock`, `MockDB`, and `MockTransport`.

---

## Phase 0: Core Hygiene, Bug Fixes & Database Migrations

Stabilize existing auth/server code and put schema migrations on a solid footing before adding new tables and endpoints.

### Tasks
1. **Fix existing server/auth rough edges:**
   - Fix missing `else` before `/api/login` and duplicate `res.end()` calls in `src/server/server.ts`.
   - Use `this.#config.emailFrom` in `AuthenticationHandler.sendVerificationEmail` and `this.#config.limits.verificationCodeMinutes` in `verifyEmail` (replacing hardcoded `'no-reply@example.com'` and `'15 minutes'`).
   - Add verification email rate limiting (`maxVerificationEmailsPerHour`, `maxVerificationEmailsPerIPPerHour`, and per-email resend cooldown) and login attempt rate limiting.
   - Tighten CORS headers (replace wildcard `*` on credentialed/authenticated routes; support `Authorization: Bearer` preflight headers).
   - Commit/finalize `src/common/types.ts` and ensure all `npm run lint` and `npm test` suites pass cleanly.
2. **Database migration runner & initialization script:**
   - Refactor `src/server/db.ts` into versioned, idempotent migrations tracked by `database_migrations`.
   - Add `npm run initialize` (and/or `npm run migrate`) script matching `README.md`.
   - Ensure `MockDB` tests exercise full migration up + cleanup.

### Deterministic Test Targets
- Verification code expiration using `clock.advanceBy(verificationCodeMinutes * 60_000)`.
- Verification email per-email cooldown, per-IP, and global hourly rate limits with `MockTransport` and `MockClock`.
- Migration idempotency and rollback/cleanup tests in `test/mock/db.test.ts`.

---

## Phase 1: Cryptographic User Identity (Web Crypto Keys)

Establish per-user Web Crypto signing keys generated on the client during registration, securely stored on the server, and returned to authenticated user sessions across devices.

### Tasks
1. **Schema migration (`user_keys`):**
   - Store `(kid, user_id, algorithm, public_key_jwk, encrypted_private_key, created_at, revoked_at)`.
2. **Shared client/server crypto helpers (`src/common/crypto.ts`):**
   - Client-side ECDSA P-256 key pair generation (`generateUserKeyPair`) via `SubtleCrypto` (injectable for deterministic tests), exporting public/private JWK.
   - Canonical serialization + sign/verify utilities (and proof-of-possession check) shared between `src/server/`, `src/public/`, and `src/library/`.
3. **Registration & server key storage (`src/server/crypto.ts`, `src/server/user.ts`, `src/public/index.ts`):**
   - Generate the Web Crypto key pair on the client during registration (standard and guest) and pass the public + private JWK to `POST /api/register`.
   - Validate key format and matching public/private pair on the server, encrypt the private key at rest with AES-256-GCM using a configured server secret (`KEY_ENCRYPTION_SECRET`, with a deterministic test default in `test/mock/lobby.ts`), and persist in `user_keys`.
4. **Key distribution API:**
   - Return the user's own `{ kid, publicKey, privateKey }` in authenticated login/token responses (never expose private keys to other users).
   - Expose public keys (`GET /api/users/:id/keys` or bundled in room peer directories).

### Deterministic Test Targets
- Client-side key generation & multi-device sync: `MockClient` A generates a key pair, passes it during registration, and `MockClient` B logs in as the same user and receives the identical key pair; another user cannot access the private key.
- Registration rejects malformed or mismatched public/private key pairs.
- Signature tamper rejection tests (modified payload, wrong user ID, revoked key).

---

## Phase 2: Delegated Authorization (Auth Codes & Scoped Sessions)

Enable third-party games to authenticate players via redirect or popup without sharing first-party Lobby cookies.

### Tasks
1. **Schema migration:**
   - Add `auth_codes(code, user_id, base_url, redirect_uri, scopes, code_challenge, created_at, expires_at, used_at)`.
   - Extend `sessions` with `scopes TEXT[]` (alongside existing `url`) so scoped tokens and first-party sessions share session management and revocation.
2. **Auth endpoints (`src/server/server.ts`, `src/server/user.ts`):**
   - `POST /api/auth/authorize` (authenticated via first-party cookie): validates `redirect_uri` / `scopes`, mints a single-use short-lived `auth_code`.
   - `POST /api/auth/token`: exchanges `auth_code` (+ PKCE `code_verifier`) for a scoped `Bearer` session token + user profile + user's Web Crypto key pair + `serverTime`.
   - Accept `Authorization: Bearer <token>` in addition to `sessionid` cookie, enforcing scope & `base_url` restrictions on every endpoint.
   - Support guest sign-in directly inside the authorization flow.
3. **Web UI wiring (`src/public/`):**
   - Wire login, guest sign-in, session list & revoke, and the `#authorize` consent screen to support both redirect (`redirect_uri?code=...&state=...`) and popup (`window.opener.postMessage`).

### Deterministic Test Targets
- Full auth-code exchange flow (valid exchange, expired code via `clock.advanceBy(...)`, replay rejection, mismatched `redirect_uri` or PKCE verifier).
- Scope & `base_url` isolation: a token issued for `gameA.example` cannot list or access `gameB.example` rooms.
- Session revocation from the Lobby UI immediately invalidates a game's `Bearer` token.

---

## Phase 3: Friends, Base URL Approval Policies & Room Management HTTP APIs

Implement unidirectional friendships, operator-configured `base_url` approval tiers, and room CRUD/discovery/joining backed by PostgreSQL.

### Tasks
1. **Schema migration:**
   - Add `user_friends(user_id, friend_user_id, created_at)` with unidirectional semantics.
   - Add `APPROVAL_LEVEL` enum (`'denied' | 'p2p_only' | 'persisted'`) and `base_url_policies(base_url, approval_level, notes, updated_at)`.
   - Extend `rooms` with `persistence_mode` (`'p2p_only' | 'persisted'`) and broadcaster tracking columns (`broadcaster_epoch`, `latest_snapshot_event_id` or query index on `room_events`) if needed.
   - Add `defaultBaseUrlApproval` (`'denied' | 'p2p_only' | 'persisted'`) to `ServerConfig` and `.env.template`.
2. **Friends API (`src/server/friends.ts`):**
   - `GET /api/friends`, `POST /api/friends` (add friend by user ID/username), `DELETE /api/friends/:userId`.
   - Wire the `#friends` UI screen in `src/public/index.ts`.
3. **Rooms API (`src/server/rooms.ts`):**
   - `POST /api/rooms`: resolve effective approval level for the token's `base_url` (explicit policy row or `defaultBaseUrlApproval`):
     - Reject with `403` if `'denied'`.
     - Reject `persistence_mode = 'persisted'` with `403` if `'p2p_only'` (defaulting to `'p2p_only'` when omitted).
     - Allow `'p2p_only'` or `'persisted'` if `'persisted'`.
     - Create room (`name`, `description`, `visibility`, `persistence_mode`, optional generated `code`, bound to token's `base_url`).
   - `GET /api/rooms`: list rooms visible to the caller within the token's `base_url` (`public` rooms + `friends` rooms where `creator -> caller` is in `user_friends` + caller's own rooms).
   - `POST /api/rooms/:id/join` and `POST /api/rooms/join-by-code`: enforce visibility/code rules, record membership in `room_users`, return room metadata (`persistence_mode`, etc.) plus (for `'persisted'` rooms) latest snapshot + delta `room_events`.
   - `POST /api/rooms/:id/leave` and room management (update visibility/metadata, close room).

### Deterministic Test Targets
- Base URL approval policies:
  - `denied` `base_url` (explicit or via `defaultBaseUrlApproval`) is rejected when creating any room.
  - `p2p_only` `base_url` can create `p2p_only` rooms but is rejected when requesting `persisted` mode.
  - `persisted` `base_url` can create both `p2p_only` and `persisted` rooms.
- Unidirectional friends visibility: Alice adds Bob -> Bob sees/joins Alice's `friends`-only room, while Alice does *not* automatically see Bob's `friends`-only room unless Bob also adds Alice.
- Non-friends rejected from `friends`/`private` rooms unless providing the valid room `code`.
- Scoped `base_url` filtering across multiple simulated games in one `MockEnvironment`.

---

## Phase 4: WebSocket Signaling, Versioned Wire Protocol & Broadcaster Coordination

Wire `WebSocketServer` into `Server` with connection-level auth, protocol versioning, WebRTC signaling relay, time sync, and broadcaster epoch management.

### Tasks
1. **Mock infrastructure enhancements (`test/mock/environment.ts`):**
   - Support URL query params / headers / subprotocols on `MockWebSocket` & `MockWebSocketServer` `connection` events (matching `ws` `(socket, req)` signature) and WebSocket close codes/reasons.
   - Delay WebRTC connection and close events by `latencyTo()` (completing existing TODOs in `environment.ts`).
   - Optional helpers to simulate dropped connections / network partitions for failover testing.
2. **Signaling server (`src/server/signaling.ts`):**
   - Attach `WebSocketServer` (injected via `ServerConfig.WebSocketServer`) to `Server`.
   - Authenticate on connection establishment (`v=1` + session token / short-lived WS ticket) and immediately reject mismatched protocol versions with close code `4000`.
   - Implement message handlers: `ping`/`pong` (server time), `room.join`/`room.leave`, peer presence updates (including peer public keys), `signal.offer`/`signal.answer`/`signal.ice` relay.
   - Implement broadcaster nomination & epoch management (`broadcaster.assigned`, `broadcaster.claim`, disconnect-triggered failover).
   - Implement `events.commit` and `snapshot.commit`: enforce that the room has `persistence_mode = 'persisted'` (rejecting commits for `'p2p_only'` rooms), and validate broadcaster `epoch`, monotonic `seq`, and originator Web Crypto signatures before inserting into `room_events`.

### Deterministic Test Targets
- Protocol version mismatch closes immediately with expected code; invalid/revoked token rejected on connect.
- Multi-client signaling + WebRTC establishment across 3+ `MockClient`s with realistic simulated latencies in one test.
- Broadcaster failover: broadcaster disconnects -> server increments epoch and nominates next peer -> stale broadcaster's late `events.commit` is rejected.
- `p2p_only` room rejects `events.commit` / `snapshot.commit` while still supporting full WebRTC signaling and broadcaster nomination.
- Forged event test: broadcaster attempts to commit an event signed by the wrong key -> server rejects it.

---

## Phase 5: Peer Mesh, Event Consistency Engine & Shared-State Client SDK (`src/library/`)

Build the game-facing library (`dist/lobby.min.js`) providing authenticated full-mesh WebRTC networking, time synchronization, ordered/eventual/transient events, snapshots, and the serverless-DB-style shared state API.

### Tasks
1. **Time sync & Hybrid Logical Clock (`src/common/hlc.ts`):**
   - RTT-compensated server clock offset estimator (`ping`/`pong`).
   - Deterministic HLC generator/comparator anchored to server time with `(physicalMs, logicalCounter, peerId)`.
2. **Peer Mesh & Authenticity (`src/library/mesh.ts`):**
   - Full-mesh `RTCPeerConnection` manager opening dedicated data channels: `ordered` (reliable), `eventual` (reliable), `transient` (unreliable/unordered).
   - Challenge-response peer handshake verifying each peer's Web Crypto signature against the server-supplied public key.
3. **Event Engine & Snapshots (`src/library/sync.ts`):**
   - **Ordered pipeline:** Sign proposal -> send to broadcaster -> broadcaster orders (`epoch`, `seq`), broadcasts to mesh, commits to server -> peers verify & apply -> resolve originator's confirmation Promise.
   - **Eventually consistent pipeline:** Built-in CRDT primitives:
     - `LWWRegister` (latest HLC assignment wins).
     - `Counter` / `CounterMap` / `VoteMap` (commutative additive values).
     - `ORSet` / `LWWMap` (optional collection primitives).
   - **Transient pipeline:** Fire-and-forget broadcast on unreliable channel.
   - **Periodic snapshots & peer-only hydration:**
     - In `persisted` rooms, broadcaster serializes compacted state + `(lastSeq, hlcWatermark)` on a `ClockAPI` interval / event-count threshold and commits `EVENT_TYPE = 'snapshot'`; late joiners hydrate from server snapshot + delta events + buffered live P2P events.
     - In `p2p_only` rooms, no events or snapshots are sent to the server; late joiners request a live snapshot directly from the broadcaster (or an active peer) over WebRTC and merge buffered live events.
4. **Public SDK API (`src/library/index.ts`):**
   - `LobbyClient` with full DI (`fetch`, `WebSocket`, `RTCPeerConnection`, `clock`, `crypto`).
   - Auth helpers (redirect + popup/`postMessage`), room lifecycle helpers (supporting `p2p_only` and `persisted` modes), and `room.defineState(...)` reactive shared structure with path/field notifications and confirmation Promises.

### Deterministic Test Targets
- Full multi-player game simulation in a single test (3–5 `MockClient`s with asymmetric latencies + mock Lobby server):
  - Concurrent ordered mutations arrive in identical order on all clients; confirmation Promises resolve after broadcaster ordering/persistence.
  - Concurrent eventually consistent assignments (LWW) and additive votes converge to identical state despite differing client latencies and skewed local clocks (corrected via server time sync).
  - Transient cursor updates arrive with simulated one-way latency without writing to `room_events`.
  - **`persisted` mode:** Broadcaster emits periodic snapshot -> new peer joins late -> hydrates snapshot + delta events + live mesh updates with zero missed or duplicate events; all peers leave and later rejoin -> restores full state from PostgreSQL.
  - **`p2p_only` mode:** Peers play, synchronize ordered/eventual/transient state, and a late joiner hydrates directly from the broadcaster over WebRTC -> assert zero rows written to `room_events`, and after all peers disconnect the room starts fresh.

---

## Phase 6: Operational Jobs, Statistics & Scalability Optimizations

Complete production readiness and long-term scaling enhancements.

### Tasks
1. **Scheduled Cleanup & Daily Statistics (`src/server/maintenance.ts`):**
   - `ClockAPI`-driven periodic cleanup jobs honoring `ServerConfig.cleanupDelays` (`unverifiedUserDays`, `inactiveSessionDays`, `inactiveUserDays`, `inactiveRoomDays`, expired `verification_emails`, expired `auth_codes`).
   - Daily aggregation into `daily_statistics`.
2. **Broadcaster-Only WebSocket Mode (Long-Term Optimization):**
   - Allow non-broadcaster peers to close their server WebSocket once connected to the peer mesh, receiving new peer introductions via the broadcaster and reconnecting to the server only on broadcaster timeout/failover.
3. **Partial Mesh (k-Connected Overlay) & Relay Fallback:**
   - Evolve `src/library/mesh.ts` so rooms above a configurable peer threshold maintain a k-connected peer graph with authenticated message forwarding and deduplication.
   - Add WebSocket relay / TURN fallback for peers behind restrictive NATs.

### Deterministic Test Targets
- Advance `MockClock` by days/months to verify cleanup removes expired unverified users, sessions, rooms, and auth codes while preserving active data, and populates `daily_statistics`.
- Broadcaster-only WS mode: non-broadcaster peers disconnect WS, continue playing over WebRTC, detect broadcaster drop, reconnect to server, elect a new broadcaster, and resume without data loss.
- Partial mesh test (e.g., 8–10 `MockClient`s with `k = 3`): signed actions propagate across hops, peers verify originator signatures, and state converges identically.

---

## Future Considerations (Under Exploration)

### Federation (Cross-Server Accounts)
Cross-server federation is under consideration so players with an account on one Lobby server can join games hosted on another Lobby server without creating duplicate accounts:

- **Game chooses the room's Lobby server:** Each game continues to select which Lobby server hosts its rooms, and clients connect directly to that game's Lobby server for low-latency signaling, room discovery, and WebRTC coordination (avoiding server-to-server proxy hops in the real-time path).
- **Two-step federated login:** For registered users, the Lobby login screen becomes a two-step flow:
  1. Enter a domain-qualified username (e.g., `alice@lobby.example.com`; bare usernames default to the current Lobby server).
  2. If the domain matches the current Lobby server, proceed with normal local login; if the domain points to another Lobby server, redirect to the user's home Lobby server to complete authentication and return a signed identity assertion (OIDC / OAuth 2.0) to the game's Lobby server.
- **Friends & Visibility (Open Design Area):** When a game requests `friends` / `friends:read` scopes, the federated login flow authorizes sharing the user's friend relationships with the game's Lobby server so `friends`-only room visibility and friend lists can be evaluated locally. Exact cross-server friend handle resolution, caching, and privacy rules remain to be designed.

### External Identity Providers (OIDC) & Lighter Guest Onboarding
- **Pluggable OIDC Login:** Allow self-hosted Lobby servers to optionally configure external OIDC providers (e.g., Google, GitHub, Discord, or custom OIDC issuers) alongside native Lobby accounts and guest sessions.
- **Lower-Friction Guest Flow:** Explore direct/one-click guest session creation for games that want instant jump-in play without a redirect/popup round-trip, while preserving the option to upgrade to a full account later.

### Avatars, VR Hand/Finger Tracking & VRM Extensions
The built-in parametric avatar system (`users.avatar` JSONB with `{ type: 'parametric', version: 1, ... }`) and `ThreeAvatarController` (`group`, `headGroup`, `bodyGroup`, `setExpression`, `setAudioLevel`, `update`, `dispose`) are structured for future 3D/VR extensions without breaking existing games:

- **VR Controller Hands & Articulated Finger Tracking (`XRHand`):**
  - Extend `createThreeAvatar(THREE, avatar, { hands: 'simple' | 'articulated' })` with optional `leftHandGroup` / `rightHandGroup` inheriting the avatar's `headColor` and `shirtColor` (cuffs/gloves), plus `setHandPose(side, { position, quaternion, trigger, grip })` for lightweight controller-driven hands and `setHandJoints(side, joints)` for full 25-joint WebXR finger tracking.
  - Provide optional compact finger-curl quantization helpers (~20–30 bytes per hand) so head + both hands + all 10 fingers stream cleanly over Lobby's `transient` WebRTC channel at 30–60 Hz.
- **Optional `.vrm` Avatar Uploads / External VRM Support:**
  - Extend the `AvatarConfig` discriminated union with `{ type: 'vrm', version: 1, url: ... }` and an async `loadThreeAvatar(THREE, avatar, options)` helper returning the same `ThreeAvatarController` interface (mapping `headGroup` to the VRM head bone, `setAudioLevel()` to VRM `aa`/`oh` blendshapes, and `setHandPose`/`setHandJoints` to VRM humanoid hand/finger bones), automatically falling back to the low-poly parametric avatar while loading or on low-power devices.
