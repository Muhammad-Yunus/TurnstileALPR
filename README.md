<div align="center">

# Turnstile ALPR

**Enterprise Real-Time Automatic License Plate Recognition & Smart Barrier Gate Control Platform**

Non-blocking multi-stream RTSP/WebRTC video ingestion, worker-thread motion pre-filtering, two-stage vehicle & plate OCR inference, S3/RustFS snapshot archival, atomic parking session enforcement, and Modbus TCP barrier actuation wrapped in a frosted-glass Fluent UI control plane.

<p>
  <img src="https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5%2F7-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Fluent_UI-v9-0078D4?style=for-the-badge&logo=microsoft&logoColor=white" alt="Fluent UI v9" />
  <img src="https://img.shields.io/badge/Node.js-Express_4-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js Express" />
  <img src="https://img.shields.io/badge/Drizzle_ORM-PostgreSQL_%7C_SQLite-C5F74F?style=for-the-badge&logo=drizzle&logoColor=black" alt="Drizzle ORM" />
  <img src="https://img.shields.io/badge/Storage-RustFS_S3-EA580C?style=for-the-badge&logo=amazons3&logoColor=white" alt="RustFS S3" />
  <img src="https://img.shields.io/badge/Stream-RTSP_%2B_WebRTC_WHEP-0F172A?style=for-the-badge&logo=webrtc&logoColor=white" alt="RTSP and WebRTC" />
  <img src="https://img.shields.io/badge/PLC-Modbus_TCP-DC2626?style=for-the-badge" alt="Modbus TCP" />
</p>

</div>

---

## Application Screenshots

> Captured directly from the live running application at `1440x900` across every operational surface.

### 1. Gate Directory (`/`)
Frosted-glass (`backdrop-filter: blur`) fleet overview featuring real-time gate health filtering (`ONLINE`, `MAINTENANCE`, `OFFLINE`), lane throughput analytics, live snapshot previews, and a floating bottom navigation dock.

![Gate Directory Overview](./docs/gate-directory.png)

### 2. Live Gate Control & OSD Dashboard (`/gates/:id`)
Full-bleed live WebRTC WHEP / FFmpeg RTSP video canvas with an overhead `ALPR LIVE` telemetry strip layered beneath frosted translucent HUD panels: real-time SVG vehicle & cyan plate bounding boxes, bracketed `[ALPR: PLATE | CONF]` tag, smoked frosted-glass `Detected Vehicle` callout, 4-tile live RTSP & RustFS plate ROI preview grid, detection event feed, frosted bar calibration sliders (`Barrier Hold Delay`, `OCR Confidence Min`, `Auto-Open Threshold`), and manual Modbus barrier dock.

![Live Gate Control & OSD Dashboard](./docs/gate-dashboard.png)

### 3. Vehicle Registry & Parking Sessions Console
Manage whitelist/guest/denylist plates (`GRANTED`, `REGISTERED`, `VISITOR`, `DENIED`), expiration windows, and active `IN_PARK` parking sessions with anti-double-entry & exit-validation enforcement.

![Vehicle Registry & Parking Sessions](./docs/registry-sessions.png)

### 4. Pipeline Telemetry & Trace Diagnostics
Live observability drawer displaying inference semaphore concurrency, `p50`/`p95` latency, motion pre-filter drop rates, cooldown deduplication counts, circuit breaker state, and filterable structured trace logs (`traceId`).

![Pipeline Telemetry & Trace Diagnostics](./docs/pipeline-diagnostics.png)

### 5. Add / Edit Gate & Modbus Controller Configuration
Provision new gate nodes with RTSP credentials (masked at rest in API responses), optional MediaMTX/go2rtc WebRTC WHEP endpoints, and live Modbus TCP coil/register connectivity testing.

![Add Barrier Gate Node Modal](./docs/add-gate-modal.png)

---

## System Architecture

Turnstile ALPR isolates video ingestion, CPU pixel analysis, external inference, database transactions, S3 uploads, and hardware PLC I/O into **non-blocking asynchronous pipelines** so slow cameras or unreachable PLCs never stall live video or HTTP requests.

