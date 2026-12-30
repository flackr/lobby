# Lobby Cryptographic & 60 Hz Signing Benchmarks

Lobby authenticates every peer WebRTC connection at handshake time using client-generated, non-extractable Web Crypto keys, and optionally signs individual `SharedState` mutations (`ordered` and `eventual`) to provide non-repudiation across untrusted broadcasters, partial-mesh forwarding, and server-persisted rooms.

Because high-frequency action and VR games (60–90 Hz) have tight per-frame CPU budgets, we benchmarked Lobby's envelope signing and verification against alternative cryptographic primitives and unsigned JSON across three representative device classes using the interactive benchmark at [`examples/benchmark/`](../examples/benchmark/index.html).

---

## Executive Summary

Measured at **60 Hz (16.67 ms/frame)** for a **10-player room** (each peer signs 1 small ~138 B input packet and verifies 9 remote packets per frame):

| Device | ECDSA P-256 (Lobby envelope) | Ed25519 (Web Crypto) | HMAC-SHA256 (Web Crypto) | Unsigned JSON (`signingMode: 'none'` / `transient`) |
| :--- | ---: | ---: | ---: | ---: |
| **Meta Quest 3** (3 logical cores, Oculus Browser 158) | **3.00 ms** (18.0% of 60 Hz; ~27% of 90 Hz VR) | **1.23 ms** (7.4% of 60 Hz) | **0.16 ms** (0.9%) | **0.01 ms** (0.1%) |
| **Google Pixel 9** (8 logical cores, Chrome 160) | **1.15 ms** (6.9% of 60 Hz) | **0.51 ms** (3.1% of 60 Hz) | **0.02 ms** (0.1%) | **0.00 ms** (0.0%) |
| **Laptop — AMD Ryzen AI 9 HX 370** (24 logical cores, Chrome 159) | **0.69 ms** (4.1% of 60 Hz) | **0.34 ms** (2.0% of 60 Hz) | **0.02 ms** (0.1%) | **0.00 ms** (0.0%) |

### Key Takeaways

1. **`Ed25519` is 2.0–2.4× faster than `ECDSA P-256` on every tested device.**
   - Lobby now prefers **`Ed25519`** by default (`keyAlgorithm: 'auto'`) and automatically falls back to **`ECDSA-P256`** on runtimes that lack Web Crypto Ed25519 support. Rooms seamlessly mix `Ed25519` and `ECDSA-P256` peers.
   - On Meta Quest 3, switching from ECDSA P-256 to Ed25519 cuts 10-player signed 60 Hz overhead from **3.00 ms down to 1.23 ms** while keeping full asymmetric non-repudiation.
2. **Browser Web Crypto does not parallelize across CPU cores.**
   - `Promise.all` batching 9 verifications (`Batch Verify ×9`) takes nearly identical wall time to 9 sequential verifications on both Quest 3 (`2.73 ms` vs `2.82 ms`) and Pixel 9 (`1.07 ms` vs `1.07 ms`), because Chromium serializes Web Crypto operations on its crypto worker queue.
3. **Constrained VR headsets feel per-message asymmetric signing at 60–90 Hz.**
   - On Meta Quest 3 (which exposes 3 logical cores to WebXR and targets 72–90 Hz / 11.1–13.9 ms frames), per-message ECDSA P-256 at 10 players consumes **~27% of a 90 Hz frame**, and even `canonicalize()` alone on 1 KB state deltas costs **~0.48 ms/tick** across 10 peers.
4. **Unsigned channels drop overhead by ~300× (`~0.01 ms/frame` on Quest 3).**
   - `state.transient` updates and raw `room.mesh.send()` / `broadcast()` messages are **never** per-message signed (they rely on the handshake-authenticated DTLS WebRTC link).
   - For high-frequency `eventual` or `ordered` state, rooms can opt into `signingMode: 'ordered'` or `signingMode: 'none'` at room creation time (`client.createRoom({ signingMode })`).

---

