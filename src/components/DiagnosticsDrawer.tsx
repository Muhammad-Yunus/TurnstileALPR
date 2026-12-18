import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  Input,
  Select,
  Spinner,
} from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  Dismiss24Regular,
  Search16Regular,
} from '@fluentui/react-icons';
import { api } from '../lib/api';
import { useAlprWebSocket } from '../lib/useWebSocket';
import type {
  GateRecord,
  PipelineMetricsSnapshot,
  SystemLogRecord,
} from '../../shared/types';

interface DiagnosticsDrawerProps {
  open: boolean;
  gates: GateRecord[];
  onClose: () => void;
}

export function DiagnosticsDrawer({ open, gates, onClose }: DiagnosticsDrawerProps) {
  const [metrics, setMetrics] = useState<PipelineMetricsSnapshot | null>(null);
  const [logs, setLogs] = useState<SystemLogRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const [traceFilter, setTraceFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [componentFilter, setComponentFilter] = useState('ALL');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [m, l] = await Promise.all([
        api.getMetrics(),
        api.listSystemLogs({
          traceId: traceFilter.trim() || undefined,
          level: levelFilter,
          component: componentFilter,
          limit: 120,
        }),
      ]);
      setMetrics(m);
      setLogs(l);
    } finally {
      setLoading(false);
    }
  }, [traceFilter, levelFilter, componentFilter]);

  useEffect(() => {
    if (open) {
      void refresh();
    }
  }, [open, refresh]);

  useAlprWebSocket(null, (event) => {
    if (!open) return;
    if (event.type === 'system:log') {
      const rec = event.payload;
      if (levelFilter !== 'ALL' && rec.level !== levelFilter) return;
      if (componentFilter !== 'ALL' && rec.component !== componentFilter) return;
      if (traceFilter.trim() && !rec.traceId.includes(traceFilter.trim())) return;
      setLogs((prev) => [rec, ...prev.filter((p) => p.id !== rec.id)].slice(0, 120));
    }
  });

  const motionTotal =
    (metrics?.counters.framesMotionSkipped ?? 0) + (metrics?.counters.framesMotionPassed ?? 0);
  const motionSkipRate =
    motionTotal > 0
      ? Math.round(((metrics?.counters.framesMotionSkipped ?? 0) / motionTotal) * 100)
      : 0;

  return (
    <Drawer open={open} onOpenChange={(_, d) => !d.open && onClose()} position="end" size="large">
      <DrawerHeader>
        <DrawerHeaderTitle
          action={
            <div className="flex items-center gap-1.5">
              <Button
                appearance="subtle"
                size="small"
                icon={<ArrowClockwise16Regular className={loading ? 'animate-spin' : ''} />}
                onClick={() => void refresh()}
              >
                Refresh
              </Button>
              <Button
                appearance="subtle"
                aria-label="Close diagnostics"
                icon={<Dismiss24Regular />}
                onClick={onClose}
              />
            </div>
          }
        >
          Pipeline Telemetry &amp; Trace Diagnostics
        </DrawerHeaderTitle>
      </DrawerHeader>

      <DrawerBody className="space-y-4">
        {/* Runtime Performance Grid */}
        {metrics ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5">
              <div className="text-slate-500">Inference Concurrency</div>
              <div className="font-mono-tabular font-semibold text-sm text-slate-950 mt-0.5">
                {metrics.inFlightInference} / {metrics.maxConcurrentInference}
              </div>
              <div className="text-[11px] text-slate-500">
                Breaker: {metrics.circuitBreakerState}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5">
              <div className="text-slate-500">Latency (p50 / p95)</div>
              <div className="font-mono-tabular font-semibold text-sm text-slate-950 mt-0.5">
                {metrics.latencyMs.p50} / {metrics.latencyMs.p95} ms
              </div>
              <div className="text-[11px] text-slate-500">
                Avg {metrics.latencyMs.avg} ms ({metrics.latencyMs.samples} runs)
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5">
              <div className="text-slate-500">Motion Pre-Filter</div>
              <div className="font-mono-tabular font-semibold text-sm text-slate-950 mt-0.5">
                {motionSkipRate}% skipped
              </div>
              <div className="text-[11px] text-slate-500">
                Cooldown dedup: {metrics.counters.cooldownSkipped}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5">
              <div className="text-slate-500">Hardware &amp; Storage</div>
              <div className="font-mono-tabular font-semibold text-sm text-slate-950 mt-0.5">
                {metrics.counters.modbusSafetyBlocks} safety holds
              </div>
              <div className="text-[11px] text-slate-500">
                RSS {metrics.memoryRssMb} MB · {metrics.activeStreams}/{gates.length} streams
              </div>
            </div>
          </div>
        ) : (
          <div className="py-4 flex items-center gap-2 text-xs text-slate-600">
            <Spinner size="tiny" /> Loading pipeline metrics...
          </div>
        )}

        {/* Trace & System Log Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="small"
            value={traceFilter}
            onChange={(_, d) => setTraceFilter(d.value)}
            placeholder="Filter by traceId (trc_...)"
            contentBefore={<Search16Regular />}
            className="!flex-1 !min-w-[180px]"
          />
          <Select size="small" value={levelFilter} onChange={(_, d) => setLevelFilter(d.value)}>
            <option value="ALL">All Levels</option>
            <option value="ERROR">ERROR</option>
            <option value="WARN">WARN</option>
            <option value="AUDIT">AUDIT</option>
            <option value="INFO">INFO</option>
          </Select>
          <Select
            size="small"
            value={componentFilter}
            onChange={(_, d) => setComponentFilter(d.value)}
          >
            <option value="ALL">All Components</option>
            <option value="rtsp">rtsp</option>
            <option value="inference">inference</option>
            <option value="orchestrator">orchestrator</option>
            <option value="modbus">modbus</option>
            <option value="rustfs">rustfs</option>
            <option value="api">api</option>
          </Select>
        </div>

        {/* Traceable Event Logs */}
        <div className="space-y-2 max-h-[58vh] overflow-y-auto pr-1">
          {logs.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl">
              No system trace logs recorded matching the current filter.
            </div>
          ) : (
            logs.map((entry) => {
              const badgeCls =
                entry.level === 'ERROR'
                  ? 'bg-rose-600 text-white'
                  : entry.level === 'WARN'
                    ? 'bg-amber-400 text-slate-950'
                    : entry.level === 'AUDIT'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-200 text-slate-800';

              return (
                <div
                  key={entry.id}
                  className="rounded-xl border border-slate-200 bg-white p-2.5 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${badgeCls}`}>
                        {entry.level}
                      </span>
                      <span className="font-mono-tabular font-semibold text-slate-900">
                        {entry.component}
                      </span>
                      {entry.gateCode && (
                        <span className="font-mono-tabular text-[11px] text-slate-600">
                          · {entry.gateCode}
                        </span>
                      )}
                      <span className="font-mono-tabular text-[11px] text-slate-500">
                        · {entry.traceId}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-[11px] text-slate-400 shrink-0">
                      {new Date(entry.createdAt).toLocaleTimeString('en-GB', { hour12: false })}
                    </span>
                  </div>
                  <div className="text-slate-800 leading-snug">{entry.message}</div>
                  {entry.contextJson && (
                    <div className="font-mono-tabular text-[11px] text-slate-500 bg-slate-50 rounded px-2 py-1 break-all">
                      {entry.contextJson}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </DrawerBody>
    </Drawer>
  );
}
