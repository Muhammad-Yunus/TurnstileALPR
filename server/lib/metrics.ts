import type { PipelineMetricsSnapshot } from '../../shared/types.ts';

class PipelineMetricsRegistry {
  private latencyRing: number[] = [];
  private readonly maxLatencySamples = 250;

  public activeStreams = 0;
  public inFlightInference = 0;
  public maxConcurrentInference = Math.max(
    1,
    Number(process.env.MAX_CONCURRENT_INFERENCE || 4)
  );
  public circuitBreakerState: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';

  public counters = {
    framesSampled: 0,
    framesMotionSkipped: 0,
    framesMotionPassed: 0,
    inferenceTotal: 0,
    inferenceDetected: 0,
    inferenceErrors: 0,
    inferenceRetries: 0,
    cooldownSkipped: 0,
    modbusCommandsTotal: 0,
    modbusFailures: 0,
    modbusSafetyBlocks: 0,
    rustfsUploadsTotal: 0,
    rustfsFailures: 0,
  };

  public recordInferenceLatency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.latencyRing.push(Math.round(ms));
    if (this.latencyRing.length > this.maxLatencySamples) {
      this.latencyRing.shift();
    }
  }

  public snapshot(): PipelineMetricsSnapshot {
    const mem = process.memoryUsage();
    const sorted = [...this.latencyRing].sort((a, b) => a - b);
    const len = sorted.length;
    const p50 = len > 0 ? sorted[Math.floor(len * 0.5)] : 0;
    const p95 = len > 0 ? sorted[Math.min(len - 1, Math.floor(len * 0.95))] : 0;
    const avg =
      len > 0 ? Math.round(sorted.reduce((acc, v) => acc + v, 0) / len) : 0;

    return {
      uptimeSec: Math.round(process.uptime()),
      memoryRssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      activeStreams: this.activeStreams,
      inFlightInference: this.inFlightInference,
      maxConcurrentInference: this.maxConcurrentInference,
      circuitBreakerState: this.circuitBreakerState,
      counters: { ...this.counters },
      latencyMs: {
        p50,
        p95,
        avg,
        samples: len,
      },
    };
  }
}

export const metricsRegistry = new PipelineMetricsRegistry();
