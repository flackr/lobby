# AGENTS.md

Guidance for AI coding agents and developers working on the **Lobby** repository.

## Project Overview

Lobby is a TypeScript multiplayer game lobby backend, client library, and web UI built on Node.js and PostgreSQL, designed for hybrid client-server and WebRTC peer-to-peer gaming:

- **Backend (Node.js + PostgreSQL):** Handles user authentication, sessions, email verification, room management, event persistence, and WebRTC signaling (WebSockets).
- **Client Library (`src/library/`):** Bundled for games to join rooms and exchange real-time events over WebRTC data channels.
- **Event Consistency Model (by design):**
  - **Ordered Events:** Critical game state updates routed through a broadcaster for strict global order and persisted to the database.
  - **Eventually Consistent Events:** Non-critical updates sent peer-to-peer with timestamp ordering (optionally persisted).
  - **Transient Events:** Ephemeral real-time updates (e.g., cursor positions) sent only to active peers without persistence.

> Note: This project is under active development. Check the existing source files rather than assuming every planned feature in `README.md` or `docs/` is already implemented. For the target design and phased roadmap, see `docs/ARCHITECTURE.md` and `docs/PLAN.md`.

---

## Navigating the Codebase

Prefer `git` commands over recursive directory scans so ignored/generated directories (`node_modules/`, `dist/`) are automatically excluded:

- **List tracked files:**
  ```bash
  git ls-files
  git ls-files src/ test/
  ```
- **Search code and tests:**
  ```bash
  git grep "AuthenticationHandler"
  git grep -n "now()" -- src/ test/
  ```
- **Check local changes / untracked files:**
  ```bash
  git status
  ```

---

## Project Structure

```text
.
├── deploy/
│   └── lobby.service            # Example systemd unit for running the Lobby server in production
├── docs/
│   ├── ARCHITECTURE.md          # System architecture (auth codes, Web Crypto keys, signaling, mesh, shared state)
│   ├── GAME_AUTHOR_GUIDE.md     # Guide for game authors integrating the Lobby client SDK
│   └── PLAN.md                  # Phased implementation roadmap and deterministic test targets
├── examples/
│   └── chat/                    # Runnable P2P chat & voice example using dist/lobby.min.js
├── src/
│   ├── common/                  # Shared abstractions, types, and utilities (used by server, client, and tests)
│   │   ├── interfaces.ts        # ClockAPI, WebSocketInterface, RTCPeerConnectionInterface, RTCDataChannelInterface
│   │   ├── types.ts             # Shared data types (User, Session, Keys, Auth, Friends, Rooms)
│   │   ├── crypto.ts            # Shared Web Crypto ECDSA P-256 keygen, canonicalization, sign/verify helpers
│   │   ├── hlc.ts               # ServerTimeSync (RTT-compensated offset) and HybridLogicalClock (HLC)
│   │   ├── logger.ts            # Configurable verbosity logger (`silent` | `error` | `warn` | `info` | `debug`)
│   │   ├── protocol.ts          # Versioned WebSocket wire protocol constants & message types (v1)
│   │   ├── priority_queue.ts    # Binary-heap PriorityQueue<T> (used by MockClock, etc.)
│   │   └── util.ts              # Shared helper functions
│   ├── server/                  # Node.js backend
│   │   ├── index.ts             # Production entry point (loads .env, pg.Pool, nodemailer, starts Server)
│   │   ├── initialize.ts        # CLI database migration/initialization entry point (`npm run initialize`)
│   │   ├── policy.ts            # CLI helper for managing base_url approval policies (`npm run policy`)
│   │   ├── server.ts            # Server class, HTTP/WS routing, CORS, static file serving, DI interfaces
│   │   ├── user.ts              # AuthenticationHandler (registration, login, OAuth auth codes, scoped sessions, keys)
│   │   ├── crypto.ts            # Server AES-256-GCM encryption/decryption for user private keys at rest
│   │   ├── friends.ts           # FriendsHandler (unidirectional friends API)
│   │   ├── rooms.ts             # RoomsHandler (base_url approval policies, room CRUD, visibility, join hydration)
│   │   ├── signaling.ts         # SignalingHandler (versioned WS signaling, broadcaster epochs, event/snapshot commits, relay, live stats)
│   │   ├── stats_page.ts        # Self-contained live telemetry dashboard HTML served at hidden /stats URL
│   │   ├── maintenance.ts       # MaintenanceHandler (ClockAPI-driven cleanup jobs and daily_statistics rollups)
│   │   ├── db.ts                # Versioned PostgreSQL migrations (`runMigrations`, `initializeDatabase`, `cleanupDatabase`)
│   │   └── types.ts             # PGInterface (common query interface for pg.Pool and PGlite)
│   ├── library/                 # Client SDK bundled for games -> dist/lobby.min.js (IIFE global `lobby`)
│   │   ├── index.ts             # LobbyClient, LobbyRoom, auth/session/room helpers, public SDK exports
│   │   ├── mesh.ts              # PeerMesh (authenticated full-mesh WebRTC + ordered/eventual/transient channels)
│   │   ├── sync.ts              # SharedState dictionary + Proxy API (ordered/eventual/transient with (seq, hlc) ordering)
│   │   └── voice.ts             # VoiceChat (opt-in WebRTC voice, spatial audio pan/fade, PTT, VAD, per-peer levels)
│   └── public/                  # Lobby web UI -> dist/bundle.min.js + copied HTML/CSS
│       ├── index.html
│       ├── index.ts
│       └── css/style.css
├── test/
│   ├── mock/                    # Deterministic in-process simulation and mock infrastructure
│   │   ├── clock.ts             # MockClock (virtual timers + performance.now)
│   │   ├── clock.test.ts        # Unit tests for MockClock
│   │   ├── db.ts                # MockDB (in-memory PGlite synced to MockClock)
│   │   ├── db.test.ts           # Tests for MockDB time override & schema init/cleanup
│   │   ├── environment.ts       # MockEnvironment & MockClient (virtual HTTP, WS, WebRTC, latency, IPs, cookies)
│   │   ├── environment.test.ts  # Tests for MockEnvironment (HTTP fetch, WebSocket, WebRTC)
│   │   ├── transport.ts         # MockTransport (in-memory email capture)
│   │   └── lobby.ts             # Helper wiring Server + MockDB + MockClock + MockTransport
│   └── server/                  # Server and feature integration tests
│       └── user.test.ts         # End-to-end tests for registration, verification, login/logout, rate limiting
├── rollup.config.js             # Bundles server (ESM), library (IIFE), and public UI (IIFE + static assets)
├── tsconfig.json                # TypeScript config (ESNext, allowImportingTsExtensions, verbatimModuleSyntax)
├── eslint.config.mjs            # ESLint flat config (typescript-eslint + eslint-plugin-jest)
├── .prettierrc                  # Prettier formatting rules
├── .env.template                # Environment variable template for local server runs
└── .github/workflows/test.yml   # CI workflow (Node 22, npm test)
```

