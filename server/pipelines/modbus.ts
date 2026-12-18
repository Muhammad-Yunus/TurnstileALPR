import ModbusRTU from 'modbus-serial';
import { dbRepo } from '../db/repo.ts';
import { logger } from '../lib/logger.ts';
import { metricsRegistry } from '../lib/metrics.ts';
import type { BarrierState, GateRecord } from '../../shared/types.ts';

export type ModbusCommandType = 'OPEN_BARRIER' | 'CLOSE_BARRIER' | 'MANUAL_HOLD';

interface QueuedCommand {
  gateId: number;
  command: ModbusCommandType;
  autoCloseDelaySec?: number;
  isScheduledAutoClose?: boolean;
  safetyExtendCount?: number;
  traceId?: string;
  resolve: (result: ModbusExecutionResult) => void;
}

export interface ModbusExecutionResult {
  gateId: number;
  command: ModbusCommandType;
  barrierState: BarrierState;
  hardwareAcknowledged: boolean;
  message: string;
  timestamp: string;
  traceId?: string;
}

export class ModbusBarrierPipeline {
  private queues = new Map<number, QueuedCommand[]>();
  private processing = new Set<number>();
  private autoCloseTimers = new Map<number, NodeJS.Timeout>();
  private onBarrierEvent?: (event: ModbusExecutionResult) => void;

  public setEventListener(listener: (event: ModbusExecutionResult) => void): void {
    this.onBarrierEvent = listener;
  }

  public enqueueCommand(
    gateId: number,
    command: ModbusCommandType,
    autoCloseDelaySec?: number,
    traceId?: string,
    extras?: { isScheduledAutoClose?: boolean; safetyExtendCount?: number }
  ): Promise<ModbusExecutionResult> {
    return new Promise((resolve) => {
      const q = this.queues.get(gateId) ?? [];
      if (q.length >= 20) {
        q.shift();
      }
      q.push({
        gateId,
        command,
        autoCloseDelaySec,
        isScheduledAutoClose: extras?.isScheduledAutoClose,
        safetyExtendCount: extras?.safetyExtendCount ?? 0,
        traceId,
        resolve,
      });
      this.queues.set(gateId, q);
      void this.drainQueue(gateId);
    });
  }

  public shutdown(): void {
    for (const timer of this.autoCloseTimers.values()) {
      clearTimeout(timer);
    }
    this.autoCloseTimers.clear();
  }

  private async drainQueue(gateId: number): Promise<void> {
    if (this.processing.has(gateId)) return;
    this.processing.add(gateId);

    try {
      const q = this.queues.get(gateId) ?? [];
      while (q.length > 0) {
        const item = q.shift()!;
        const result = await this.executeSingle(item);
        item.resolve(result);
        this.onBarrierEvent?.(result);
      }
    } finally {
      this.processing.delete(gateId);
    }
  }

  private async withModbusTimeout<T>(
    client: ModbusRTU,
    ms: number,
    op: Promise<T>
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        op,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            try {
              client.close(() => {});
            } catch {
              // Ignore
            }
            reject(new Error(`Modbus TCP timeout after ${ms}ms`));
          }, ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async checkSafetyLoopSensor(gate: GateRecord): Promise<{
    vehiclePresent: boolean;
    reachable: boolean;
  }> {
    const client = new ModbusRTU();
    client.setTimeout(900);
    try {
      const val = await this.withModbusTimeout(
        client,
        1500,
        (async () => {
          await client.connectTCP(gate.modbusHost, { port: gate.modbusPort });
          client.setID(gate.modbusUnitId);
          const reg = await client.readHoldingRegisters(gate.sensorRegister, 1);
          return reg.data?.[0] ?? 0;
        })()
      );
      return { vehiclePresent: val > 0, reachable: true };
    } catch {
      return { vehiclePresent: false, reachable: false };
    } finally {
      try {
        client.close(() => {});
      } catch {
        // Ignore
      }
    }
  }