```
  +-------------------+        +-----------------------------------------------+
  | RTSP CCTV Camera  |------->| Dual-Pipe FFmpeg Ingest (server/pipelines/rtsp) |
  +-------------------+        +-----------------------+-----------------------+
                                                       |
             +-----------------------------------------+-----------------------------------------+
             | Branch A: Live Frame Ring Buffer                                                  | Branch B: Throttled Inference Sample
             v                                                                                   v
  +-----------------------------+                                              +----------------------------------+
  | /api/streams/:id/mjpeg      |                                              | Worker Thread Pool (imageWorker) |
  | /api/streams/:id/latest.jpg |                                              | Pixel Motion Gate & JPEG ROI Crop|
  | WebRTC WHEP Bridge (/webrtc)|                                              +-----------------+----------------+
  +--------------+--------------+                                                                | Changed >= threshold
                 |                                                                               v
                 v                                                             +----------------------------------+
  +-----------------------------+                                              | Two-Stage Inference Engine       |
  | Browser OSD & Video Player  |<---- WebSocket (/ws) ----+                   | Pass 1: Vehicle + Plate BBox     |
  +-----------------------------+                          |                   | Pass 2: High-Res ROI Plate OCR   |
                                                           |                   | (External YOLO/OCR or Gemini)    |
                                                           |                   | + Semaphore & Circuit Breaker    |
                                                           |                   +-----------------+----------------+
                                                           |                                     |
  +-----------------------------+                          |                                     v
  | RustFS / S3 Object Storage  |<-- Async Snapshot Pair --+-------------------+  +----------------------------------+
  | (_full.jpg & _plate.jpg)    |   (non-blocking)         |                   +--| Plate Cooldown & Decision Engine |
  +-----------------------------+                          |                      | Atomic IN_PARK / EXITED Sessions |
                                                           |                      | (PostgreSQL / SQLite via Drizzle)|
  +-----------------------------+                          |                      +-----------------+----------------+
  | Barrier PLC (Modbus TCP)    |<-- Per-Gate FIFO Queue --+----------------------------------------+
  | Open / Close Coils + Hold   |   (1.5s-2.5s hard timeout)
  +-----------------------------+
```

### Key Reliability & Performance Safeguards
- **Single-Connection Stream Budget:** Directory cards and sidebar tiles pull lightweight `/api/streams/:id/latest.jpg` snapshots triggered by WebSocket telemetry ticks while `WebRtcPlayer` maintains at most one live stream, preventing browser HTTP/1.1 6-socket exhaustion.
- **Worker-Thread Pixel Engine:** Motion pre-filtering (`jpeg-js` grid sampling) and ROI JPEG cropping run inside dedicated Node Worker Threads with crash-safe slot recovery and `EPIPE` stdin guards.
- **Bounded Inference Concurrency:** `InferenceSemaphore` caps concurrent AI calls, rejects overflow wait-queue slots, enforces 20s hard socket timeouts, and opens a circuit breaker on consecutive upstream failures.
- **Per-Gate Hardware Queue & Hard Timeouts:** Modbus TCP calls execute sequentially per gate with a `1.5s–2.5s` `Promise.race` abort guard so blackholed PLC hosts cannot block gate state transitions.
- **Atomic Session Integrity:** Partial unique index (`parking_sessions_active_plate_uidx`) and transactional entry/exit checks prevent duplicate `IN_PARK` records under concurrent plate reads.

---

## Project Structure