## Choosing a `signingMode` for Your Game

Every WebRTC peer connection is **always** cryptographically authenticated once during the `PeerMesh` handshake (and protected in transit by DTLS) regardless of `signingMode`. The `signingMode` setting controls **per-message** application-level signatures on `SharedState` mutations (enforced consistently by all peers and the server):

| `signingMode` | Signed Channels | What It Protects Against | Recommended For |
| :--- | :--- | :--- | :--- |
| **`'all'`** *(default)* | `ordered` + `eventual` | Malicious broadcasters forging moves, multi-hop partial-mesh spoofing, and unverifiable server-persisted history | Turn-based games, board/card games, chat, async persisted rooms, competitive games where authenticity matters most |
| **`'ordered'`** | `ordered` only (`eventual` unsigned) | Keeps full broadcaster & server-persisted authenticity on `ordered` writes while dropping per-message crypto on high-rate `eventual` writes (direct peer `senderId` is still checked against the DTLS-authenticated peer) | Hybrid games with infrequent authoritative `ordered` events (rounds, scores, inventory) and high-rate `eventual` state updates |
| **`'none'`** | Handshake-only (zero per-message signing) | Protects peer identity on direct DTLS links; trusts the elected broadcaster for `ordered` relay and (if `persisted`) `events.commit` | 60–90 Hz action / rollback / VR games with 6–10+ peers where every millisecond of frame budget matters |

> **Note on `persisted` rooms:** All three signing modes are permitted in both `p2p_only` and `persisted` rooms. We recommend `'all'` or `'ordered'` for persisted rooms when you want the Lobby server to cryptographically verify every originator's signature before writing to PostgreSQL, but game authors are free to choose `'none'` if frame-time performance is the higher priority.

---

## Raw Device Reports

All runs used the `thorough` preset (`100` warmup iterations, `1500` measured ops per test, `150` batch-verify iterations) on two payloads:
- **Small (138 B):** 60 Hz rollback / action input packet.
- **Medium (1077 B):** 12-entity state patch delta.

### 1. Meta Quest 3 (WebXR / Standalone VR)
- **Browser / UA:** Chromium 158, Oculus Browser 158 (`Linux x86_64; Quest 3`)
- **Hardware:** 3 logical cores exposed to browser, 8 GB RAM
- **Recorded:** 2026-12-30

#### Small Payload (138 B)
| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 187 µs | 400 µs | 313 µs | 500 µs | 2.73 ms |
| ECDSA P-256 (raw Web Crypto) | 140 µs | 200 µs | 260 µs | 400 µs | 2.35 ms |
| Ed25519 (Web Crypto) | 86.7 µs | 200 µs | 127 µs | 200 µs | 1.04 ms |
| HMAC-SHA256 (Web Crypto) | 15.3 µs | 100 µs | 15.5 µs | 100 µs | 120 µs |
| `canonicalize()` + UTF-8 encode | 13.5 µs | 20.0 µs | 13.5 µs | 20.0 µs | 122 µs |
| Unsigned JSON (stringify / parse) | 0.8 µs | 4.0 µs | 1.0 µs | 4.0 µs | 8.9 µs |

#### Medium Payload (1077 B)
| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 223 µs | 400 µs | 351 µs | 500 µs | 3.19 ms |
| ECDSA P-256 (raw Web Crypto) | 138 µs | 200 µs | 263 µs | 400 µs | 2.32 ms |
| Ed25519 (Web Crypto) | 87.1 µs | 200 µs | 123 µs | 200 µs | 1.15 ms |
| HMAC-SHA256 (Web Crypto) | 16.5 µs | 100 µs | 13.7 µs | 100 µs | 137 µs |
| `canonicalize()` + UTF-8 encode | 53.7 µs | 76.0 µs | 53.7 µs | 76.0 µs | 483 µs |
| Unsigned JSON (stringify / parse) | 4.8 µs | 8.0 µs | 8.2 µs | 12.0 µs | 73.7 µs |

