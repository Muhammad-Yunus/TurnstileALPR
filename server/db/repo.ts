import { desc, eq, and, ilike, like, gte, lt, sql } from 'drizzle-orm';
import { getDbSync } from './index.ts';
import * as pgSchema from './schema.ts';
import * as sqliteSchema from './schema.sqlite.ts';
import type {
  AccessStatus,
  BarrierState,
  DetectionLogRecord,
  DirectorySummaryStats,
  GateRecord,
  GateStatus,
  LaneDirection,
  ParkingSessionRecord,
  ParkingSessionStatus,
  RegisteredVehicleRecord,
  SystemLogLevel,
  SystemLogRecord,
} from '../../shared/types.ts';

function normalizeGateRow(row: Record<string, unknown>): GateRecord {
  return {
    id: Number(row.id),
    name: String(row.name),
    code: String(row.code),
    laneDirection: String(row.laneDirection) as LaneDirection,
    rtspUrl: String(row.rtspUrl),
    webrtcUrl: String(row.webrtcUrl),
    thumbnailUrl: String(row.thumbnailUrl),
    status: String(row.status) as GateStatus,
    barrierState: String(row.barrierState) as BarrierState,
    modbusHost: String(row.modbusHost),
    modbusPort: Number(row.modbusPort),
    modbusUnitId: Number(row.modbusUnitId),
    openCoil: Number(row.openCoil),
    closeCoil: Number(row.closeCoil),
    sensorRegister: Number(row.sensorRegister),
    barrierHoldDelay: Number(row.barrierHoldDelay),
    ocrConfidenceMin: Number(row.ocrConfidenceMin),
    autoOpenThreshold: Number(row.autoOpenThreshold),
    readsToday: Number(row.readsToday),
    lastOcrConfidence: row.lastOcrConfidence != null ? Number(row.lastOcrConfidence) : null,
    lastPlate: row.lastPlate != null ? String(row.lastPlate) : null,
    lastVehicleType: row.lastVehicleType != null ? String(row.lastVehicleType) : null,
    lastReadAt: row.lastReadAt != null ? String(row.lastReadAt) : null,
    createdAt: String(row.createdAt),
  };
}

function normalizeVehicleRow(row: Record<string, unknown>): RegisteredVehicleRecord {
  return {
    id: Number(row.id),
    plateNumber: String(row.plateNumber),
    ownerName: String(row.ownerName),
    vehicleType: String(row.vehicleType),
    vehicleColorHex: String(row.vehicleColorHex),
    accessStatus: String(row.accessStatus) as AccessStatus,
    notes: String(row.notes ?? ''),
    validUntil: row.validUntil != null ? String(row.validUntil) : null,
  };
}

function normalizeSessionRow(row: Record<string, unknown>): ParkingSessionRecord {
  return {
    id: Number(row.id),
    plateNumber: String(row.plateNumber),
    vehicleId: row.vehicleId != null ? Number(row.vehicleId) : null,
    entryGateId: row.entryGateId != null ? Number(row.entryGateId) : null,
    exitGateId: row.exitGateId != null ? Number(row.exitGateId) : null,
    entryTime: String(row.entryTime),
    exitTime: row.exitTime != null ? String(row.exitTime) : null,
    durationSeconds: row.durationSeconds != null ? Number(row.durationSeconds) : null,
    status: String(row.status) as ParkingSessionStatus,
    entrySnapshotKey: row.entrySnapshotKey != null ? String(row.entrySnapshotKey) : null,
    exitSnapshotKey: row.exitSnapshotKey != null ? String(row.exitSnapshotKey) : null,
  };
}

function normalizeLogRow(row: Record<string, unknown>): DetectionLogRecord {
  return {
    id: Number(row.id),
    gateId: Number(row.gateId),
    sessionId: row.sessionId != null ? Number(row.sessionId) : null,
    plateNumber: String(row.plateNumber),
    ocrConfidence: Number(row.ocrConfidence),
    vehicleType: String(row.vehicleType),
    vehicleColorHex: String(row.vehicleColorHex),
    vehicleBboxJson: String(row.vehicleBboxJson),
    plateBboxJson: String(row.plateBboxJson),
    fullFrameKey: String(row.fullFrameKey),
    plateCropKey: String(row.plateCropKey),
    decisionStatus: String(row.decisionStatus) as AccessStatus,
    modbusAction: String(row.modbusAction),
    latencyMs: Number(row.latencyMs),
    detectedAt: String(row.detectedAt),
    telemetryJson: row.telemetryJson != null ? String(row.telemetryJson) : null,
  };
}