---

## Development Commands & Conventions

### Requirements & Scripts
- **Runtime:** Node.js >= 22 (ESM `"type": "module"`).
- **Run all tests:** `npm test` (runs Jest with `node --experimental-vm-modules`).
- **Run a single test file:** `npm test -- test/mock/clock.test.ts`
- **Build bundles (`dist/`):** `npm run build`
- **Run server directly:** `npm run start` (requires configured `.env` and PostgreSQL).
- **Manage `base_url` policies:** `npm run policy -- <list|get|set|remove> ...`
- **Dev mode (watch client + server):** `npm run dev` (or `dev:client` / `dev:server`).
- **Lint / Fix / Format:** `npm run lint`, `npm run lint:fix`, `npm run format`.

### TypeScript & Style Conventions
- **Relative imports with `.ts` extensions:** `tsconfig.json` enables `allowImportingTsExtensions` and `rewriteRelativeImportExtensions` so Node (`--experimental-transform-types`), Rollup, and `ts-jest` work consistently.
- **Explicit type-only imports:** `verbatimModuleSyntax: true` is enabled—always use `import type { ... }` for types.
- **Private class fields:** Prefer ES `#privateField` syntax over TypeScript `private`.
- **Formatting:** Prettier uses 2-space indentation, single quotes, semicolons, and `es5` trailing commas.
- **Jest imports:** Explicitly import `{ describe, expect, test }` from `@jest/globals` (ESM mode).

---

## Testing Philosophy & Guidelines

**Everything in this project must be tested deterministically in-process.**

Do **not** write tests that depend on:
- Real wall-clock time (`Date.now()`, real `setTimeout`, sleeps, or timing races).
- Real TCP ports, real HTTP/WebSocket sockets, or external network access.
- An external PostgreSQL instance or SMTP server.
- Separate OS processes for clients and servers.

Instead, **run the mock server and all simulated client instances together in a single test** inside a shared `MockEnvironment` driven by a shared `MockClock`.

### 1. Design Production Code for Dependency Injection

All code under `src/` must accept external dependencies via interfaces so tests can swap in deterministic mocks without monkey-patching globals:

- **Time & timers:** Accept `ClockAPI` (`src/common/interfaces.ts`, defaulting to `defaultClockAPI`). Never call global `setTimeout`, `setInterval`, `requestAnimationFrame`, or `performance.now()` directly in testable logic.
- **Database:** Accept `PGInterface` (`src/server/types.ts`). Use SQL `now()` for timestamps and expiration comparisons rather than passing JavaScript `new Date()` values, so `MockDB` automatically keeps database timestamps in sync with `MockClock`.
- **Networking:** Accept injected factories/constructors (`createServer`, `WebSocketServer`, `WebSocket`, `RTCPeerConnection`, `fetch`) typed against the interfaces in `src/common/interfaces.ts` and `src/server/server.ts`.
- **Email / external services:** Accept `TransportInterface` (`src/server/server.ts`) so tests can capture and inspect outgoing mail via `MockTransport`.

### 2. Core Test Infrastructure (`test/mock/`)