  private async writeModbusCoilWithRetry(
    gate: GateRecord,
    coilAddress: number,
    value: boolean,
    traceId?: string
  ): Promise<{ ok: boolean; detail: string }> {
    const maxAttempts = 2;
    let lastErr = 'timeout';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const client = new ModbusRTU();
      client.setTimeout(1200);
      try {
        await this.withModbusTimeout(
          client,
          2500,
          (async () => {
            await client.connectTCP(gate.modbusHost, { port: gate.modbusPort });
            client.setID(gate.modbusUnitId);
            await client.writeCoil(coilAddress, value);
            await client.readHoldingRegisters(gate.sensorRegister, 1).catch(() => null);
          })()
        );
        return {
          ok: true,
          detail: `Modbus TCP ${gate.modbusHost}:${gate.modbusPort} coil ${coilAddress} <- ${value}`,
        };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : 'timeout';
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 150));
        }
      } finally {
        try {
          client.close(() => {});
        } catch {
          // Ignore close error
        }
      }
    }

    metricsRegistry.counters.modbusFailures++;
    logger.warn('modbus', `PLC unreachable on ${gate.modbusHost}:${gate.modbusPort}: ${lastErr}`, {
      traceId,
      gateId: gate.id,
      gateCode: gate.code,
      persist: false,
    });

    return {
      ok: false,
      detail: `Controller ${gate.modbusHost}:${gate.modbusPort} unreachable (${lastErr}); state synced to controller queue`,
    };
  }

  public async testConnection(
    gate: Pick<GateRecord, 'modbusHost' | 'modbusPort' | 'modbusUnitId' | 'sensorRegister'>
  ): Promise<{
    reachable: boolean;
    latencyMs: number;
    message: string;
  }> {
    const started = performance.now();
    const client = new ModbusRTU();
    client.setTimeout(1500);
    try {
      await this.withModbusTimeout(
        client,
        2500,
        (async () => {
          await client.connectTCP(gate.modbusHost, { port: gate.modbusPort });
          client.setID(gate.modbusUnitId);
          await client.readHoldingRegisters(gate.sensorRegister, 1);
        })()
      );
      return {
        reachable: true,
        latencyMs: Math.round(performance.now() - started),
        message: `Connected to Modbus TCP ${gate.modbusHost}:${gate.modbusPort} (Unit ${gate.modbusUnitId})`,
      };
    } catch (err) {
      return {
        reachable: false,
        latencyMs: Math.round(performance.now() - started),
        message: `No live PLC at ${gate.modbusHost}:${gate.modbusPort} (${err instanceof Error ? err.message : 'timeout'})`,
      };
    } finally {
      try {
        client.close(() => {});
      } catch {
        // Ignore
      }
    }
  }

  private async executeSingle(item: QueuedCommand): Promise<ModbusExecutionResult> {
    const gate = await dbRepo.getGateById(item.gateId);
    const now = new Date().toISOString();
    metricsRegistry.counters.modbusCommandsTotal++;

    if (!gate) {
      return {
        gateId: item.gateId,
        command: item.command,
        barrierState: 'CLOSED',
        hardwareAcknowledged: false,
        message: 'Gate not found',
        timestamp: now,
        traceId: item.traceId,
      };
    }

    const existingTimer = this.autoCloseTimers.get(gate.id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.autoCloseTimers.delete(gate.id);
    }

    // Safety Interlock: Before scheduled auto-close, check PLC inductive loop / IR photocell
    if (item.command === 'CLOSE_BARRIER' && item.isScheduledAutoClose) {
      if (gate.barrierState === 'MANUAL_HOLD') {
        return {
          gateId: gate.id,
          command: item.command,
          barrierState: 'MANUAL_HOLD',
          hardwareAcknowledged: false,
          message: 'Auto-close skipped: gate locked in MANUAL_HOLD',
          timestamp: now,
          traceId: item.traceId,
        };
      }

      const loop = await this.checkSafetyLoopSensor(gate);
      const extendCount = item.safetyExtendCount ?? 0;
      if (loop.reachable && loop.vehiclePresent && extendCount < 15) {
        metricsRegistry.counters.modbusSafetyBlocks++;
        logger.warn(
          'modbus',
          `Auto-close deferred (safety loop sensor reg ${gate.sensorRegister} occupied, extend #${extendCount + 1})`,
          { traceId: item.traceId, gateId: gate.id, gateCode: gate.code }
        );
        const timer = setTimeout(() => {
          void this.enqueueCommand(gate.id, 'CLOSE_BARRIER', undefined, item.traceId, {
            isScheduledAutoClose: true,
            safetyExtendCount: extendCount + 1,
          });
        }, 2000);
        this.autoCloseTimers.set(gate.id, timer);

        return {
          gateId: gate.id,
          command: item.command,
          barrierState: gate.barrierState,
          hardwareAcknowledged: true,
          message: `Safety hold: vehicle present on loop sensor ${gate.sensorRegister}; close deferred`,
          timestamp: now,
          traceId: item.traceId,
        };
      }
    }

    let nextState: BarrierState = 'CLOSED';
    let coilRes: { ok: boolean; detail: string };

    if (item.command === 'OPEN_BARRIER') {
      nextState = item.autoCloseDelaySec ? 'AUTO_OPEN' : 'OPEN';
      coilRes = await this.writeModbusCoilWithRetry(gate, gate.openCoil, true, item.traceId);

      if (item.autoCloseDelaySec && item.autoCloseDelaySec > 0) {
        const delayMs = Math.round(item.autoCloseDelaySec * 1000);
        const timer = setTimeout(() => {
          void this.enqueueCommand(gate.id, 'CLOSE_BARRIER', undefined, item.traceId, {
            isScheduledAutoClose: true,
            safetyExtendCount: 0,
          });
        }, delayMs);
        this.autoCloseTimers.set(gate.id, timer);
      }
    } else if (item.command === 'CLOSE_BARRIER') {
      nextState = 'AUTO_CLOSED';
      coilRes = await this.writeModbusCoilWithRetry(gate, gate.closeCoil, true, item.traceId);
    } else {
      nextState = 'MANUAL_HOLD';
      coilRes = await this.writeModbusCoilWithRetry(gate, gate.openCoil, false, item.traceId);
    }

    await dbRepo.updateGate(gate.id, { barrierState: nextState });

    return {
      gateId: gate.id,
      command: item.command,
      barrierState: nextState,
      hardwareAcknowledged: coilRes.ok,
      message: coilRes.detail,
      timestamp: now,
      traceId: item.traceId,
    };
  }
}

export const modbusPipeline = new ModbusBarrierPipeline();
