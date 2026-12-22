# Server & TURN Setup Guide

This guide covers self-hosting your own **Lobby** server on Linux (Node.js + PostgreSQL + reverse proxy) and configuring a **TURN server (`coturn`)** for reliable WebRTC connectivity behind restrictive NATs and firewalls.

> **Using the hosted server instead?** If you only want to build a game or app on top of Lobby, you don't need to host a server—point `LobbyClient` at `https://lobby.serializer.ca/` (see [`docs/GAME_AUTHOR_GUIDE.md`](GAME_AUTHOR_GUIDE.md)).

---

## 1. Prerequisites

- **Node.js >= 22** (ESM runtime)
- **PostgreSQL 14+**
- **SMTP server** (or transactional mail relay) for email verification / account recovery
- **Reverse proxy with TLS** (e.g., `nginx` or `Caddy`) for HTTPS and `wss://`
- *(Optional, recommended for voice/NAT traversal)* **`coturn`** TURN server with a public IPv4/IPv6 address and TLS certificate

---

## 2. Install & Initialize Lobby

```bash
git clone https://github.com/flackr/lobby.git /opt/lobby
cd /opt/lobby
npm ci
npm run build
```

### PostgreSQL Database

Create a dedicated database and user:

```bash
sudo -u postgres psql <<'SQL'
CREATE USER lobby WITH PASSWORD 'change-this-db-password';
CREATE DATABASE lobby OWNER lobby;
SQL
```

### Configure `.env`

Copy `.env.template` to `.env` and fill in your production values:

```bash
cp .env.template .env
```

Minimum recommended `.env`:

```ini
PORT=8000
EMAIL_FROM=no-reply@lobby.example.com
KEY_ENCRYPTION_SECRET=<generate with: openssl rand -hex 32>

DB_HOST=localhost
DB_PORT=5432
DB_NAME=lobby
DB_USERNAME=lobby
DB_PASSWORD=change-this-db-password

SMTP_HOST=localhost
SMTP_PORT=25
SMTP_SECURE=false

# Default policy for unlisted game origins: denied | p2p_only | relayed | persisted
DEFAULT_BASE_URL_APPROVAL=relayed
# Optional: start relaying data over WS immediately while WebRTC connects in the background,
# upgrading to direct P2P seamlessly once ready (only applies when relay is allowed).
# RELAY_BEFORE_P2P=true
# Default server TURN permissions for unlisted origins: data,audio (video off by default)
DEFAULT_TURN_POLICY=data,audio
```

Run database migrations (safe to re-run after every deploy):

```bash
npm run initialize
```

### Running with `systemd` & `nginx`

Install the provided unit file [`deploy/lobby.service`](../deploy/lobby.service):

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin lobby
sudo chown -R lobby:lobby /opt/lobby
sudo cp deploy/lobby.service /etc/systemd/system/lobby.service
sudo systemctl daemon-reload
sudo systemctl enable --now lobby
journalctl -u lobby -f
```

Configure `nginx` to forward `X-Real-IP` and WebSocket upgrades for `/ws`:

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

### Promote Your Admin Account

After registering your own user account on the Lobby web UI, grant admin access in PostgreSQL to unlock `/admin/stats` and `/admin/users`:

```bash
sudo -u postgres psql -d lobby -c "UPDATE users SET access_level = 'admin' WHERE username = 'your-username';"
```

---

## 3. Setting Up a TURN Server (`coturn`)

Direct peer-to-peer WebRTC works for most home networks using STUN, but symmetric NATs, strict corporate firewalls, and some mobile carriers block direct UDP peer connections. Configuring a TURN server lets peers connect seamlessly via **Standard ICE** (ICE always prefers direct P2P first and only falls back to TURN relay when direct NAT traversal fails).

Lobby uses **ephemeral HMAC-SHA1 time-limited credentials** (`use-auth-secret` / `draft-uberti-behave-turn-rest`), so Lobby never exposes a static TURN password to browsers and automatically refreshes credentials before they expire.

### 3.1 Install `coturn`

On Debian / Ubuntu:

```bash
sudo apt update
sudo apt install -y coturn
```

Enable the service in `/etc/default/coturn` (if present on your distro):

```ini
TURNSERVER_ENABLED=1
```

### 3.2 Generate a Shared Secret

Generate a strong secret shared between `coturn` and Lobby:

```bash
openssl rand -hex 32
```

### 3.3 Configure `/etc/turnserver.conf`

Replace `turn.example.com`, `<YOUR_PUBLIC_IP>`, and `<SHARED_SECRET>` below. If you use Let's Encrypt (`certbot`), point `cert` and `pkey` at your certificate files (and make sure the `turnserver` user can read them, e.g., via a deploy hook copying them to `/etc/coturn/certs/` owned by `turnserver:turnserver`).

```ini
# Network ports
listening-port=3478
tls-listening-port=5349