#### 60 Hz Frame Budget (16.67 ms/frame, Small Payload)
| Method | 2 peers | 4 peers | 8 peers | 10 peers (seq) | 10 peers (batched) |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 0.50 ms (3.0%) | 1.12 ms (6.7%) | 2.38 ms (14.3%) | 3.00 ms (18.0%) | 2.92 ms (17.5%) |
| ECDSA P-256 (raw Web Crypto) | 0.40 ms (2.4%) | 0.92 ms (5.5%) | 1.96 ms (11.7%) | 2.48 ms (14.9%) | 2.49 ms (15.0%) |
| Ed25519 (Web Crypto) | 0.21 ms (1.3%) | 0.47 ms (2.8%) | 0.98 ms (5.9%) | 1.23 ms (7.4%) | 1.13 ms (6.8%) |
| HMAC-SHA256 (Web Crypto) | 0.03 ms (0.2%) | 0.06 ms (0.4%) | 0.12 ms (0.7%) | 0.16 ms (0.9%) | 0.14 ms (0.8%) |
| Unsigned JSON (stringify / parse) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.01 ms (0.0%) | 0.01 ms (0.1%) | 0.01 ms (0.1%) |

---

### 2. Google Pixel 9 (Mobile Android)
- **Browser / UA:** Google Chrome 160 (`Android; Mobile`)
- **Hardware:** 8 logical cores, 8 GB RAM
- **Recorded:** 2026-12-29

#### Small Payload (138 B)
| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 72.8 µs | 200 µs | 119 µs | 200 µs | 1.07 ms |
| ECDSA P-256 (raw Web Crypto) | 59.6 µs | 100 µs | 118 µs | 200 µs | 1.02 ms |
| Ed25519 (Web Crypto) | 36.5 µs | 100 µs | 52.5 µs | 100 µs | 479 µs |
| HMAC-SHA256 (Web Crypto) | 5.1 µs | 0.0 µs | 2.2 µs | 0.0 µs | 18.7 µs |
| `canonicalize()` + UTF-8 encode | 2.8 µs | 8.0 µs | 2.8 µs | 8.0 µs | 25.5 µs |
| Unsigned JSON (stringify / parse) | 0.4 µs | 4.0 µs | 0.5 µs | 4.0 µs | 4.1 µs |

#### Medium Payload (1077 B)
| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 85.3 µs | 200 µs | 143 µs | 200 µs | 1.21 ms |
| ECDSA P-256 (raw Web Crypto) | 93.1 µs | 200 µs | 170 µs | 300 µs | 1.53 ms |
| Ed25519 (Web Crypto) | 56.0 µs | 100 µs | 68.7 µs | 100 µs | 639 µs |
| HMAC-SHA256 (Web Crypto) | 11.7 µs | 100 µs | 6.4 µs | 100 µs | 46.0 µs |
| `canonicalize()` + UTF-8 encode | 23.0 µs | 32.0 µs | 23.0 µs | 32.0 µs | 207 µs |
| Unsigned JSON (stringify / parse) | 2.8 µs | 8.0 µs | 4.0 µs | 8.0 µs | 36.1 µs |

#### 60 Hz Frame Budget (16.67 ms/frame, Small Payload)
| Method | 2 peers | 4 peers | 8 peers | 10 peers (seq) | 10 peers (batched) |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 0.19 ms (1.2%) | 0.43 ms (2.6%) | 0.91 ms (5.4%) | 1.15 ms (6.9%) | 1.14 ms (6.8%) |
| ECDSA P-256 (raw Web Crypto) | 0.18 ms (1.1%) | 0.41 ms (2.5%) | 0.89 ms (5.3%) | 1.12 ms (6.7%) | 1.08 ms (6.5%) |
| Ed25519 (Web Crypto) | 0.09 ms (0.5%) | 0.19 ms (1.2%) | 0.40 ms (2.4%) | 0.51 ms (3.1%) | 0.52 ms (3.1%) |
| HMAC-SHA256 (Web Crypto) | 0.01 ms (0.0%) | 0.01 ms (0.1%) | 0.02 ms (0.1%) | 0.02 ms (0.1%) | 0.02 ms (0.1%) |
| Unsigned JSON (stringify / parse) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.00 ms (0.0%) |

