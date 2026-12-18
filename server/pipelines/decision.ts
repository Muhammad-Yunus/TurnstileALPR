import { dbRepo } from '../db/repo.ts';
import type {
  AccessStatus,
  GateRecord,
  ParkingSessionRecord,
} from '../../shared/types.ts';

export interface GateDecisionResult {
  decisionStatus: AccessStatus;
  shouldAutoOpen: boolean;
  modbusAction: 'OPEN_BARRIER' | 'HOLD_CLOSED' | 'NONE';
  session: ParkingSessionRecord | null;
  reason: string;
}

export class GateDecisionPipeline {
  public async evaluatePlate(params: {
    gate: GateRecord;
    plateNumber: string;
    ocrConfidence: number;
    fullFrameKey: string;
  }): Promise<GateDecisionResult> {
    const { gate, plateNumber, ocrConfidence, fullFrameKey } = params;
    const normalizedPlate = plateNumber.trim().toUpperCase();

    if (ocrConfidence < gate.ocrConfidenceMin) {
      return {
        decisionStatus: 'DENIED',
        shouldAutoOpen: false,
        modbusAction: 'HOLD_CLOSED',
        session: null,
        reason: `OCR confidence ${(ocrConfidence * 100).toFixed(1)}% below gate threshold ${(gate.ocrConfidenceMin * 100).toFixed(1)}%`,
      };
    }

    const vehicle = await dbRepo.findVehicleByPlate(normalizedPlate);
    let decisionStatus: AccessStatus = vehicle ? vehicle.accessStatus : 'VISITOR';

    if (vehicle?.validUntil && new Date(vehicle.validUntil).getTime() < Date.now()) {
      decisionStatus = 'DENIED';
    }

    if (decisionStatus === 'DENIED') {
      const deniedSession = await dbRepo.createParkingSession({
        plateNumber: normalizedPlate,
        vehicleId: vehicle?.id ?? null,
        entryGateId: gate.laneDirection !== 'OUT' ? gate.id : null,
        exitGateId: gate.laneDirection === 'OUT' ? gate.id : null,
        entryTime: new Date().toISOString(),
        exitTime: new Date().toISOString(),
        durationSeconds: 0,
        status: 'DENIED',
        entrySnapshotKey: gate.laneDirection !== 'OUT' ? fullFrameKey : null,
        exitSnapshotKey: gate.laneDirection === 'OUT' ? fullFrameKey : null,
      });

      return {
        decisionStatus: 'DENIED',
        shouldAutoOpen: false,
        modbusAction: 'HOLD_CLOSED',
        session: deniedSession,
        reason: 'Plate flagged as DENIED or expired in vehicle registry',
      };
    }

    const openSession = await dbRepo.findOpenParkingSession(normalizedPlate);
    const effectiveDirection =
      gate.laneDirection === 'BI-DIR'
        ? openSession
          ? 'OUT'
          : 'IN'
        : gate.laneDirection;

    if (effectiveDirection === 'IN') {
      const session =
        openSession ??
        (await dbRepo.openOrReuseEntrySessionAtomic({
          plateNumber: normalizedPlate,
          vehicleId: vehicle?.id ?? null,
          entryGateId: gate.id,
          exitGateId: null,
          entryTime: new Date().toISOString(),
          exitTime: null,
          durationSeconds: null,
          status: 'IN_PARK',
          entrySnapshotKey: fullFrameKey,
          exitSnapshotKey: null,
        }));

      const shouldAutoOpen = ocrConfidence >= gate.autoOpenThreshold;
      return {
        decisionStatus,
        shouldAutoOpen,
        modbusAction: shouldAutoOpen ? 'OPEN_BARRIER' : 'NONE',
        session,
        reason: shouldAutoOpen
          ? 'Authorized entry session verified; auto-open threshold met'
          : 'Authorized entry logged; manual confirmation required',
      };
    }

    // OUT lane verification
    if (!openSession) {
      const invalidExit = await dbRepo.createParkingSession({
        plateNumber: normalizedPlate,
        vehicleId: vehicle?.id ?? null,
        entryGateId: null,
        exitGateId: gate.id,
        entryTime: new Date().toISOString(),
        exitTime: new Date().toISOString(),
        durationSeconds: 0,
        status: 'INVALID_EXIT',
        entrySnapshotKey: null,
        exitSnapshotKey: fullFrameKey,
      });

      return {
        decisionStatus: 'DENIED',
        shouldAutoOpen: false,
        modbusAction: 'HOLD_CLOSED',
        session: invalidExit,
        reason: 'No active IN_PARK entry session found for exit plate',
      };
    }

    const exitTime = new Date();
    const entryMs = new Date(openSession.entryTime).getTime();
    const durationSeconds = Math.max(
      1,
      Math.round((exitTime.getTime() - (Number.isFinite(entryMs) ? entryMs : exitTime.getTime())) / 1000)
    );

    const closedSession = await dbRepo.updateParkingSession(openSession.id, {
      exitGateId: gate.id,
      exitTime: exitTime.toISOString(),
      durationSeconds,
      status: 'EXITED',
      exitSnapshotKey: fullFrameKey,
    });

    const shouldAutoOpen = ocrConfidence >= gate.autoOpenThreshold;
    return {
      decisionStatus,
      shouldAutoOpen,
      modbusAction: shouldAutoOpen ? 'OPEN_BARRIER' : 'NONE',
      session: closedSession,
      reason: 'Exit validated against active IN_PARK session',
    };
  }
}

export const decisionPipeline = new GateDecisionPipeline();