# Relay UDP port range (open these in your firewall!)
min-port=49152
max-port=65535

# Advertised realm (usually your TURN hostname)
realm=turn.example.com

# If your server is behind NAT (e.g. cloud VM with private + elastic IP), set:
# external-ip=<YOUR_PUBLIC_IP>/<YOUR_PRIVATE_IP>

# Ephemeral HMAC-SHA1 REST authentication (matches TURN_SECRET in Lobby .env)
use-auth-secret
static-auth-secret=<SHARED_SECRET>

# TLS certificate for turns:// (port 5349, recommended for strict firewalls)
cert=/etc/coturn/certs/fullchain.pem
pkey=/etc/coturn/certs/privkey.pem
no-tlsv1
no-tlsv1_1

# Security: block relaying to loopback / private RFC1918 networks (prevents SSRF)
no-multicast-peers
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.0.0.0-192.0.0.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff

# Optional abuse/bandwidth protection
# total-quota=100
# bps-capacity=0
# max-bps=3000000

fingerprint
lt-cred-mech
no-cli
```

Start and enable `coturn`:

```bash
sudo systemctl enable --now coturn
sudo systemctl status coturn
```

### 3.4 Open Firewall Ports

Make sure your firewall / cloud security group allows:

| Port | Protocol | Purpose |
| :--- | :--- | :--- |
| `3478` | UDP & TCP | STUN / TURN (plain) |
| `5349` | TCP & UDP | TURNS (TURN over TLS — essential for restrictive corporate firewalls) |
| `49152–65535` | UDP | Relayed peer media/data allocations |

Example with `ufw`:

```bash
sudo ufw allow 3478/udp
sudo ufw allow 3478/tcp
sudo ufw allow 5349/tcp
sudo ufw allow 5349/udp
sudo ufw allow 49152:65535/udp
```

### 3.5 Connect Lobby to Your TURN Server

Add the TURN variables to Lobby's `.env`:

```ini
# Comma-separated TURN/TURNS URLs issued to allowed origins (data + audio)
TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:5349?transport=tcp
TURN_SECRET=<SHARED_SECRET>
TURN_TTL_SECONDS=3600

