# Lobby System Repository

**A backend and library for creating and managing game lobbies, rooms, and real-time game events, built with Node.js, PostgreSQL, and designed for WebRTC peer-to-peer gaming.**

This repository contains the code for a robust and flexible lobby system designed to facilitate multiplayer games.
It provides the foundation for features like user management, room creation, user joining, and handling real-time game events with persistence and different consistency levels.

> **No server setup required:** You don't need to host your own Lobby server to build a multiplayer game or app. Include the client SDK directly from **`https://lobby.serializer.ca/lobby.min.js`** and point `LobbyClient` at **`https://lobby.serializer.ca`**. Self-hosting instructions below are only needed if you want to run your own server instance.

## Projects Using Lobby

  * **[Voice](https://voice.serializer.ca/)** ([source](https://github.com/flackr/voice)) — Installable peer-to-peer voice, video, screen share, and text chat PWA with friends and room invites.
  * **[Wormy](https://flackr.github.io/wormy/)** ([source](https://github.com/flackr/wormy)) — Multiplayer snake game using Lobby rooms, automatic broadcaster-hosted simulation, and synchronized room time.
  * **[P2P Chat Example](examples/chat/index.html)** — Runnable reference app included in this repository demonstrating auth, shared state, and spatial voice chat.

## Key Features

  * **User Management:**
      * User registration and authentication (basic user table structure included).
  * **Room Management:**
      * Create and manage game rooms with various visibility settings (public, friends-only, private with room codes).
      * Room descriptions and customizable names.
      * Unique room URLs for direct session access.
  * **User Room Membership:**
      * Users can join and leave rooms.
      * Track users currently in a room.
  * **Event Handling:**
      * Flexible event system for capturing and processing game actions within rooms.
      * Event persistence in a PostgreSQL database for asynchronous gameplay and history.
      * **Three Event Types:**
          * **Ordered Events (Critical):** For core game state changes requiring strict global ordering and consistency, processed through a central broadcaster.
          * **Eventually Consistent Events (Non-Critical):** For updates where minor inconsistencies are acceptable, distributed directly peer-to-peer with timestamp-based ordering.
          * **Transient Events (Ephemeral):** For real-time, UI-focused updates like mouse positions that are not persisted and only relevant to active players.
  * **Game State Management:**
      * Stores and updates room game state as JSON blobs in the database.
      * Tracks the timestamp of the last processed event to ensure correct state replay and asynchronous consistency.
  * **Experience Definition:**
      * `experiences` table to define different game types with URLs, names, descriptions, and other details.
      * Mapping from URLs to specific game experiences.
  * **TypeScript Ready:**  Codebase designed with TypeScript types for improved maintainability and type safety.

## Technologies Used

  * **Backend:**
      * **Node.js:**  Runtime environment for the server-side logic.
      * **PostgreSQL:** Relational database for persistent storage of users, rooms, events, and game state.
      * **`pg` library:** PostgreSQL client for Node.js.
      * **`ws` (To be implemented):** For initial signaling and potential server-assisted communication (though the core game is P2P).
      * **`http` module:** Node.js core HTTP module (used in mock fetch).
  * **Frontend (Conceptual/Library Focus):**
      * **WebRTC:**  For peer-to-peer data channel communication within game rooms.
      * **JavaScript/TypeScript:**  For frontend and library code.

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

    * Execute the database schema creation scripts. This will create the necessary tables (`users`, `rooms`, `room_users`, `room_events`, `room_states`, `experiences`).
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

For the full system design and phased roadmap, see:
  * **[Architecture Design (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)** — Delegated auth codes, Web Crypto peer identity, versioned WebSocket signaling, mesh topology, broadcaster ordering, server-anchored time sync, shared-state SDK, and unidirectional friends/room access control.
  * **[Shared Data Structures (`docs/DATA_STRUCTURES.md`)](docs/DATA_STRUCTURES.md)** — Supported shared data structures (`room.state`), modification commands, conflict-resolution rules, and proposed concurrent-safe list/set/transaction extensions.
  * **[Implementation Plan (`docs/PLAN.md`)](docs/PLAN.md)** — Phased milestones and deterministic testing targets.

This lobby system employs a hybrid client-server and peer-to-peer architecture:

  * **Database (PostgreSQL):** Serves as the persistent data store for users, rooms, event history, and game states.
  * **Node.js Backend (Optional/Signaling - To be implemented):**
      * Used for initial user authentication and room listing/discovery.
      * WebRTC signaling (exchange of SDP and ICE candidates between peers).
  * **WebRTC Data Channels (Peer-to-Peer):**  The primary communication channel for real-time game events between players within a room, enabling low-latency interaction.
  * **Event Handling Flow:**
      * **Ordered Events:** Generated peer -\> Broadcaster -\> All Peers (in order) -\> Database (persistence).
      * **Eventually Consistent Events:** Generated peer -\> Directly broadcast to all peers -\> Optionally database (persistence).
      * **Transient Events:** Generated peer -\> Directly broadcast to all *active* peers (no persistence).

## Contribution Guidelines

Contributions are welcome\! To contribute to this repository:

1.  Fork the repository.
2.  Create a new branch for your feature or bug fix: `git checkout -b feature/your-feature-name` or `git checkout -b fix/bug-fix-name`.
3.  Make your changes and commit them: `git commit -m "Add your descriptive commit message"`.
4.  Push your branch to your fork: `git push origin feature/your-feature-name`.
5.  Create a pull request to the main repository.

Please follow coding style conventions used in the project and provide clear and concise commit messages and pull request descriptions.

## License

This project is licensed under the Apache 2.0 License - see the [LICENSE.md](LICENSE.md) file for details.

-----

**Project Status: Under Development**

This project is currently under active development and is not yet feature-complete. Expect changes and updates as development progresses.