function normalizeSystemLogRow(row: Record<string, unknown>): SystemLogRecord {
  return {
    id: Number(row.id),
    traceId: String(row.traceId),
    level: String(row.level) as SystemLogLevel,
    component: String(row.component),
    gateId: row.gateId != null ? Number(row.gateId) : null,
    gateCode: row.gateCode != null ? String(row.gateCode) : null,
    message: String(row.message),
    contextJson: row.contextJson != null ? String(row.contextJson) : null,
    createdAt: String(row.createdAt),
  };
}

export const dbRepo = {
  async listGates(): Promise<GateRecord[]> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb.select().from(pgSchema.gates).orderBy(pgSchema.gates.id);
      return rows.map((r) => normalizeGateRow(r as unknown as Record<string, unknown>));
    }
    const rows = await ctx.sqliteDb!
      .select()
      .from(sqliteSchema.gates)
      .orderBy(sqliteSchema.gates.id);
    return rows.map((r) => normalizeGateRow(r as unknown as Record<string, unknown>));
  },

  async getGateById(id: number): Promise<GateRecord | null> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb.select().from(pgSchema.gates).where(eq(pgSchema.gates.id, id));
      return rows[0] ? normalizeGateRow(rows[0] as unknown as Record<string, unknown>) : null;
    }
    const rows = await ctx.sqliteDb!
      .select()
      .from(sqliteSchema.gates)
      .where(eq(sqliteSchema.gates.id, id));
    return rows[0] ? normalizeGateRow(rows[0] as unknown as Record<string, unknown>) : null;
  },

  async createGate(
    input: Omit<GateRecord, 'id' | 'createdAt' | 'readsToday' | 'lastOcrConfidence' | 'lastPlate' | 'lastVehicleType' | 'lastReadAt'>
  ): Promise<GateRecord> {
    const ctx = getDbSync();
    const now = new Date().toISOString();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .insert(pgSchema.gates)
        .values({ ...input, createdAt: now })
        .returning();
      return normalizeGateRow(row as unknown as Record<string, unknown>);
    }
    const [row] = await ctx.sqliteDb!
      .insert(sqliteSchema.gates)
      .values({ ...input, createdAt: now })
      .returning();
    return normalizeGateRow(row as unknown as Record<string, unknown>);
  },

  async updateGate(id: number, patch: Partial<GateRecord>): Promise<GateRecord | null> {
    const ctx = getDbSync();
    const cleanPatch = { ...patch };
    delete (cleanPatch as Partial<GateRecord>).id;
    delete (cleanPatch as Partial<GateRecord>).createdAt;

    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .update(pgSchema.gates)
        .set(cleanPatch)
        .where(eq(pgSchema.gates.id, id))
        .returning();
      return row ? normalizeGateRow(row as unknown as Record<string, unknown>) : null;
    }
    const [row] = await ctx.sqliteDb!
      .update(sqliteSchema.gates)
      .set(cleanPatch)
      .where(eq(sqliteSchema.gates.id, id))
      .returning();
    return row ? normalizeGateRow(row as unknown as Record<string, unknown>) : null;
  },

  async recordGateDetectionRead(
    id: number,
    fields: {
      lastOcrConfidence: number;
      lastPlate: string;
      lastVehicleType: string;
      lastReadAt: string;
      thumbnailUrl: string;
    }
  ): Promise<GateRecord | null> {
    const existing = await this.getGateById(id);
    if (!existing) return null;
    const todayPrefix = fields.lastReadAt.slice(0, 10);
    const prevDayPrefix = existing.lastReadAt ? existing.lastReadAt.slice(0, 10) : '';
    const nextReadsToday = prevDayPrefix === todayPrefix ? existing.readsToday + 1 : 1;
    return this.updateGate(id, {
      readsToday: nextReadsToday,
      lastOcrConfidence: fields.lastOcrConfidence,
      lastPlate: fields.lastPlate,
      lastVehicleType: fields.lastVehicleType,
      lastReadAt: fields.lastReadAt,
      thumbnailUrl: fields.thumbnailUrl,
    });
  },

  async deleteGate(id: number): Promise<boolean> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb
        .delete(pgSchema.gates)
        .where(eq(pgSchema.gates.id, id))
        .returning();
      return rows.length > 0;
    }
    const rows = await ctx.sqliteDb!
      .delete(sqliteSchema.gates)
      .where(eq(sqliteSchema.gates.id, id))
      .returning();
    return rows.length > 0;
  },

  async findVehicleByPlate(plateNumber: string): Promise<RegisteredVehicleRecord | null> {
    const normalized = plateNumber.trim().toUpperCase();
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb
        .select()
        .from(pgSchema.registeredVehicles)
        .where(eq(pgSchema.registeredVehicles.plateNumber, normalized));
      return rows[0] ? normalizeVehicleRow(rows[0] as unknown as Record<string, unknown>) : null;
    }
    const rows = await ctx.sqliteDb!
      .select()
      .from(sqliteSchema.registeredVehicles)
      .where(eq(sqliteSchema.registeredVehicles.plateNumber, normalized));
    return rows[0] ? normalizeVehicleRow(rows[0] as unknown as Record<string, unknown>) : null;
  },

  async listVehicles(search?: string): Promise<RegisteredVehicleRecord[]> {
    const ctx = getDbSync();
    const q = search?.trim();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = q
        ? await ctx.pgDb
            .select()
            .from(pgSchema.registeredVehicles)
            .where(ilike(pgSchema.registeredVehicles.plateNumber, `%${q}%`))
            .orderBy(desc(pgSchema.registeredVehicles.id))
        : await ctx.pgDb
            .select()
            .from(pgSchema.registeredVehicles)
            .orderBy(desc(pgSchema.registeredVehicles.id));
      return rows.map((r) => normalizeVehicleRow(r as unknown as Record<string, unknown>));
    }
    const rows = q
      ? await ctx.sqliteDb!
          .select()
          .from(sqliteSchema.registeredVehicles)
          .where(like(sqliteSchema.registeredVehicles.plateNumber, `%${q.toUpperCase()}%`))
          .orderBy(desc(sqliteSchema.registeredVehicles.id))
      : await ctx.sqliteDb!
          .select()
          .from(sqliteSchema.registeredVehicles)
          .orderBy(desc(sqliteSchema.registeredVehicles.id));
    return rows.map((r) => normalizeVehicleRow(r as unknown as Record<string, unknown>));
  },

  async createVehicle(
    input: Omit<RegisteredVehicleRecord, 'id'>
  ): Promise<RegisteredVehicleRecord> {
    const ctx = getDbSync();
    const payload = { ...input, plateNumber: input.plateNumber.trim().toUpperCase() };
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .insert(pgSchema.registeredVehicles)
        .values(payload)
        .returning();
      return normalizeVehicleRow(row as unknown as Record<string, unknown>);
    }
    const [row] = await ctx.sqliteDb!
      .insert(sqliteSchema.registeredVehicles)
      .values(payload)
      .returning();
    return normalizeVehicleRow(row as unknown as Record<string, unknown>);
  },

  async updateVehicle(
    id: number,
    patch: Partial<RegisteredVehicleRecord>
  ): Promise<RegisteredVehicleRecord | null> {
    const ctx = getDbSync();
    const clean = { ...patch };
    delete (clean as Partial<RegisteredVehicleRecord>).id;
    if (clean.plateNumber) clean.plateNumber = clean.plateNumber.trim().toUpperCase();

    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .update(pgSchema.registeredVehicles)
        .set(clean)
        .where(eq(pgSchema.registeredVehicles.id, id))
        .returning();
      return row ? normalizeVehicleRow(row as unknown as Record<string, unknown>) : null;
    }
    const [row] = await ctx.sqliteDb!
      .update(sqliteSchema.registeredVehicles)
      .set(clean)
      .where(eq(sqliteSchema.registeredVehicles.id, id))
      .returning();
    return row ? normalizeVehicleRow(row as unknown as Record<string, unknown>) : null;
  },

  async deleteVehicle(id: number): Promise<boolean> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb
        .delete(pgSchema.registeredVehicles)
        .where(eq(pgSchema.registeredVehicles.id, id))
        .returning();
      return rows.length > 0;
    }
    const rows = await ctx.sqliteDb!
      .delete(sqliteSchema.registeredVehicles)
      .where(eq(sqliteSchema.registeredVehicles.id, id))
      .returning();
    return rows.length > 0;
  },

  async findOpenParkingSession(plateNumber: string): Promise<ParkingSessionRecord | null> {
    const normalized = plateNumber.trim().toUpperCase();
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb
        .select()
        .from(pgSchema.parkingSessions)
        .where(
          and(
            eq(pgSchema.parkingSessions.plateNumber, normalized),
            eq(pgSchema.parkingSessions.status, 'IN_PARK')
          )
        )
        .orderBy(desc(pgSchema.parkingSessions.id))
        .limit(1);
      return rows[0] ? normalizeSessionRow(rows[0] as unknown as Record<string, unknown>) : null;
    }
    const rows = await ctx.sqliteDb!
      .select()
      .from(sqliteSchema.parkingSessions)
      .where(
        and(
          eq(sqliteSchema.parkingSessions.plateNumber, normalized),
          eq(sqliteSchema.parkingSessions.status, 'IN_PARK')
        )
      )
      .orderBy(desc(sqliteSchema.parkingSessions.id))
      .limit(1);
    return rows[0] ? normalizeSessionRow(rows[0] as unknown as Record<string, unknown>) : null;
  },

  async listParkingSessions(status?: string, limit = 100): Promise<ParkingSessionRecord[]> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = status
        ? await ctx.pgDb
            .select()
            .from(pgSchema.parkingSessions)
            .where(eq(pgSchema.parkingSessions.status, status))
            .orderBy(desc(pgSchema.parkingSessions.id))
            .limit(limit)
        : await ctx.pgDb
            .select()
            .from(pgSchema.parkingSessions)
            .orderBy(desc(pgSchema.parkingSessions.id))
            .limit(limit);
      return rows.map((r) => normalizeSessionRow(r as unknown as Record<string, unknown>));
    }
    const rows = status
      ? await ctx.sqliteDb!
          .select()
          .from(sqliteSchema.parkingSessions)
          .where(eq(sqliteSchema.parkingSessions.status, status))
          .orderBy(desc(sqliteSchema.parkingSessions.id))
          .limit(limit)
      : await ctx.sqliteDb!
          .select()
          .from(sqliteSchema.parkingSessions)
          .orderBy(desc(sqliteSchema.parkingSessions.id))
          .limit(limit);
    return rows.map((r) => normalizeSessionRow(r as unknown as Record<string, unknown>));
  },

  async getParkingSessionById(id: number): Promise<ParkingSessionRecord | null> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const rows = await ctx.pgDb
        .select()
        .from(pgSchema.parkingSessions)
        .where(eq(pgSchema.parkingSessions.id, id))
        .limit(1);
      return rows[0] ? normalizeSessionRow(rows[0] as unknown as Record<string, unknown>) : null;
    }
    const rows = await ctx.sqliteDb!
      .select()
      .from(sqliteSchema.parkingSessions)
      .where(eq(sqliteSchema.parkingSessions.id, id))
      .limit(1);
    return rows[0] ? normalizeSessionRow(rows[0] as unknown as Record<string, unknown>) : null;
  },

  async openOrReuseEntrySessionAtomic(
    input: Omit<ParkingSessionRecord, 'id'>
  ): Promise<ParkingSessionRecord> {
    const ctx = getDbSync();
    const normalized = input.plateNumber.trim().toUpperCase();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      return ctx.pgDb.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(pgSchema.parkingSessions)
          .where(
            and(
              eq(pgSchema.parkingSessions.plateNumber, normalized),
              eq(pgSchema.parkingSessions.status, 'IN_PARK')
            )
          )
          .limit(1);
        if (existing[0]) return normalizeSessionRow(existing[0] as unknown as Record<string, unknown>);
        const [inserted] = await tx
          .insert(pgSchema.parkingSessions)
          .values({ ...input, plateNumber: normalized })
          .returning();
        return normalizeSessionRow(inserted as unknown as Record<string, unknown>);
      });
    }

    const sqliteDb = ctx.sqliteDb!;
    return sqliteDb.transaction((tx) => {
      const existing = tx
        .select()
        .from(sqliteSchema.parkingSessions)
        .where(
          and(
            eq(sqliteSchema.parkingSessions.plateNumber, normalized),
            eq(sqliteSchema.parkingSessions.status, 'IN_PARK')
          )
        )
        .limit(1)
        .all();
      if (existing[0]) return normalizeSessionRow(existing[0] as unknown as Record<string, unknown>);
      const inserted = tx
        .insert(sqliteSchema.parkingSessions)
        .values({ ...input, plateNumber: normalized })
        .returning()
        .get();
      return normalizeSessionRow(inserted as unknown as Record<string, unknown>);
    });
  },

  async createParkingSession(
    input: Omit<ParkingSessionRecord, 'id'>
  ): Promise<ParkingSessionRecord> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .insert(pgSchema.parkingSessions)
        .values(input)
        .returning();
      return normalizeSessionRow(row as unknown as Record<string, unknown>);
    }
    const [row] = await ctx.sqliteDb!
      .insert(sqliteSchema.parkingSessions)
      .values(input)
      .returning();
    return normalizeSessionRow(row as unknown as Record<string, unknown>);
  },

  async updateParkingSession(
    id: number,
    patch: Partial<ParkingSessionRecord>
  ): Promise<ParkingSessionRecord | null> {
    const ctx = getDbSync();
    const clean = { ...patch };
    delete (clean as Partial<ParkingSessionRecord>).id;
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .update(pgSchema.parkingSessions)
        .set(clean)
        .where(eq(pgSchema.parkingSessions.id, id))
        .returning();
      return row ? normalizeSessionRow(row as unknown as Record<string, unknown>) : null;
    }
    const [row] = await ctx.sqliteDb!
      .update(sqliteSchema.parkingSessions)
      .set(clean)
      .where(eq(sqliteSchema.parkingSessions.id, id))
      .returning();
    return row ? normalizeSessionRow(row as unknown as Record<string, unknown>) : null;
  },

  async createDetectionLog(
    input: Omit<DetectionLogRecord, 'id'>
  ): Promise<DetectionLogRecord> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .insert(pgSchema.detectionLogs)
        .values(input)
        .returning();
      return normalizeLogRow(row as unknown as Record<string, unknown>);
    }
    const [row] = await ctx.sqliteDb!
      .insert(sqliteSchema.detectionLogs)
      .values(input)
      .returning();
    return normalizeLogRow(row as unknown as Record<string, unknown>);
  },

  async listDetectionLogs(options?: {
    gateId?: number;
    plate?: string;
    limit?: number;
  }): Promise<DetectionLogRecord[]> {
    const ctx = getDbSync();
    const limit = options?.limit ?? 50;

    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const conditions = [];
      if (options?.gateId) conditions.push(eq(pgSchema.detectionLogs.gateId, options.gateId));
      if (options?.plate)
        conditions.push(ilike(pgSchema.detectionLogs.plateNumber, `%${options.plate.trim()}%`));

      const rows =
        conditions.length > 0
          ? await ctx.pgDb
              .select()
              .from(pgSchema.detectionLogs)
              .where(conditions.length === 1 ? conditions[0] : and(...conditions))
              .orderBy(desc(pgSchema.detectionLogs.id))
              .limit(limit)
          : await ctx.pgDb
              .select()
              .from(pgSchema.detectionLogs)
              .orderBy(desc(pgSchema.detectionLogs.id))
              .limit(limit);
      return rows.map((r) => normalizeLogRow(r as unknown as Record<string, unknown>));
    }

    const conditions = [];
    if (options?.gateId) conditions.push(eq(sqliteSchema.detectionLogs.gateId, options.gateId));
    if (options?.plate)
      conditions.push(
        like(sqliteSchema.detectionLogs.plateNumber, `%${options.plate.trim().toUpperCase()}%`)
      );

    const rows =
      conditions.length > 0
        ? await ctx.sqliteDb!
            .select()
            .from(sqliteSchema.detectionLogs)
            .where(conditions.length === 1 ? conditions[0] : and(...conditions))
            .orderBy(desc(sqliteSchema.detectionLogs.id))
            .limit(limit)
        : await ctx.sqliteDb!
            .select()
            .from(sqliteSchema.detectionLogs)
            .orderBy(desc(sqliteSchema.detectionLogs.id))
            .limit(limit);
    return rows.map((r) => normalizeLogRow(r as unknown as Record<string, unknown>));
  },

  async updateDetectionLogKeys(
    id: number,
    keys: { fullFrameKey: string; plateCropKey: string }
  ): Promise<void> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      await ctx.pgDb
        .update(pgSchema.detectionLogs)
        .set(keys)
        .where(eq(pgSchema.detectionLogs.id, id));
      return;
    }
    await ctx.sqliteDb!
      .update(sqliteSchema.detectionLogs)
      .set(keys)
      .where(eq(sqliteSchema.detectionLogs.id, id));
  },

  async createSystemLog(input: Omit<SystemLogRecord, 'id'>): Promise<SystemLogRecord> {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [row] = await ctx.pgDb
        .insert(pgSchema.systemLogs)
        .values(input)
        .returning();
      return normalizeSystemLogRow(row as unknown as Record<string, unknown>);
    }
    const [row] = await ctx.sqliteDb!
      .insert(sqliteSchema.systemLogs)
      .values(input)
      .returning();
    return normalizeSystemLogRow(row as unknown as Record<string, unknown>);
  },

  async listSystemLogs(options?: {
    traceId?: string;
    gateId?: number;
    level?: string;
    component?: string;
    limit?: number;
  }): Promise<SystemLogRecord[]> {
    const ctx = getDbSync();
    const limit = Math.min(300, Math.max(1, options?.limit ?? 100));

    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const conditions = [];
      if (options?.traceId) conditions.push(ilike(pgSchema.systemLogs.traceId, `%${options.traceId.trim()}%`));
      if (options?.gateId) conditions.push(eq(pgSchema.systemLogs.gateId, options.gateId));
      if (options?.level) conditions.push(eq(pgSchema.systemLogs.level, options.level.toUpperCase()));
      if (options?.component) conditions.push(eq(pgSchema.systemLogs.component, options.component));

      const rows =
        conditions.length > 0
          ? await ctx.pgDb
              .select()
              .from(pgSchema.systemLogs)
              .where(conditions.length === 1 ? conditions[0] : and(...conditions))
              .orderBy(desc(pgSchema.systemLogs.id))
              .limit(limit)
          : await ctx.pgDb
              .select()
              .from(pgSchema.systemLogs)
              .orderBy(desc(pgSchema.systemLogs.id))
              .limit(limit);
      return rows.map((r) => normalizeSystemLogRow(r as unknown as Record<string, unknown>));
    }

    const conditions = [];
    if (options?.traceId) conditions.push(like(sqliteSchema.systemLogs.traceId, `%${options.traceId.trim()}%`));
    if (options?.gateId) conditions.push(eq(sqliteSchema.systemLogs.gateId, options.gateId));
    if (options?.level) conditions.push(eq(sqliteSchema.systemLogs.level, options.level.toUpperCase()));
    if (options?.component) conditions.push(eq(sqliteSchema.systemLogs.component, options.component));

    const rows =
      conditions.length > 0
        ? await ctx.sqliteDb!
            .select()
            .from(sqliteSchema.systemLogs)
            .where(conditions.length === 1 ? conditions[0] : and(...conditions))
            .orderBy(desc(sqliteSchema.systemLogs.id))
            .limit(limit)
        : await ctx.sqliteDb!
            .select()
            .from(sqliteSchema.systemLogs)
            .orderBy(desc(sqliteSchema.systemLogs.id))
            .limit(limit);
    return rows.map((r) => normalizeSystemLogRow(r as unknown as Record<string, unknown>));
  },

  async pruneOldSystemLogs(retentionDays: number): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(1, retentionDays) * 86_400_000).toISOString();
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const deleted = await ctx.pgDb
        .delete(pgSchema.systemLogs)
        .where(lt(pgSchema.systemLogs.createdAt, cutoff))
        .returning();
      return deleted.length;
    }
    const deleted = await ctx.sqliteDb!
      .delete(sqliteSchema.systemLogs)
      .where(lt(sqliteSchema.systemLogs.createdAt, cutoff))
      .returning();
    return deleted.length;
  },

  async getSummaryStats(): Promise<DirectorySummaryStats> {
    const allGates = await this.listGates();
    const activeGates = allGates.filter((g) => g.status === 'ONLINE').length;
    const maintenanceGates = allGates.filter((g) => g.status === 'MAINTENANCE').length;
    const offlineGates = allGates.filter((g) => g.status === 'OFFLINE').length;

    const todayStartIso = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
    const ctx = getDbSync();

    let totalReadsToday = 0;
    let avgProcessTimeMs = 0;
    let activeAlarms = 0;

    if (ctx.dialect === 'postgres' && ctx.pgDb) {
      const [logAgg] = await ctx.pgDb
        .select({
          readsToday: sql<number>`count(*) filter (where ${pgSchema.detectionLogs.detectedAt} >= ${todayStartIso})`,
          avgLatency: sql<number>`coalesce(avg(${pgSchema.detectionLogs.latencyMs}), 0)`,
          deniedCount: sql<number>`count(*) filter (where ${pgSchema.detectionLogs.decisionStatus} = 'DENIED' and ${pgSchema.detectionLogs.detectedAt} >= ${todayStartIso})`,
        })
        .from(pgSchema.detectionLogs);

      const [sessAgg] = await ctx.pgDb
        .select({
          invalidCount: sql<number>`count(*) filter (where ${pgSchema.parkingSessions.status} = 'INVALID_EXIT')`,
        })
        .from(pgSchema.parkingSessions);

      totalReadsToday = Number(logAgg?.readsToday ?? 0);
      avgProcessTimeMs = Math.round(Number(logAgg?.avgLatency ?? 0));
      activeAlarms = Number(logAgg?.deniedCount ?? 0) + Number(sessAgg?.invalidCount ?? 0);
    } else if (ctx.sqliteDb) {
      const [todayReadsRow] = await ctx.sqliteDb
        .select({ cnt: sql<number>`count(*)` })
        .from(sqliteSchema.detectionLogs)
        .where(gte(sqliteSchema.detectionLogs.detectedAt, todayStartIso));

      const [avgRow] = await ctx.sqliteDb
        .select({ avgLat: sql<number>`coalesce(avg(${sqliteSchema.detectionLogs.latencyMs}), 0)` })
        .from(sqliteSchema.detectionLogs);

      const [deniedRow] = await ctx.sqliteDb
        .select({ cnt: sql<number>`count(*)` })
        .from(sqliteSchema.detectionLogs)
        .where(
          and(
            eq(sqliteSchema.detectionLogs.decisionStatus, 'DENIED'),
            gte(sqliteSchema.detectionLogs.detectedAt, todayStartIso)
          )
        );

      const [invalidRow] = await ctx.sqliteDb
        .select({ cnt: sql<number>`count(*)` })
        .from(sqliteSchema.parkingSessions)
        .where(eq(sqliteSchema.parkingSessions.status, 'INVALID_EXIT'));

      totalReadsToday = Number(todayReadsRow?.cnt ?? 0);
      avgProcessTimeMs = Math.round(Number(avgRow?.avgLat ?? 0));
      activeAlarms = Number(deniedRow?.cnt ?? 0) + Number(invalidRow?.cnt ?? 0);
    }

    const onlineConfs = allGates
      .filter((g) => g.lastOcrConfidence != null && g.status === 'ONLINE')
      .map((g) => g.lastOcrConfidence as number);
    const avgOcrConfidence =
      onlineConfs.length > 0
        ? onlineConfs.reduce((a, b) => a + b, 0) / onlineConfs.length
        : 0;

    const systemUptimePct =
      allGates.length > 0
        ? Number(((activeGates / allGates.length) * 100).toFixed(2))
        : 0;

    return {
      totalGates: allGates.length,
      activeGates,
      maintenanceGates,
      offlineGates,
      totalReadsToday,
      avgOcrConfidence,
      avgProcessTimeMs,
      activeAlarms,
      systemUptimePct,
    };
  },
};