# Default TURN scope for unlisted game base_urls (default: data,audio)
DEFAULT_TURN_POLICY=data,audio
```

Restart Lobby:

```bash
sudo systemctl restart lobby
```

### 3.6 Optional: Enforcing Lower Bandwidth When Video TURN Is Disallowed

With a single TURN server, `turn_video = false` prevents the Lobby SDK's `VideoChat` from using TURN, but a modified client holding credentials for `TURN_URLS` could still attempt to push video through it.

For **hard server-side bandwidth enforcement**, run two `coturn` instances on different ports with **distinct `static-auth-secret` values**:

1. **Low-bandwidth TURN (data + audio, default):** In `/etc/turnserver.conf` (ports `3478` / `5349`, secret `<LOW_BW_SECRET>`), set:
   ```ini
   # ~150 KB/s (~1.2 Mbps) or ~32 KB/s (~256 kbps) per allocation — plenty for game data + Opus audio
   max-bps=32000
   ```
2. **High-bandwidth Video TURN (only for `turn_video = true` origins):** Run a second `coturn` instance (e.g. `/etc/turnserver-video.conf` on ports `3479` / `5350` with a separate relay port range like `40000–49151`, a **different** `static-auth-secret=<VIDEO_SECRET>`, and a higher `max-bps=3000000`).
3. Configure both in Lobby's `.env`:
   ```ini
   TURN_URLS=turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp
   TURN_SECRET=<LOW_BW_SECRET>

   TURN_VIDEO_URLS=turn:turn.example.com:3479?transport=udp,turns:turn.example.com:5350?transport=tcp
   TURN_VIDEO_SECRET=<VIDEO_SECRET>
   ```

When configured this way:
- Origins with `turn_video = false` **never** receive credentials for `TURN_VIDEO_URLS` (and cannot authenticate to it because the secret is distinct).
- Origins with `turn_video = true` use `TURN_URLS` for `PeerMesh` (data) and `VoiceChat` (audio), and `TURN_VIDEO_URLS` for `VideoChat` (camera/screen share).
- Traffic on **both** TURN instances is reported as **Server Relayed Traffic (WS + TURN)** on `/admin/stats`.

> **Note:** Keep public STUN servers in `ICE_SERVERS` (or leave `ICE_SERVERS` unset to use Lobby's built-in Google/Cloudflare STUN list). Do **not** put static TURN credentials in `ICE_SERVERS`, because `ICE_SERVERS` is sent to all clients in `welcome` without `base_url` policy gating. If you must use static server TURN credentials instead of `TURN_SECRET`, put them in `TURN_SERVERS` / `TURN_VIDEO_SERVERS` so they remain gated by `base_url_policies`.

---

## 4. Managing Per-Origin Approval & TURN Policies

Lobby separates **room approval policy** (`denied`, `p2p_only`, `relayed`, `persisted`) from **server TURN permissions** (`turn_data`, `turn_audio`, `turn_video`) on the `base_url_policies` table:

- By default, unlisted origins get `DEFAULT_TURN_POLICY` (**`data,audio`** — TURN allowed for `PeerMesh` data channels and `VoiceChat` audio, **not** `VideoChat` video).
- Server TURN credentials are **never** sent in `welcome`; they are generated on `room.join` (and refreshed automatically before `TURN_TTL_SECONDS` expires) **only** when the room's `base_url` allows at least one subsystem (`data`, `audio`, or `video`).
- Peers whose data channel traverses TURN are automatically deprioritized during broadcaster election (just like WebSocket-relayed peers), preferring peers with direct P2P connectivity.
- Traffic sent through Lobby's server-issued TURN server is automatically reported as **Server Relayed Traffic (WS + TURN)** on `/admin/stats` (globally, per origin, and per room).
- Game authors can also supply their own TURN servers directly via the JavaScript SDK (`turnServers`), which bypasses Lobby's `base_url` restrictions and is not billed against Lobby's relayed traffic stats.

### Managing Policies via CLI (`npm run policy`)

```bash
# List defaults and all explicit base_url policies (including TURN flags)
npm run policy -- list

# Inspect a specific origin
npm run policy -- get https://voice.example.com

# Set approval level and TURN scope together
npm run policy -- set https://voice.example.com relayed --turn=data,audio,video "Trusted voice app"

# Update only TURN permissions for an origin (none | all | default | comma-separated data,audio,video)
npm run policy -- turn https://voice.example.com data,audio,video
npm run policy -- turn https://untrusted.example.com none
npm run policy -- turn https://voice.example.com default

# Remove an explicit policy row (reverts both approval and TURN to defaults)
npm run policy -- remove https://voice.example.com
```

### Managing Policies via `/admin/stats`

Signed-in admin users can visit `/admin/stats` to:
- See whether server TURN is configured and what the default TURN policy is.
- Monitor live and cumulative **Server Relayed Traffic (WS + TURN)** per origin and per room.
- Click any origin's **Policy** or **TURN** badge to toggle `Data`, `Audio`, and `Video` TURN permissions live (changes push updated TURN credentials to active rooms immediately).

---

## 5. Verifying Your TURN Server

1. **Verify `coturn` locally with `turnutils_uclient`:**
   ```bash
   # Generate a temporary username/credential pair matching coturn's HMAC-SHA1 format:
   EXPIRY=$(( $(date +%s) + 600 ))
   USER="${EXPIRY}:test"
   PASS=$(printf '%s' "$USER" | openssl dgst -sha1 -hmac "<SHARED_SECRET>" -binary | openssl base64)
   turnutils_uclient -v -u "$USER" -w "$PASS" -y turn.example.com
   ```
2. **Verify in a browser:**
   - Join a room on your Lobby instance and open `chrome://webrtc-internals` (or `about:webrtc` in Firefox).
   - Confirm the `RTCPeerConnection` config lists your `turn:` / `turns:` URL with a `<timestamp>:u<userId>` username, and check the `ice-candidate` / `candidate-pair` stats to verify `relay` candidates are gathered.
   - Check `/admin/stats` to confirm the header shows `Default TURN: data,audio` (not `not configured`).