```
.
├── .env.example                     # Environment variable template (DB, RustFS, WebRTC, ALPR)
├── .gitignore                       # Git exclusions (ignores .env*, node_modules, dist, data, public/assets/aistudio)
├── drizzle.config.ts                # Drizzle Kit migration config (PostgreSQL / SQLite)
├── index.html                       # Vite HTML entry point & SEO metadata
├── metadata.json                    # Application manifest & capabilities
├── package.json                     # Runtime scripts & dependencies
├── server.ts                        # Express + HTTP + WebSocket server & graceful shutdown
├── shared/
│   └── types.ts                     # Shared TypeScript interfaces & WebSocket event contracts
├── server/
│   ├── db/
│   │   ├── index.ts                 # Dual-dialect Drizzle initialization (PostgreSQL default, SQLite fallback)
│   │   ├── repo.ts                  # Transactional repository queries, SQL stats, & log retention
│   │   ├── schema.ts                # PostgreSQL Drizzle schema
│   │   └── schema.sqlite.ts         # SQLite Drizzle schema
│   ├── lib/
│   │   ├── imageProcessor.ts        # Worker pool manager & FFmpeg PNG/WebP -> JPEG normalizer
│   │   ├── logger.ts                # Structured JSON logger with secret redaction & DB sink
│   │   ├── metrics.ts               # Rolling p50/p95 latency, throughput, & failure counters
│   │   └── plateTracker.ts          # Per-gate plate cooldown & frame deduplication
│   ├── pipelines/
│   │   ├── decision.ts              # Access control evaluator & atomic parking session state machine
│   │   ├── inference.ts             # Two-stage ALPR orchestrator, semaphore, & circuit breaker
│   │   ├── modbus.ts                # Per-gate Modbus TCP coil/register queue & hold timer
│   │   ├── orchestrator.ts          # Coordinates RTSP frames -> workers -> ALPR -> DB/RustFS/Modbus -> WS
│   │   ├── rtsp.ts                  # FFmpeg dual-pipe RTSP reader with backoff & SIGKILL cleanup
│   │   └── rustfs.ts                # S3-compatible RustFS client, hot LRU cache, & local mirror fallback
│   ├── routes/
│   │   └── api.ts                   # REST API routes, /latest.jpg & /mjpeg streams, /webrtc bridge, /storage/object
│   ├── workers/
│   │   └── imageWorker.mjs          # Worker thread pixel-delta motion detector & JPEG ROI cropper
│   └── ws/
│       └── broadcaster.ts           # WebSocket server (/ws) with gate channel filtering & heartbeat
├── src/
│   ├── App.tsx                      # FluentProvider light glass theme & React Router routes
│   ├── index.css                    # Tailwind CSS v4 & frosted-glass utility classes
│   ├── main.tsx                     # React 19 entry point
│   ├── assets/images/               # Gate preview photography assets copied into production dist
│   ├── components/
│   │   ├── AddGateModal.tsx         # Gate node & Modbus TCP configuration modal
│   │   ├── DiagnosticsDrawer.tsx    # Pipeline metrics & live trace log inspector
│   │   ├── GateCard.tsx             # Frosted-glass gate status card
│   │   ├── OsdOverlay.tsx           # Real-time SVG BBox & center ALPR recognition callout
│   │   ├── RegistrySessionsDrawer.tsx # Registered vehicles & parking session manager
│   │   ├── TopBar.tsx               # Floating header bar, gate switcher, zoom, & health popover
│   │   └── WebRtcPlayer.tsx         # WHEP WebRTC peer negotiator with MJPEG/snapshot fallback
│   ├── lib/
│   │   ├── api.ts                   # Typed REST client
│   │   └── useWebSocket.ts          # Auto-reconnecting WebSocket hook with gate subscription
│   └── pages/
│       ├── GateDirectory.tsx        # Fleet directory landing page (/)
│       └── GateDashboard.tsx        # Live OSD gate dashboard page (/gates/:id)
└── docs/
    ├── ENTERPRISE_INFERENCE_BLUEPRINT.md
    ├── gate-directory.png
    ├── gate-dashboard.png
    ├── registry-sessions.png
    ├── pipeline-diagnostics.png
    └── add-gate-modal.png
```

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend UI** | React 19, TypeScript, Vite 8, Tailwind CSS v4 | High-density frosted glassmorphic SPA (`rgba(255,255,255,0.72)`, `backdrop-filter: blur`) |
| **Design System** | `@fluentui/react-components` v9 & `@fluentui/react-icons` | Enterprise controls, drawers, sliders, selects, tooltips, and dialogs |
| **Backend Runtime** | Node.js 22+, Express 4, `tsx`, WebSocket (`ws`) | REST control API, `/ws` telemetry push, MJPEG / snapshot streaming |
| **Database & ORM** | Drizzle ORM (`pg` PostgreSQL default, `better-sqlite3` fallback) | Gates, registered vehicles, atomic parking sessions, detection logs, system logs |
| **Video & Image** | FFmpeg (RTSP dual-pipe + normalization), Node `worker_threads`, `jpeg-js` | Live RTSP ingest, pixel-delta motion gating, high-res license plate ROI cropping |
| **Live Video Transport** | WebRTC WHEP (MediaMTX / `go2rtc`) + MJPEG / `/latest.jpg` | Ultra-low-latency browser background feed with automatic RTSP fallback |
| **ALPR Inference** | `@google/genai` (Gemini Vision) or External HTTP Microservice (`ALPR_ENGINE_URL`) | Two-stage vehicle + license plate bounding box localization & OCR |
| **Object Storage** | RustFS via `@aws-sdk/client-s3` (with safe local S3 mirror fallback) | Stores `_full.jpg` and `_plate.jpg` evidence snapshots outside DB |
| **PLC Actuation** | `modbus-serial` (Modbus TCP) | Coil open/close commands, auto hold delay, and sensor register probing |

