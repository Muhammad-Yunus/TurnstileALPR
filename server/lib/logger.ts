import type { GateRecord, SystemLogLevel, SystemLogRecord } from '../../shared/types.ts';

type LogSinkFn = (entry: Omit<SystemLogRecord, 'id'>) => Promise<SystemLogRecord | null>;
type LogBroadcastFn = (record: SystemLogRecord) => void;

export function redactSecrets(input: string): string {
  if (!input) return input;
  return input
    // Mask embedded credentials in rtsp://user:pass@host or http://user:pass@host
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/g, '$1****$3')
    // Mask Bearer tokens
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]')
    // Mask Google/API keys
    .replace(/(AIza[0-9A-Za-z\-_]{16,})/g, '[REDACTED_KEY]');
}

export function sanitizeGateForClient(gate: GateRecord): GateRecord {
  return {
    ...gate,
    rtspUrl: redactSecrets(gate.rtspUrl),
  };
}

export function mergeRedactedRtspUrl(incomingUrl: string, existingUrl: string): string {
  const trimmed = incomingUrl.trim();
  if (!trimmed.includes(':****@')) return trimmed;
  try {
    const incomingParsed = new URL(trimmed);
    const existingParsed = new URL(existingUrl);
    if (
      incomingParsed.password === '****' &&
      existingParsed.password &&
      incomingParsed.hostname === existingParsed.hostname &&
      incomingParsed.username === existingParsed.username
    ) {
      incomingParsed.password = existingParsed.password;
      return incomingParsed.toString();
    }
  } catch {
    // Return as-is if not valid URL
  }
  return trimmed;
}

function safeJsonStringify(obj: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(obj, (_key, value: unknown) => {
    if (value instanceof Error) {
      return { name: value.name, message: value.message, stack: value.stack };
    }
    if (typeof value === 'bigint') {
      return value.toString();
    }
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) return '[Circular]';
      seen.add(value);
    }
    return value;
  });
}

class StructuredLogger {
  private dbSink: LogSinkFn | null = null;
  private broadcaster: LogBroadcastFn | null = null;
  private pendingQueue: Array<Omit<SystemLogRecord, 'id'>> = [];

  public attachDbSink(sink: LogSinkFn): void {
    this.dbSink = sink;
    if (this.pendingQueue.length > 0) {
      const queued = this.pendingQueue.splice(0, this.pendingQueue.length);
      for (const item of queued) {
        void this.persistEntry(item);
      }
    }
  }

  public attachBroadcaster(fn: LogBroadcastFn): void {
    this.broadcaster = fn;
  }

  private async persistEntry(entry: Omit<SystemLogRecord, 'id'>): Promise<void> {
    if (!this.dbSink) {
      if (this.pendingQueue.length < 100) {
        this.pendingQueue.push(entry);
      }
      return;
    }
    try {
      const saved = await this.dbSink(entry);
      if (saved && this.broadcaster) {
        this.broadcaster(saved);
      }
    } catch {
      // Never throw from logger persistence
    }
  }

  public log(params: {
    level: SystemLogLevel;
    component: string;
    message: string;
    traceId?: string;
    gateId?: number | null;
    gateCode?: string | null;
    context?: Record<string, unknown>;
    persist?: boolean;
  }): void {
    const now = new Date().toISOString();
    const safeMsg = redactSecrets(params.message);
    const traceId = params.traceId || 'sys';
    let contextJson: string | null = null;
    let parsedCtx: unknown;
    if (params.context) {
      try {
        contextJson = redactSecrets(safeJsonStringify(params.context));
        parsedCtx = JSON.parse(contextJson);
      } catch {
        contextJson = null;
      }
    }

    const line = safeJsonStringify({
      ts: now,
      level: params.level,
      component: params.component,
      traceId,
      gateId: params.gateId ?? null,
      gateCode: params.gateCode ?? null,
      msg: safeMsg,
      ...(parsedCtx !== undefined ? { ctx: parsedCtx } : {}),
    });

    if (params.level === 'ERROR') {
      console.error(line);
    } else if (params.level === 'WARN') {
      console.warn(line);
    } else {
      console.log(line);
    }

    const shouldPersist =
      params.persist ?? (params.level === 'WARN' || params.level === 'ERROR' || params.level === 'AUDIT');
    if (shouldPersist) {
      void this.persistEntry({
        traceId,
        level: params.level,
        component: params.component,
        gateId: params.gateId ?? null,
        gateCode: params.gateCode ?? null,
        message: safeMsg.slice(0, 500),
        contextJson,
        createdAt: now,
      });
    }
  }

  public info(component: string, message: string, opts?: Omit<Parameters<StructuredLogger['log']>[0], 'level' | 'component' | 'message'>) {
    this.log({ level: 'INFO', component, message, ...opts });
  }

  public warn(component: string, message: string, opts?: Omit<Parameters<StructuredLogger['log']>[0], 'level' | 'component' | 'message'>) {
    this.log({ level: 'WARN', component, message, ...opts });
  }

  public error(component: string, message: string, opts?: Omit<Parameters<StructuredLogger['log']>[0], 'level' | 'component' | 'message'>) {
    this.log({ level: 'ERROR', component, message, ...opts });
  }

  public audit(component: string, message: string, opts?: Omit<Parameters<StructuredLogger['log']>[0], 'level' | 'component' | 'message'>) {
    this.log({ level: 'AUDIT', component, message, persist: true, ...opts });
  }
}

export const logger = new StructuredLogger();