---

### 3. High-End Laptop (AMD Ryzen AI 9 HX 370 w/ Radeon 890M)
- **Browser / UA:** Google Chrome 159 (`Linux x86_64`)
- **Hardware:** AMD Ryzen AI 9 HX 370 (24 logical cores), 32 GB RAM
- **Recorded:** 2026-12-30

#### Small Payload (138 B)
| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 45.2 µs | 100 µs | 71.3 µs | 200 µs | 554 µs |
| ECDSA P-256 (raw Web Crypto) | 27.3 µs | 100 µs | 47.3 µs | 100 µs | 425 µs |
| Ed25519 (Web Crypto) | 17.1 µs | 100 µs | 35.7 µs | 100 µs | 324 µs |
| HMAC-SHA256 (Web Crypto) | 1.9 µs | 0.0 µs | 1.7 µs | 0.0 µs | 12.0 µs |
| `canonicalize()` + UTF-8 encode | 2.2 µs | 4.0 µs | 2.2 µs | 4.0 µs | 20.0 µs |
| Unsigned JSON (stringify / parse) | 0.2 µs | 0.0 µs | 0.2 µs | 4.0 µs | 2.0 µs |

#### Medium Payload (1077 B)
| Method | Sign avg | Sign p95 | Verify avg | Verify p95 | Batch Verify ×9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 41.5 µs | 100 µs | 60.7 µs | 100 µs | 546 µs |
| ECDSA P-256 (raw Web Crypto) | 28.3 µs | 100 µs | 47.8 µs | 100 µs | 429 µs |
| Ed25519 (Web Crypto) | 19.2 µs | 100 µs | 36.3 µs | 100 µs | 327 µs |
| HMAC-SHA256 (Web Crypto) | 2.0 µs | 0.0 µs | 1.8 µs | 0.0 µs | 15.3 µs |
| `canonicalize()` + UTF-8 encode | 11.2 µs | 16.0 µs | 11.2 µs | 16.0 µs | 100 µs |
| Unsigned JSON (stringify / parse) | 1.4 µs | 4.0 µs | 1.7 µs | 4.0 µs | 15.2 µs |

#### 60 Hz Frame Budget (16.67 ms/frame, Small Payload)
| Method | 2 peers | 4 peers | 8 peers | 10 peers (seq) | 10 peers (batched) |
| --- | ---: | ---: | ---: | ---: | ---: |
| ECDSA P-256 (Lobby envelope) | 0.12 ms (0.7%) | 0.26 ms (1.6%) | 0.54 ms (3.3%) | 0.69 ms (4.1%) | 0.60 ms (3.6%) |
| ECDSA P-256 (raw Web Crypto) | 0.07 ms (0.4%) | 0.17 ms (1.0%) | 0.36 ms (2.1%) | 0.45 ms (2.7%) | 0.45 ms (2.7%) |
| Ed25519 (Web Crypto) | 0.05 ms (0.3%) | 0.12 ms (0.7%) | 0.27 ms (1.6%) | 0.34 ms (2.0%) | 0.34 ms (2.0%) |
| HMAC-SHA256 (Web Crypto) | 0.00 ms (0.0%) | 0.01 ms (0.0%) | 0.01 ms (0.1%) | 0.02 ms (0.1%) | 0.01 ms (0.1%) |
| Unsigned JSON (stringify / parse) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.00 ms (0.0%) | 0.00 ms (0.0%) |

---

## Reproducing on Your Hardware

Run the interactive benchmark directly in any browser on GitHub Pages at `/examples/benchmark/` (or locally via [`examples/benchmark/index.html`](../examples/benchmark/index.html)) and click **Copy Markdown Report** to export comparable tables for additional devices.