---

## How to Build

### Prerequisites
- **Node.js** `>= 20` (tested on Node `22.x`)
- **FFmpeg** installed and available in `PATH` (`ffmpeg -version`)
- **PostgreSQL 15+** *(optional in local dev when `DB_ALLOW_SQLITE_FALLBACK=true`)*
- **RustFS / MinIO** *(optional locally; falls back cleanly to local object mirror if unreachable)*
- **MediaMTX / go2rtc** *(optional; enables ultra-low-latency WebRTC WHEP streaming)*

### 1. Install Dependencies & Configure Environment
```bash
npm install
cp .env.example .env
```

Edit `.env` for your environment:
- Set `DB_DIALECT=postgres` alongside `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (or set `DB_DIALECT=sqlite` for single-node edge deployments).
- Set `GEMINI_API_KEY` (paid tier) or point `ALPR_ENGINE_URL` to your local YOLO/PaddleOCR HTTP microservice.
- Configure `RUSTFS_ENDPOINT`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`, and `RUSTFS_BUCKET`.

### 2. Type-Check & Build Production Bundle
```bash
# Run TypeScript static check
npm run lint

# Build optimized Vite client bundle into dist/
npm run build
```

### 3. Run Locally (Development)
```bash
npm run dev
```
The full-stack server (Express API + WebSocket + Vite SPA middleware + RTSP/ALPR pipelines) starts on **`http://localhost:3000`**.

---

## How to Deploy

### Single-Node / Edge Production Server (`systemd` or VM)
1. Provision PostgreSQL, RustFS, and optionally MediaMTX on the host/LAN.
2. Set production environment variables (`NODE_ENV=production`, `PORT=3000`, `DB_ALLOW_SQLITE_FALLBACK=false` when enforcing strict PostgreSQL).
3. Build client assets and launch the Node server:
```bash
npm ci
npm run build
NODE_ENV=production npm start
```
In production (`NODE_ENV=production`), `server.ts` serves the compiled `dist/` SPA directly on port `3000`, handles `/api/*` + `/ws`, and registers `SIGTERM`/`SIGINT` handlers for graceful FFmpeg, Worker Pool, WebSocket, and HTTP shutdown.

### Container Deployment (`Docker` Example)
```dockerfile
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "server.ts"]
```
*(Node 22 natively supports `--experimental-strip-types` or `tsx` via `npx tsx server.ts` depending on your Node minor release; using `CMD ["npx", "tsx", "server.ts"]` works identically across Node 20 and 22.)*

### Notes on Excluded AI Studio Local Assets
- `public/assets/aistudio/` is excluded from Git remote pushes via `.gitignore`.
- If `public/assets/aistudio/` was previously committed to an existing remote repository, untrack it with:
  ```bash
  git rm -r --cached public/assets/aistudio
  git commit -m "chore: untrack public/assets/aistudio and ignore via .gitignore"
  ```