#### `MockClock` (`test/mock/clock.ts`)
A deterministic virtual clock backed by `PriorityQueue`, exposing a `ClockAPI` via `clock.api()`:
- **Manual control (default `new MockClock()`):** Use when testing exact timer ordering, intervals, frame callbacks, or interleaving steps:
  - `await clock.advanceBy(ms)` — advances time by `ms` milliseconds, firing due callbacks in order.
  - `await clock.advanceTo(ms)` — advances time to an absolute timestamp.
  - `await clock.advanceUntil(predicate)` — runs scheduled callbacks until `predicate(nextTask)` returns `true`.
  - `await clock.advanceUntilIdle()` — drains all scheduled work, including timers scheduled asynchronously by promises returned from callbacks.
- **Auto-advance mode (`new MockClock({ autoAdvance: true })`):** Automatically drains scheduled timers/network deliveries on microtasks so `await client.fetch(...)` and WebSocket/WebRTC exchanges complete seamlessly, while still letting you jump forward deterministically with `clock.advanceBy(ms)` (e.g., to test rate-limit windows, token expiry, or session cleanup).

#### `MockDB` (`test/mock/db.ts`)
An in-memory PostgreSQL database powered by `@electric-sql/pglite` implementing `PGInterface`:
- Creates a `test_override` schema placed ahead of `pg_catalog` in `search_path`, overriding `now()`, `clock_timestamp()`, and `statement_timestamp()` from a `mock_time` table.
- Whenever `clock.now()` advances, the next `db.query(...)` automatically updates `mock_time` before executing.
- Pass `{ clock, setup }` when constructing a `MockDB` (e.g., running `initializeDatabase(db)` in `setup`), and await `db.initialized` if needed before starting work. Close standalone `MockDB`/`PGlite` instances with `await db.close()`.

#### `MockEnvironment` & `MockClient` (`test/mock/environment.ts`)
Simulates an entire multi-client network (servers and browser/game clients) in a single test:
- `const world = new MockEnvironment(clock);`
- `const client = world.createClient({ address, ip, latency });`
  - Assigns each client a unique deterministic internal IP (`10.x.x.x`) unless overridden—useful for testing per-IP rate limits and multi-device sessions.
  - Maintains an isolated cookie jar per client and hostname (automatically handling `Set-Cookie` and `Cookie` headers on `client.fetch(...)`).
  - Simulates network latency on `MockClock` (`client.latencyTo(other)` averages each side's configured `latency` unless overridden) across HTTP `fetch`, `WebSocket` connect/send/close, and `RTCDataChannel` send/close.
  - Provides per-client virtual constructors:
    - `client.createServer(callback)` & `new client.WebSocketServer({ server })` for hosting mock servers at `client`'s `address` (hostname) and port.
    - `client.fetch(url, init)` for HTTP requests (supports `FormData`, strings, buffers, streams, headers, cookies).
    - `new client.WebSocket(url)` for WebSocket connections to a `MockWebSocketServer`.
    - `new client.RTCPeerConnection()` for P2P offer/answer/ICE negotiation and `RTCDataChannel` messaging between `MockClient` instances.

#### `MockTransport` (`test/mock/transport.ts`)
In-memory `TransportInterface` implementation. Call `transport.getLastMail()` to retrieve and clear the most recently sent email (e.g., to assert recipients and extract verification codes).

#### `test/mock/lobby.ts`
Shared helper for server tests (`clock`, `lobbyDb`, `createLobbyServer(environment)`):
- Initializes `lobbyDb` with the full schema and seeded `safe_names` (`'alice'`, `'bob'`, `'cathy'`, `'donald'`).
- Wires `Server` with `MockDB`, `MockClock`, `MockTransport`, `clientServer.createServer`, and small `limits` for fast rate-limit tests.
- **Test isolation note:** Because `lobbyDb` is shared across tests in a suite, use distinct usernames/emails per test and always `await server.close()` when finished. For destructive schema or migration tests (like `test/mock/db.test.ts`), create an isolated `MockDB` / `PGlite` instance and close it at the end of the test.

### 3. Patterns for Writing Tests

- **Multi-client + server flows in one test:** Create one `MockEnvironment`, host the `Server` on a server client (`createLobbyServer(world)`), and create as many `world.createClient(...)` instances as needed to test interactions between distinct users, devices, IPs, or peers (see `test/server/user.test.ts`).
- **Testing timing, expiration, and rate limits:** Never wait in real time. Advance `clock` with `await clock.advanceBy(ms)` (or `advanceTo` / `advanceUntilIdle`) to verify rate-limit resets, verification code expiration, session timeouts, retries, or latency-dependent event ordering, and assert exact virtual timestamps with `expect(world.clock.now()).toBe(...)`.
- **Testing WebSocket & WebRTC peer connections:** Run all peers and the signaling server in the same `MockEnvironment`, connect via each client's `WebSocket` and `RTCPeerConnection`, exchange SDP/ICE candidates deterministically, and assert message delivery and virtual latency (see `test/mock/environment.test.ts`).
- **Keep the mocks tested:** Whenever you add or extend capabilities in `test/mock/` (e.g., new WebRTC behaviors, latency simulation, or clock features), add corresponding unit tests in `test/mock/*.test.ts`.
