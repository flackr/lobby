# Lobby System Repository

**A backend and library for creating and managing game lobbies, rooms, and real-time game events, built with Node.js, PostgreSQL, and designed for WebRTC peer-to-peer gaming.**

This repository contains the code for a robust and flexible lobby system designed to facilitate multiplayer games.
It provides the foundation for features like user management, room creation, user joining, and handling real-time game events with persistence and different consistency levels.

> **No server setup required:** You don't need to host your own Lobby server to build a multiplayer game or app. Include the client SDK directly from **`https://lobby.serializer.ca/lobby.min.js`** and point `LobbyClient` at **`https://lobby.serializer.ca`**. Self-hosting instructions below are only needed if you want to run your own server instance.

## Projects Using Lobby

  * **[Voice](https://voice.serializer.ca/)** ([source](https://github.com/flackr/voice)) — Installable peer-to-peer voice, video, screen share, and text chat PWA with friends and room invites.
  * **[PuttPutt](https://puttputt.serializer.ca/)** ([source](https://github.com/flackr/puttputt)) — 3D & WebXR mini-golf game using Lobby rooms, shared state, and 3D spatial voice chat.
  * **[Wormy](https://wormy.serializer.ca/)** ([source](https://github.com/flackr/wormy)) — Multiplayer snake game using Lobby rooms, automatic broadcaster-hosted simulation, and synchronized room time.
  * **[P2P Chat Example](https://flackr.github.io/lobby/examples/chat/)** ([source](examples/chat/index.html)) — Live reference app demonstrating OAuth PKCE auth, shared state, and spatial voice chat.
  * **[Crypto & 60 Hz Signing Benchmark](https://flackr.github.io/lobby/examples/benchmark/)** ([results](docs/BENCHMARKS.md)) — Interactive browser benchmark measuring Ed25519, ECDSA P-256, HMAC-SHA256, and unsigned JSON overhead across devices.

## Key Features

  * **Delegated Auth & Zero-Custody Web Crypto Identity:**
      * First-party accounts, one-step guest accounts (upgradeable in place), and OAuth 2.0 Authorization Code + PKCE flows scoped per game `base_url`.
      * Clients generate **non-extractable Ed25519** signing keys (with automatic **ECDSA P-256** fallback) stored in IndexedDB per session and per `base_url`. The server never receives or stores private keys, and unreferenced retired keys are automatically cleaned up.
      * **Federation (Under Consideration):** Support for cross-server accounts (`user@domain`) where games run on their chosen Lobby server and users sign in via their home Lobby server is planned in [`docs/PLAN.md`](docs/PLAN.md).
  * **Room Management & Strict `base_url` Isolation:**
      * Create, list, update, and close rooms with `public`, `friends`, or `private` visibility and shareable room codes.
      * Both room listings and room-code joins (`joinRoom({ code })`) are **strictly scoped to the game's `base_url`** — room codes from one game or path can never collide with or leak into another game.
      * Per-origin approval policies (`denied`, `p2p_only`, `relayed`, `persisted`) and split TURN policies (`data`, `audio`, `video`).
  * **Hybrid WebRTC Mesh, NAT Traversal & Failover:**
      * Full and partial WebRTC data-channel meshes with automatic broadcaster election, quiesced zero-loss broadcaster handoff, optional eager WebSocket relay while P2P connects, peer-forwarded signaling, and split low-bandwidth/video TURN support.
  * **Shared State & Configurable Signing Modes:**
      * Proxy-based shared dictionary (`room.state`) with **three consistency tiers**:
          * **`ordered`:** Strict global ordering via the room broadcaster with optional PostgreSQL persistence and snapshots.
          * **`eventual`:** Direct peer-to-peer broadcast with Hybrid Logical Clock (HLC) causal ordering, LWW registers, commutative counters, and CRDT lists/sets.
          * **`transient`:** Unreliable, unordered WebRTC updates (cursors, transforms) with zero persistence and zero per-message signing overhead.
      * Configurable per-room `signingMode` (`'all'`, `'ordered'`, or `'none'`) for both `p2p_only` and `persisted` rooms so high-frequency 60–90 Hz action and VR games can tune authenticity vs. frame budget (see [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).
  * **Built-In Voice & Video Chat:**
      * Opt-in WebRTC voice (`VoiceChat`) with adaptive auto-VAD, push-to-talk, and Web Audio 2D/3D spatial panning, plus multi-track camera and screen-share video (`VideoChat`).
  * **Deterministic In-Process Test Suite:**
      * All server, database (`PGlite`), networking, WebRTC, and timing behaviors are tested deterministically in-process via `MockClock`, `MockDB`, and `MockEnvironment`.

## Technologies Used

  * **Backend:** Node.js (>= 22), TypeScript, PostgreSQL (`pg`), WebSockets (`ws`), `nodemailer`.
  * **Client SDK (`dist/lobby.min.js`):** Zero-dependency TypeScript/IIFE browser bundle using WebRTC DataChannels/MediaStreams, Web Crypto (`SubtleCrypto` + IndexedDB), Web Audio, and Screen Wake Lock.

## Self-Hosting Setup Instructions *(Optional)*

You only need these steps if you want to run your own Lobby server instead of using the hosted server at `https://lobby.serializer.ca/`. For a complete production walkthrough including **setting up a `coturn` TURN server**, TLS, firewall ports, and admin setup, see **[`docs/SERVER_SETUP.md`](docs/SERVER_SETUP.md)**.

1.  **Prerequisites:**

    * [Node.js](https://nodejs.org) (version \>= 22 recommended)
    * [PostgreSQL](https://www.postgresql.org)
    * `npm` package manager
    * `postfix` SMTP server

2.  **Clone the Repository:**

    ```bash
    git clone https://github.com/flackr/lobby.git
    cd lobby
    ```

3.  **Install Dependencies:**

    ```bash
    npm install
    ```

4.  **Database Setup:**

    * Create a PostgreSQL database for the lobby system (e.g., `lobby_db`).
    * Configure database connection details:
        * Copy `.env.template` file to `.env` in the root directory of the repository.
        * Replace with your PostgreSQL credentials.

5.  **SMTP settings:**

    * Update the SMTP variables in `.env` with the server credentials.

6.  **Run Database Initialization:**

    * Execute the idempotent schema migration runner (`users`, `sessions`, `auth_codes`, `user_keys`, `user_friends`, `base_url_policies`, `rooms`, `room_users`, `room_events`, `daily_statistics`, `database_migrations`):
    ```bash
    npm run initialize
    ```

7.  **Run the Server:**

    * The repository includes a Node.js server:
    ```bash
    npm run start
    ```

## Server Administration

### Approving Games (`base_url` Policies)

Each game is identified by its `base_url` (origin, or origin + path prefix without a trailing slash, such as `https://chat.example.com` or `https://games.example.com/chat`). Every `base_url` has an approval level:

- `denied` — cannot create rooms.
- `p2p_only` — can create peer-to-peer rooms with direct WebRTC signaling only (no server relay fallback or database persistence).
- `relayed` — can create P2P rooms with automatic WebSocket relay fallback when direct WebRTC fails, without server-side database persistence (this is the default).
- `persisted` — can create both P2P and server-persisted rooms (events and snapshots stored in PostgreSQL for async/reconnectable games).

Set the default level for unlisted games via `DEFAULT_BASE_URL_APPROVAL` in `.env` (defaults to `relayed`), and manage per-game overrides using the `policy` CLI helper:

```bash
# List the default level and all explicit base_url policies
npm run policy -- list

# Check the effective approval level for a specific game URL
npm run policy -- get https://chat.example.com

# Approve a game for server-side persistence (optional notes at the end)
npm run policy -- set https://chat.example.com persisted "Official chat demo"

# Restrict a game to P2P-only or deny room creation
npm run policy -- set https://untrusted.example.com denied "Abuse"

# Configure per-origin server TURN permissions (default: data,audio)
npm run policy -- turn https://voice.example.com data,audio,video
npm run policy -- turn https://untrusted.example.com none

# Remove an explicit override (falls back to DEFAULT_BASE_URL_APPROVAL / DEFAULT_TURN_POLICY)
npm run policy -- remove https://chat.example.com
```

Policy changes are stored in the `base_url_policies` PostgreSQL table and take effect immediately without restarting the server (and can also be toggled live from `/admin/stats`). See [`docs/SERVER_SETUP.md`](docs/SERVER_SETUP.md) for configuring a `coturn` TURN server with Lobby.

### Running with `systemd`

An example service unit is provided at [`deploy/lobby.service`](deploy/lobby.service). To deploy Lobby as a managed service (assuming installation at `/opt/lobby`):

```bash
# 1. Create a dedicated system user
sudo useradd --system --no-create-home --shell /usr/sbin/nologin lobby
sudo chown -R lobby:lobby /opt/lobby

# 2. Configure /opt/lobby/.env, install dependencies, build, and migrate
cd /opt/lobby
npm ci
npm run build
npm run initialize

# 3. Install and start the systemd service
sudo cp deploy/lobby.service /etc/systemd/system/lobby.service
sudo systemctl daemon-reload
sudo systemctl enable --now lobby

# 4. Inspect logs
journalctl -u lobby -f
```

When terminating TLS behind a reverse proxy such as nginx, forward the client IP (`X-Real-IP`) and WebSocket upgrade headers for `/ws`:

```nginx
location / {
    proxy_pass http://127.0.0.1:8000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /ws {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```

## Usage/Example

See the **[Game Author Guide (`docs/GAME_AUTHOR_GUIDE.md`)](docs/GAME_AUTHOR_GUIDE.md)** for a complete walkthrough of authenticating players, managing rooms, and defining shared state, along with the standalone **[P2P Chat Example (`examples/chat/`)](examples/chat/index.html)** (which connects to `https://lobby.serializer.ca/` out of the box—no local server required).

**Quick Example:**

```html
<script src="https://lobby.serializer.ca/lobby.min.js"></script>
```

```js
const client = new lobby.LobbyClient({
  serverUrl: 'https://lobby.serializer.ca',
  persistSession: true,
});

// Authenticate via redirect (or client.authenticateWithPopup({ scopes: ['profile', 'rooms'] }))
const auth =
  (await client.handleRedirectCallback()) || (await client.restoreSession());
if (!auth) {
  await client.startRedirectAuth({ scopes: ['profile', 'rooms'] });
}

const room = await client.joinRoom({ code: 'ABC123' });
// room.state is immediately available; defineState() optionally supplies default values
const chat = room.defineState({
  messages: [],
  topic: 'General',
  reactions: {},
  presence: {},
});

const stopMessages = chat.messages.on((node, change) => {
  if (change.op === 'push') console.log('New message:', change.item);
  else console.log('Messages:', node.get());
});
chat.reactions.on((node) => console.log('Reactions:', node.get()));
chat.presence.on((node) => console.log('Typing:', node.get()));
await chat.ready;

await chat.ordered.messages.push({ alias: auth.user.alias, text: 'Hello!' });
await chat.topic.set('Game Night');
await chat.reactions.at('🔥').add(1);
chat.transient.presence.at(room.clientId).set({ alias: auth.user.alias, typing: false });

// Stop observing when done:
stopMessages();
```

## Architecture Overview

For the full system design, benchmarks, and roadmap, see:
  * **[Game Author Guide (`docs/GAME_AUTHOR_GUIDE.md`)](docs/GAME_AUTHOR_GUIDE.md)** — End-to-end guide for integrating auth, rooms, shared state, voice/video, and reconnect handling.
  * **[Architecture Design (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)** — Delegated auth codes, zero-custody Web Crypto identity, versioned WebSocket signaling, mesh topology, broadcaster ordering, server-anchored time sync, shared-state SDK, and unidirectional friends/room access control.
  * **[Shared Data Structures (`docs/DATA_STRUCTURES.md`)](docs/DATA_STRUCTURES.md)** — Supported shared data structures (`room.state`), modification commands, conflict-resolution rules, and CRDT lists/sets/transactions.
  * **[Crypto & 60 Hz Benchmarks (`docs/BENCHMARKS.md`)](docs/BENCHMARKS.md)** — Real-device latency and 60 Hz / 90 Hz VR frame-budget measurements (Quest 3, Pixel 9, desktop) and `signingMode` guidance.
  * **[Server Setup Guide (`docs/SERVER_SETUP.md`)](docs/SERVER_SETUP.md)** — Self-hosting with PostgreSQL, coturn TURN, TLS, systemd, and admin telemetry.
  * **[Implementation Plan (`docs/PLAN.md`)](docs/PLAN.md)** — Phased milestones, future federation design, and deterministic testing targets.

This lobby system employs a hybrid client-server and peer-to-peer architecture:

  * **Database (PostgreSQL):** Serves as the persistent data store for users, scoped sessions, public signing keys, rooms, `base_url` policies, and (for `persisted` rooms) event history and snapshots.
  * **Node.js Backend (Auth, Discovery & Signaling):**
      * Handles authentication, scoped OAuth PKCE sessions, room discovery, per-origin approval/TURN policies, and WebSocket signaling (SDP/ICE exchange, broadcaster epoch coordination, and optional WS relay fallback).
  * **WebRTC Data Channels & Media (Peer-to-Peer):** The primary communication channel for real-time game events, voice, and video between players within a room.
  * **Event Handling Flow:**
      * **Ordered Events:** Peer → Broadcaster → All Peers (in strict sequence order) → Database (in `persisted` rooms).
      * **Eventually Consistent Events:** Directly broadcast peer-to-peer with causal `(baseSeq, HLC)` ordering (included in snapshots).
      * **Transient Events:** Directly broadcast over an unreliable WebRTC channel to active peers (no persistence, zero per-message signing).

## Contribution Guidelines

Contributions are welcome! To contribute to this repository:

1.  Fork the repository.
2.  Create a new branch for your feature or bug fix: `git checkout -b feature/your-feature-name` or `git checkout -b fix/bug-fix-name`.
3.  Make your changes and commit them: `git commit -m "Add your descriptive commit message"`.
4.  Push your branch to your fork: `git push origin feature/your-feature-name`.
5.  Create a pull request to the main repository.

Please follow coding style conventions used in the project and provide clear and concise commit messages and pull request descriptions.

## License

This project is licensed under the Apache 2.0 License - see the [LICENSE.md](LICENSE.md) file for details.

-----

**Project Status: Active Beta (Live in Production)**

Lobby is running in production at [`https://lobby.serializer.ca/`](https://lobby.serializer.ca/) and powers live apps including Voice, PuttPutt, and Wormy. Core auth, rooms, WebRTC mesh, shared state, voice/video, and deterministic test coverage are implemented; cross-server federation and external identity providers are under consideration for future milestones (see [`docs/PLAN.md`](docs/PLAN.md)).

