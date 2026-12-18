import { spawn, type ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import type { GateRecord } from '../../shared/types.ts';
import { logger } from '../lib/logger.ts';
import { metricsRegistry } from '../lib/metrics.ts';
import { imageProcessor } from '../lib/imageProcessor.ts';

const MAX_MJPEG_BUFFER_BYTES = 5 * 1024 * 1024; // 5MB safety cap against corrupt streams
const STALE_STREAM_TIMEOUT_MS = 12_000;

export interface FrameSample {
  gateId: number;
  capturedAt: string;
  jpegBuffer: Buffer;
  sourceUrl: string;
  frameSeq: number;
}

class RingBuffer<T> {
  private buffer: (T | undefined)[];
  private head = 0;
  private size = 0;

  constructor(private readonly capacity: number) {
    this.buffer = new Array<T | undefined>(capacity);
  }

  public push(item: T): void {
    const tail = (this.head + this.size) % this.capacity;
    this.buffer[tail] = item;
    if (this.size === this.capacity) {
      this.head = (this.head + 1) % this.capacity;
    } else {
      this.size++;
    }
  }

  public latest(): T | undefined {
    if (this.size === 0) return undefined;
    const idx = (this.head + this.size - 1) % this.capacity;
    return this.buffer[idx];
  }

  public length(): number {
    return this.size;
  }
}

class MjpegParser {
  private chunks: Buffer[] = [];
  private totalLen = 0;

  public push(
    chunk: Buffer,
    onFrame: (jpeg: Buffer) => void,
    onOverflow?: (droppedBytes: number) => void
  ): void {
    if (this.totalLen + chunk.length > MAX_MJPEG_BUFFER_BYTES) {
      const dropped = this.totalLen + chunk.length;
      this.chunks = [];
      this.totalLen = 0;
      onOverflow?.(dropped);
      return;
    }

    this.chunks.push(chunk);
    this.totalLen += chunk.length;
    let combined = Buffer.concat(this.chunks, this.totalLen);

    while (true) {
      const start = combined.indexOf(Buffer.from([0xff, 0xd8]));
      if (start === -1) {
        combined = Buffer.alloc(0);
        break;
      }
      const end = combined.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
      if (end === -1) {
        if (start > 0) {
          combined = combined.subarray(start);
        }
        break;
      }
      const frame = Buffer.from(combined.subarray(start, end + 2));
      onFrame(frame);
      combined = combined.subarray(end + 2);
    }

    this.chunks = combined.length > 0 ? [combined] : [];
    this.totalLen = combined.length;
  }
}

interface GateWorkerState {
  gate: GateRecord;
  proc: ChildProcess | null;
  stopped: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  backoffMs: number;
  connected: boolean;
  lastError: string | null;
  lastSampleAt: string | null;
  lastLiveFrameMs: number;
  frameSeq: number;
  fpsCounter: number;
  measuredFps: number;
  fpsWindowStart: number;
  latestLiveFrame: Buffer | null;
  motionSkipped: number;
  reconnectCount: number;
  restartingFromWatchdog: boolean;
}

export class RtspIngestionPipeline extends EventEmitter {
  private workers = new Map<number, GateWorkerState>();
  private buffers = new Map<number, RingBuffer<FrameSample>>();
  private liveListeners = new Map<number, Set<(jpeg: Buffer) => void>>();
  private watchdogTimer: NodeJS.Timeout | null = null;

  constructor() {
    super();
    this.watchdogTimer = setInterval(() => this.checkStaleStreams(), 5000);
    this.watchdogTimer.unref();
  }

  private checkStaleStreams(): void {
    const now = Date.now();
    for (const state of this.workers.values()) {
      if (
        !state.stopped &&
        state.proc &&
        state.connected &&
        state.lastLiveFrameMs > 0 &&
        now - state.lastLiveFrameMs > STALE_STREAM_TIMEOUT_MS
      ) {
        state.lastError = `Stream stalled (${Math.round((now - state.lastLiveFrameMs) / 1000)}s without frame); restarting reader`;
        state.connected = false;
        state.measuredFps = 0;
        state.restartingFromWatchdog = true;
        logger.warn('rtsp', state.lastError, {
          gateId: state.gate.id,
          gateCode: state.gate.code,
        });
        try {
          state.proc.kill('SIGKILL');
        } catch {
          // Ignore kill failure
        }
      }
    }
    this.syncMetricsCount();
  }

  private syncMetricsCount(): void {
    let active = 0;
    for (const state of this.workers.values()) {
      if (state.connected) active++;
    }
    metricsRegistry.activeStreams = active;
  }

  public ensureGateBuffer(gateId: number): RingBuffer<FrameSample> {
    let rb = this.buffers.get(gateId);
    if (!rb) {
      rb = new RingBuffer<FrameSample>(8);
      this.buffers.set(gateId, rb);
    }
    return rb;
  }

  public recordMotionSkip(gateId: number): void {
    const w = this.workers.get(gateId);
    if (w) w.motionSkipped++;
  }

  public startOrUpdateGate(gate: GateRecord): void {
    if (gate.status !== 'ONLINE') {
      this.stopGate(gate.id);
      return;
    }

    const existing = this.workers.get(gate.id);
    if (existing && existing.gate.rtspUrl === gate.rtspUrl && !existing.stopped) {
      existing.gate = gate;
      return;
    }

    this.stopGate(gate.id);
    const state: GateWorkerState = {
      gate,
      proc: null,
      stopped: false,
      reconnectTimer: null,
      backoffMs: 2500,
      connected: false,
      lastError: null,
      lastSampleAt: null,
      lastLiveFrameMs: 0,
      frameSeq: 0,
      fpsCounter: 0,
      measuredFps: 0,
      fpsWindowStart: Date.now(),
      latestLiveFrame: null,
      motionSkipped: 0,
      reconnectCount: 0,
      restartingFromWatchdog: false,
    };
    this.workers.set(gate.id, state);
    this.spawnFfmpegReader(state);
  }

  public stopGate(gateId: number): void {
    const existing = this.workers.get(gateId);
    if (!existing) return;
    existing.stopped = true;
    if (existing.reconnectTimer) {
      clearTimeout(existing.reconnectTimer);
      existing.reconnectTimer = null;
    }
    if (existing.proc) {
      const proc = existing.proc;
      try {
        proc.kill('SIGTERM');
        const killTimer = setTimeout(() => {
          try {
            if (!proc.killed) proc.kill('SIGKILL');
          } catch {
            // Ignore
          }
        }, 1500);
        killTimer.unref();
      } catch {
        // Ignore
      }
      existing.proc = null;
    }
    existing.connected = false;
    existing.measuredFps = 0;
    this.workers.delete(gateId);
    imageProcessor.resetGateMotion(gateId);
    this.syncMetricsCount();
  }

  public shutdownAll(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    for (const gateId of Array.from(this.workers.keys())) {
      this.stopGate(gateId);
    }
  }

  private isAllowedStreamUrl(urlStr: string): boolean {
    try {
      const u = new URL(urlStr);
      return ['rtsp:', 'rtsps:', 'http:', 'https:'].includes(u.protocol);
    } catch {
      return false;
    }
  }

  private spawnFfmpegReader(state: GateWorkerState): void {
    if (state.stopped) return;
    const { gate } = state;

    if (!this.isAllowedStreamUrl(gate.rtspUrl)) {
      state.connected = false;
      state.lastError = `Invalid stream URL protocol: ${gate.rtspUrl}`;
      return;
    }

    const isRtsp = gate.rtspUrl.startsWith('rtsp');
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-fflags',
      'nobuffer',
      '-flags',
      'low_delay',
      '-analyzeduration',
      '1000000',
      '-probesize',
      '1000000',
      ...(isRtsp
        ? ['-rtsp_transport', 'tcp', '-stimeout', '4000000']
        : ['-use_wallclock_as_timestamps', '1', '-rw_timeout', '4000000']),
      '-i',
      gate.rtspUrl,
      // Branch A (stdout / fd 1): Real-time live MJPEG stream for browser fallback relay
      '-map',
      '0:v:0',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '6',
      '-r',
      '12',
      'pipe:1',
      // Branch B (fd 3): Parallel throttled sampler (0.5 fps) -> Motion Gate -> RingBuffer -> ALPR
      '-map',
      '0:v:0',
      '-vf',
      'fps=0.5',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '3',
      'pipe:3',
    ];

    state.restartingFromWatchdog = false;
    const proc = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      shell: false,
    });
    state.proc = proc;

    const liveParser = new MjpegParser();
    const detectParser = new MjpegParser();
    const stderrLines: string[] = [];

    // Branch A: Parallel live browser stream frames
    proc.stdout?.on('data', (chunk: Buffer) => {
      liveParser.push(
        chunk,
        (jpeg) => {
          const wasConnected = state.connected;
          state.connected = true;
          state.lastError = null;
          state.backoffMs = 2500;
          state.latestLiveFrame = jpeg;
          state.lastLiveFrameMs = Date.now();
          if (!wasConnected) {
            this.syncMetricsCount();
            logger.info('rtsp', `Stream connected`, {
              gateId: gate.id,
              gateCode: gate.code,
              context: { url: gate.rtspUrl },
              persist: true,
            });
          }

          const now = Date.now();
          state.fpsCounter++;
          if (now - state.fpsWindowStart >= 1000) {
            state.measuredFps = state.fpsCounter;
            state.fpsCounter = 0;
            state.fpsWindowStart = now;
          }

          const listeners = this.liveListeners.get(gate.id);
          if (listeners) {
            for (const cb of listeners) {
              cb(jpeg);
            }
          }
        },
        (droppedBytes) => {
          logger.warn('rtsp', `Live MJPEG parser buffer overflow (${droppedBytes} bytes dropped)`, {
            gateId: gate.id,
            gateCode: gate.code,
          });
        }
      );
    });

    // Branch B: Parallel detection ring-buffer frames
    const detectPipe = proc.stdio[3] as NodeJS.ReadableStream | null;
    detectPipe?.on('data', (chunk: Buffer) => {
      detectParser.push(
        chunk,
        (jpeg) => {
          metricsRegistry.counters.framesSampled++;
          const sample = this.pushSample(gate.id, gate.rtspUrl, jpeg);
          this.emit('sample', { gate: state.gate, sample });
        },
        (droppedBytes) => {
          logger.warn('rtsp', `Sampler MJPEG parser overflow (${droppedBytes} bytes dropped)`, {
            gateId: gate.id,
            gateCode: gate.code,
          });
        }
      );
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      if (msg) {
        stderrLines.push(msg);
        if (stderrLines.length > 5) stderrLines.shift();
        state.lastError = stderrLines[stderrLines.length - 1];
      }
    });

    proc.on('error', (err) => {
      state.connected = false;
      state.measuredFps = 0;
      state.lastError = err.message;
      this.syncMetricsCount();
      logger.error('rtsp', `FFmpeg spawn error: ${err.message}`, {
        gateId: gate.id,
        gateCode: gate.code,
      });
    });

    proc.on('close', (code) => {
      state.proc = null;
      state.connected = false;
      state.measuredFps = 0;
      this.syncMetricsCount();
      if (!state.lastError && code !== 0) {
        state.lastError = `FFmpeg RTSP reader exited (code ${code ?? 'unknown'})`;
      }
      if (!state.stopped) {
        state.reconnectCount++;
        const delay = state.restartingFromWatchdog ? 500 : state.backoffMs;
        if (!state.restartingFromWatchdog && (state.reconnectCount === 1 || state.reconnectCount % 5 === 0)) {
          logger.warn('rtsp', `Stream disconnected; scheduling reconnect #${state.reconnectCount}`, {
            gateId: gate.id,
            gateCode: gate.code,
            context: { lastError: state.lastError, backoffMs: delay },
          });
        }
        state.restartingFromWatchdog = false;
        state.backoffMs = Math.min(30_000, Math.round(state.backoffMs * 1.5));
        state.reconnectTimer = setTimeout(() => this.spawnFfmpegReader(state), delay);
      }
    });
  }

  public pushSample(gateId: number, sourceUrl: string, jpegBuffer: Buffer): FrameSample {
    const rb = this.ensureGateBuffer(gateId);
    const worker = this.workers.get(gateId);
    const seq = (worker?.frameSeq ?? 0) + 1;
    if (worker) {
      worker.frameSeq = seq;
      worker.lastSampleAt = new Date().toISOString();
      worker.latestLiveFrame = jpegBuffer;
    }

    const sample: FrameSample = {
      gateId,
      capturedAt: new Date().toISOString(),
      jpegBuffer,
      sourceUrl,
      frameSeq: seq,
    };
    rb.push(sample);
    return sample;
  }

  public getLatestSample(gateId: number): FrameSample | undefined {
    return this.ensureGateBuffer(gateId).latest();
  }

  public getLatestLiveFrame(gateId: number): Buffer | null {
    return this.workers.get(gateId)?.latestLiveFrame ?? this.getLatestSample(gateId)?.jpegBuffer ?? null;
  }

  public subscribeLiveFrames(gateId: number, listener: (jpeg: Buffer) => void): () => void {
    let set = this.liveListeners.get(gateId);
    if (!set) {
      set = new Set();
      this.liveListeners.set(gateId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.liveListeners.delete(gateId);
      }
    };
  }

  public getStreamTelemetry(gate: GateRecord) {
    const rb = this.ensureGateBuffer(gate.id);
    const worker = this.workers.get(gate.id);
    return {
      gateId: gate.id,
      fps: worker?.measuredFps ?? 0,
      queueDepth: rb.length(),
      rtspConnected: Boolean(worker?.connected),
      motionSkipped: worker?.motionSkipped ?? 0,
      lastError: worker?.lastError ?? (gate.status !== 'ONLINE' ? `Gate status: ${gate.status}` : null),
      lastSampleAt: worker?.lastSampleAt ?? null,
      webrtcSignalingUrl: process.env.WEBRTC_SIGNALING_URL || '',
    };
  }
}

export const rtspPipeline = new RtspIngestionPipeline();
