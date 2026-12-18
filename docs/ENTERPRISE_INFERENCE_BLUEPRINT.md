# Turnstile ALPR — Enterprise High-Performance & Multi-Stream Architecture Blueprint

## 1. Architectural Objectives
This blueprint upgrades **Turnstile ALPR** from a single-process sequential ALPR pipeline into a **scalable, non-blocking, hardware-safe, and fully observable enterprise platform** designed for concurrent multi-stream RTSP barrier gates:

- **Zero Main-Thread Blocking:** Offload JPEG decoding, ROI cropping, and frame-delta motion scoring to a dedicated `worker_threads` pool (`imageWorker.mjs`).
- **3-Layer Pre-Filtering:** Eliminate wasted Vision AI calls on empty lanes using:
  1. Configurable **ROI Motion Pre-Filter** (luminance delta inside lane zone).
  2. **Per-Gate Latest-Frame Backpressure** (drop-oldest in-flight protection).
  3. **Plate Cooldown & Temporal Consensus Tracker** (multi-frame speed estimation + deduplication).
- **Hybrid Inference Engine (Single-Pass + Targeted Refinement + Circuit Breaker):**
  - **External CV Mode (`ALPR_ENGINE_URL`):** Batched Worker A (Vehicle) + Worker B (Plate OCR).
  - **Gemini Vision Mode (`gemini-4-hydrogen`):** Fast **1-Pass Combined Detection + OCR** (cutting network round-trips & latency by 50%), with automatic **Stage-2 ROI Crop Refinement** only when plate confidence is below threshold, protected by a **Global Concurrency Semaphore**, **Exponential Backoff Retry**, and **Circuit Breaker**.
- **Non-Blocking Critical Path:** Gate access decision and Modbus `OPEN_BARRIER` actuation execute immediately without awaiting RustFS S3 upload.
- **Physical Hardware Safety:** PLC inductive-loop / safety-photocell register polling (`sensorRegister`) before auto-close, strict `MANUAL_HOLD` operator lockout, and retry logic.
- **End-to-End Observability:** `traceId` correlation across every stage, structured JSON logging with automatic RTSP/API secret redaction, persistent `system_logs` audit storage, live `/api/metrics` (p50/p95 latencies, skip ratios, queue depths), and an in-app Diagnostics & Trace Drawer.

---

## 2. Multi-Stream Pipeline Topology

```text
RTSP Cameras (Multiple Gates)
  ├─► FFmpeg Reader (Per Gate, Bounded MjpegParser <=5MB, 12s Stale Watchdog)
  │     ├─ Branch A (pipe:1): Live MJPEG Relay (HTTP backpressure-guarded) / WebRTC WHEP
  │     └─ Branch B (pipe:3): Throttled Sample RingBuffer
  │
  ├─► Worker Thread Pool (imageWorker.mjs)
  │     ├─ Single JPEG Decode + ROI Motion Delta Check (skips static empty lanes)
  │     └─ Non-blocking Vehicle/Plate Crop Generation
  │
  ├─► Inference Engine (Semaphore + Retry + Circuit Breaker)
  │     ├─ Fast 1-Pass Detection + OCR (or External CV Engine)
  │     ├─ Optional Stage-2 ROI Crop OCR (when plate ambiguous)
  │     └─ Multi-Frame Plate Tracker (Speed km/h estimation + IoU consensus)
  │
  ├─► Critical Path (Sub-100ms post-inference)
  │     ├─ Plate Cooldown Guard (prevents duplicate logs/pulses for stationary cars)
  │     ├─ Transactional DB Gate Decision (IN/OUT/BI-DIR + atomic IN_PARK index)
  │     └─ Modbus Safety Queue (respects MANUAL_HOLD + polls loop sensor before CLOSE)
  │
  └─► Async Background Path
        ├─ RustFS S3 Upload + Auto-Reprobe + Local Mirror Retention TTL
        ├─ Persistent Detection Logs + System Trace Logs
        └─ WebSocket Broadcaster (30s ping/pong heartbeat + slow-client guard)
```

---

## 3. Key Configuration Variables (`.env`)
| Variable | Default | Purpose |
|---|---|---|
| `MAX_CONCURRENT_INFERENCE` | `4` | Global semaphore limit across all RTSP gates |
| `MOTION_THRESHOLD_PCT` | `2.2` | Minimum ROI pixel change (%) required to trigger background ALPR |
| `PLATE_COOLDOWN_SEC` | `15` | Deduplication window (seconds) per `(gateId, plateNumber)` |
| `INFERENCE_MODE` | `hybrid` | `hybrid` (1-pass + targeted ROI refinement) or `two_stage` |
| `DB_ALLOW_SQLITE_FALLBACK` | `true` | Set `false` in production for fail-fast PostgreSQL enforcement |
| `SNAPSHOT_RETENTION_DAYS` | `30` | Automatic cleanup age for local snapshot mirror files |
| `LOG_RETENTION_DAYS` | `14` | Retention window for persisted `system_logs` |
