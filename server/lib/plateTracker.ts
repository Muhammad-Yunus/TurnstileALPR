import type { BBox } from '../../shared/types.ts';

interface TrackedPlateObservation {
  plateNumber: string;
  ocrConfidence: number;
  vehicleBbox: BBox;
  observedAtMs: number;
}

class MultiFramePlateTracker {
  private historyByGate = new Map<number, TrackedPlateObservation[]>();
  private lastDecisionCooldown = new Map<string, number>();

  private computeIoU(a: BBox, b: BBox): number {
    const ax2 = a.x + a.w;
    const ay2 = a.y + a.h;
    const bx2 = b.x + b.w;
    const by2 = b.y + b.h;
    const ix1 = Math.max(a.x, b.x);
    const iy1 = Math.max(a.y, b.y);
    const ix2 = Math.min(ax2, bx2);
    const iy2 = Math.min(ay2, by2);
    const iw = Math.max(0, ix2 - ix1);
    const ih = Math.max(0, iy2 - iy1);
    const inter = iw * ih;
    if (inter <= 0) return 0;
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
  }

  public recordAndEstimate(params: {
    gateId: number;
    plateNumber: string;
    ocrConfidence: number;
    vehicleBbox: BBox;
    timestampMs?: number;
  }): { consensusPlate: string; consensusConfidence: number; speedKmh: number } {
    const now = params.timestampMs ?? Date.now();
    const list = (this.historyByGate.get(params.gateId) ?? []).filter(
      (o) => now - o.observedAtMs <= 4500
    );

    // Find most recent overlapping vehicle track to estimate displacement speed & vote OCR
    const matching = list.filter((o) => this.computeIoU(o.vehicleBbox, params.vehicleBbox) >= 0.25);

    let speedKmh = 0;
    if (matching.length > 0) {
      const prev = matching[matching.length - 1];
      const dtSec = (now - prev.observedAtMs) / 1000;
      if (dtSec >= 0.3 && dtSec <= 4.0) {
        const prevCx = prev.vehicleBbox.x + prev.vehicleBbox.w / 2;
        const prevCy = prev.vehicleBbox.y + prev.vehicleBbox.h / 2;
        const currCx = params.vehicleBbox.x + params.vehicleBbox.w / 2;
        const currCy = params.vehicleBbox.y + params.vehicleBbox.h / 2;
        const normDist = Math.hypot(currCx - prevCx, currCy - prevCy) / 1000;
        // Approximate 7.5m visible gate lane depth mapped across normalized frame
        const estMeters = normDist * 7.5;
        const rawKmh = (estMeters / dtSec) * 3.6;
        // Filter stationary jitter (<1.2 km/h) and outlier spikes (>65 km/h at barrier)
        speedKmh = rawKmh >= 1.2 && rawKmh <= 65 ? Math.round(rawKmh) : 0;
      }
    }

    const currentObs: TrackedPlateObservation = {
      plateNumber: params.plateNumber,
      ocrConfidence: params.ocrConfidence,
      vehicleBbox: params.vehicleBbox,
      observedAtMs: now,
    };
    list.push(currentObs);
    if (list.length > 20) list.shift();
    this.historyByGate.set(params.gateId, list);

    // Weighted consensus voting over recent observations in same vehicle track
    const votes = new Map<string, { score: number; maxConf: number }>();
    for (const obs of [...matching, currentObs]) {
      const prev = votes.get(obs.plateNumber) ?? { score: 0, maxConf: 0 };
      prev.score += obs.ocrConfidence;
      prev.maxConf = Math.max(prev.maxConf, obs.ocrConfidence);
      votes.set(obs.plateNumber, prev);
    }

    let bestPlate = params.plateNumber;
    let bestScore = -1;
    let bestConf = params.ocrConfidence;
    for (const [plate, stat] of votes.entries()) {
      if (stat.score > bestScore) {
        bestScore = stat.score;
        bestPlate = plate;
        bestConf = stat.maxConf;
      }
    }

    return {
      consensusPlate: bestPlate,
      consensusConfidence: Number(bestConf.toFixed(3)),
      speedKmh,
    };
  }

  public isInCooldown(gateId: number, plateNumber: string): boolean {
    const cooldownMs = Math.max(0, Number(process.env.PLATE_COOLDOWN_SEC ?? 15)) * 1000;
    if (cooldownMs === 0) return false;
    const key = `${gateId}:${plateNumber.trim().toUpperCase()}`;
    const lastSeen = this.lastDecisionCooldown.get(key);
    if (!lastSeen) return false;
    return Date.now() - lastSeen < cooldownMs;
  }

  public markCooldown(gateId: number, plateNumber: string): void {
    const key = `${gateId}:${plateNumber.trim().toUpperCase()}`;
    this.lastDecisionCooldown.set(key, Date.now());
    // Prevent unbounded map growth
    if (this.lastDecisionCooldown.size > 2000) {
      const cutoff = Date.now() - 120_000;
      for (const [k, ts] of this.lastDecisionCooldown.entries()) {
        if (ts < cutoff) this.lastDecisionCooldown.delete(k);
      }
    }
  }
}

export const plateTracker = new MultiFramePlateTracker();
