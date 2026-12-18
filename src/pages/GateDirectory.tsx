import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Input, Spinner } from '@fluentui/react-components';
import {
  Add16Regular,
  ArrowClockwise16Regular,
  BranchFork16Regular,
  ChevronLeft16Regular,
  ChevronRight16Regular,
  Grid16Regular,
  Search16Regular,
  TextBulletListLtr16Regular,
} from '@fluentui/react-icons';
import { api, type GateWithStream, type HealthInfo } from '../lib/api';
import { useAlprWebSocket } from '../lib/useWebSocket';
import { TopBar } from '../components/TopBar';
import { GateCard } from '../components/GateCard';
import { AddGateModal } from '../components/AddGateModal';
import { RegistrySessionsDrawer } from '../components/RegistrySessionsDrawer';
import { DiagnosticsDrawer } from '../components/DiagnosticsDrawer';
import type {
  DirectorySummaryStats,
  GateStatus,
  LaneDirection,
  ParkingSessionRecord,
} from '../../shared/types';

const PAGE_SIZE = 6;

export function GateDirectory() {
  const navigate = useNavigate();
  const [gates, setGates] = useState<GateWithStream[]>([]);
  const [summary, setSummary] = useState<DirectorySummaryStats | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [sessions, setSessions] = useState<ParkingSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [sidebarTab, setSidebarTab] = useState<'network' | 'analytics'>('network');
  const [statusFilter, setStatusFilter] = useState<'ALL' | GateStatus>('ALL');
  const [laneFilter, setLaneFilter] = useState<'ALL' | LaneDirection>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [page, setPage] = useState(1);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [registryOpen, setRegistryOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  const loadDirectory = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const [gateList, stats, sysHealth, activeSessions] = await Promise.all([
        api.listGates(),
        api.getSummaryStats(),
        api.getHealth(),
        api.listSessions(),
      ]);
      setGates(gateList);
      setSummary(stats);
      setHealth(sysHealth);
      setSessions(activeSessions);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load gate directory');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useAlprWebSocket(null, (event) => {
    if (event.type === 'gate:updated') {
      setGates((prev) => {
        const exists = prev.some((g) => g.id === event.payload.id);
        if (exists) {
          return prev.map((g) =>
            g.id === event.payload.id ? { ...g, ...event.payload } : g
          );
        }
        return [...prev, event.payload];
      });
    } else if (event.type === 'gate:barrier') {
      setGates((prev) =>
        prev.map((g) =>
          g.id === event.payload.gateId
            ? { ...g, barrierState: event.payload.barrierState }
            : g
        )
      );
    } else if (event.type === 'pipeline:tick') {
      setGates((prev) =>
        prev.map((g) =>
          g.id === event.payload.gateId
            ? {
                ...g,
                streamTelemetry: {
                  gateId: event.payload.gateId,
                  fps: event.payload.fps,
                  queueDepth: event.payload.queueDepth,
                  rtspConnected: event.payload.rtspConnected,
                  lastError: event.payload.lastError ?? null,
                  lastSampleAt: event.payload.timestamp,
                  webrtcSignalingUrl: g.streamTelemetry?.webrtcSignalingUrl ?? '',
                },
              }
            : g
        )
      );
    } else if (event.type === 'detection:new') {
      void api.getSummaryStats().then(setSummary).catch(() => null);
    }
  });

  const filteredGates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return gates.filter((g) => {
      if (statusFilter !== 'ALL' && g.status !== statusFilter) return false;
      if (laneFilter !== 'ALL' && g.laneDirection !== laneFilter) return false;
      if (q) {
        const hay = `${g.code} ${g.name} ${g.laneDirection} ${g.lastPlate ?? ''} ${g.lastVehicleType ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [gates, statusFilter, laneFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredGates.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedGates = useMemo(() => {
    if (viewMode === 'list') return filteredGates;
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredGates.slice(start, start + PAGE_SIZE);
  }, [filteredGates, safePage, viewMode]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, laneFilter, searchQuery]);

  const cycleLaneFilter = () => {
    const order: Array<'ALL' | LaneDirection> = ['ALL', 'IN', 'OUT', 'BI-DIR'];
    const idx = order.indexOf(laneFilter);
    setLaneFilter(order[(idx + 1) % order.length]);
  };

  const activeCount = gates.filter((g) => g.status === 'ONLINE').length;
  const maintenanceCount = gates.filter((g) => g.status === 'MAINTENANCE').length;
  const offlineCount = gates.filter((g) => g.status === 'OFFLINE').length;
  const inParkCount = sessions.filter((s) => s.status === 'IN_PARK').length;
  const invalidExitCount = sessions.filter((s) => s.status === 'INVALID_EXIT').length;

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden flex flex-col">
      {/* Full-bleed Architectural Background Asset */}
      <img
        src="/src/assets/images/canopy_backdrop.jpg"
        alt="Smart ALPR barrier gate canopy backdrop"
        referrerPolicy="no-referrer"
        className="fixed inset-0 w-full h-full object-cover select-none pointer-events-none"
      />
      <div className="fixed inset-0 bg-gradient-to-b from-sky-100/30 via-slate-200/20 to-slate-300/35 pointer-events-none" />

      <TopBar
        mode="directory"
        gates={gates}
        summary={summary}
        health={health}
        onRefresh={() => void loadDirectory(true)}
        onOpenRegistry={() => setRegistryOpen(true)}
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        onOpenAddGate={() => setAddModalOpen(true)}
        isRefreshing={refreshing}
      />

      <main className="relative z-10 flex-1 px-5 pt-2 pb-20 flex flex-col lg:flex-row gap-5 items-stretch max-w-[1600px] w-full mx-auto">
        {/* Left Frosted-Glass Sidebar */}
        <aside className="glass-panel rounded-2xl p-4 w-full lg:w-[258px] shrink-0 flex flex-col gap-5 self-start lg:sticky lg:top-4">
          <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-900/6 border border-white/50">
            <button
              type="button"
              onClick={() => setSidebarTab('network')}
              className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                sidebarTab === 'network'
                  ? 'bg-white text-slate-950 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Gate Network
            </button>
            <button
              type="button"
              onClick={() => setSidebarTab('analytics')}
              className={`py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                sidebarTab === 'analytics'
                  ? 'bg-white text-slate-950 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Analytics
            </button>
          </div>

          {sidebarTab === 'network' ? (
            <>
              <div className="space-y-1">
                <div className="text-xs font-display font-semibold text-slate-900 px-1 mb-2">
                  Gate Status
                </div>
                {(
                  [
                    { key: 'ALL', label: 'All Gates', count: gates.length },
                    { key: 'ONLINE', label: 'Active', count: activeCount },
                    { key: 'MAINTENANCE', label: 'Maintenance', count: maintenanceCount },
                    { key: 'OFFLINE', label: 'Offline', count: offlineCount },
                  ] as const
                ).map((item) => {
                  const selected = statusFilter === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setStatusFilter(item.key)}
                      className={`w-full flex items-center justify-between px-3 py-1.5 rounded-xl text-[13px] transition-colors cursor-pointer ${
                        selected
                          ? 'bg-white/80 text-slate-950 font-semibold shadow-xs'
                          : 'text-slate-700 hover:bg-white/45'
                      }`}
                    >
                      <span>{item.label}</span>
                      <span className="font-mono-tabular text-xs text-slate-600">{item.count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-display font-semibold text-slate-900 px-1">
                  Search
                </div>
                <Input
                  value={searchQuery}
                  onChange={(_, data) => setSearchQuery(data.value)}
                  placeholder="Search gate, location, ID..."
                  contentBefore={<Search16Regular className="text-slate-500" />}
                  className="!w-full !rounded-xl !bg-white/80"
                />
              </div>

              <div className="space-y-3 pt-1">
                <div className="text-xs font-display font-semibold text-slate-900 px-1">
                  Quick Stats
                </div>

                <div className="space-y-3 px-1">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-700">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                      <span>Total Reads Today</span>
                    </div>
                    <div className="mt-0.5 pl-3">
                      <div className="font-display font-semibold text-sm text-slate-950 tabular-nums">
                        {(summary?.totalReadsToday ?? 0).toLocaleString()} vehicles
                      </div>
                      <div className="text-[11px] text-slate-600 tabular-nums">
                        Avg:{' '}
                        {summary && summary.avgOcrConfidence > 0
                          ? `${(summary.avgOcrConfidence * 100).toFixed(1)}% OCR`
                          : '—'}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-700">
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-500 shrink-0" />
                      <span>Avg. Process Time</span>
                    </div>
                    <div className="mt-0.5 pl-3">
                      <div className="font-display font-semibold text-sm text-slate-950 tabular-nums">
                        {summary?.avgProcessTimeMs ?? 0} ms
                      </div>
                      <div className="text-[11px] text-slate-600">End-to-end ALPR latency</div>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-700">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                      <span>Active Alarms</span>
                    </div>
                    <div className="mt-0.5 pl-3">
                      <div className="font-display font-semibold text-sm text-slate-950 tabular-nums">
                        {summary?.activeAlarms ?? 0} pending
                      </div>
                      <div className="text-[11px] text-slate-600">Denied / invalid exits</div>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-700">
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-600 shrink-0" />
                      <span>Online Gate Ratio</span>
                    </div>
                    <div className="mt-0.5 pl-3">
                      <div className="font-display font-semibold text-sm text-slate-950 tabular-nums">
                        {(summary?.systemUptimePct ?? 0).toFixed(2)}%
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {activeCount} of {gates.length} gates online
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-4 px-1">
              <div className="text-xs font-display font-semibold text-slate-900">
                Facility Throughput
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="rounded-xl bg-white/65 border border-white/80 p-3">
                  <div className="text-slate-600">Active Parked Vehicles</div>
                  <div className="font-display font-semibold text-lg text-slate-950 tabular-nums mt-0.5">
                    {inParkCount} IN_PARK
                  </div>
                </div>

                <div className="rounded-xl bg-white/65 border border-white/80 p-3">
                  <div className="text-slate-600">Invalid Exit Flags</div>
                  <div className="font-display font-semibold text-lg text-rose-700 tabular-nums mt-0.5">
                    {invalidExitCount} Alerts
                  </div>
                </div>

                <div className="rounded-xl bg-white/65 border border-white/80 p-3 space-y-1.5">
                  <div className="text-slate-700 font-medium">Lane Distribution</div>
                  {(['IN', 'OUT', 'BI-DIR'] as const).map((dir) => {
                    const count = gates.filter((g) => g.laneDirection === dir).length;
                    const reads = gates
                      .filter((g) => g.laneDirection === dir)
                      .reduce((acc, g) => acc + g.readsToday, 0);
                    return (
                      <div key={dir} className="flex justify-between text-slate-600 tabular-nums">
                        <span>
                          {dir} ({count})
                        </span>
                        <span className="font-medium text-slate-900">
                          {reads.toLocaleString()}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* Main Connected Gates Grid */}
        <section className="flex-1 min-w-0">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <h1 className="font-display font-semibold text-[21px] tracking-tight text-slate-950 drop-shadow-xs">
                Connected Gates
              </h1>
              {laneFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setLaneFilter('ALL')}
                  className="px-2.5 py-1 rounded-lg bg-white/75 text-xs font-medium text-slate-800 border border-white/80 cursor-pointer"
                >
                  Lane: {laneFilter} ×
                </button>
              )}
            </div>
          </div>

          {loadError && (
            <div className="mb-3 rounded-xl bg-rose-50/90 border border-rose-200 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-rose-900">
              <span>{loadError}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void loadDirectory(true)}
                  className="px-2.5 py-1 rounded-lg bg-rose-700 text-white font-medium cursor-pointer"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setLoadError(null)}
                  className="text-rose-700 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <div className="glass-panel rounded-2xl p-12 flex items-center justify-center gap-3">
              <Spinner size="small" />
              <span className="text-sm text-slate-700">Loading gate configuration from database...</span>
            </div>
          ) : gates.length === 0 ? (
            <div className="glass-panel-strong rounded-2xl p-10 text-center space-y-3 max-w-xl">
              <div className="font-display font-semibold text-lg text-slate-950">
                No barrier gates configured
              </div>
              <p className="text-xs text-slate-700 leading-relaxed">
                Add a barrier gate node with its RTSP camera stream, optional WebRTC WHEP endpoint,
                and Modbus TCP controller settings to begin real-time ALPR ingestion.
              </p>
              <Button
                appearance="primary"
                icon={<Add16Regular />}
                onClick={() => setAddModalOpen(true)}
              >
                Add First Gate
              </Button>
            </div>
          ) : pagedGates.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center space-y-3">
              <div className="font-display font-semibold text-base text-slate-900">
                No gates match the active filters
              </div>
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('ALL');
                  setLaneFilter('ALL');
                  setSearchQuery('');
                }}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-medium cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {pagedGates.map((gate) => (
                <GateCard
                  key={gate.id}
                  gate={gate}
                  onOpenDashboard={(id) => navigate(`/gates/${id}`)}
                />
              ))}
            </div>
          ) : (
            <div className="glass-panel rounded-2xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-white/60 text-slate-600 border-b border-slate-900/10">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Gate</th>
                    <th className="py-3 px-3 font-semibold">Lane</th>
                    <th className="py-3 px-3 font-semibold">Status</th>
                    <th className="py-3 px-3 font-semibold">Barrier</th>
                    <th className="py-3 px-3 font-semibold">OCR</th>
                    <th className="py-3 px-3 font-semibold">Last Read</th>
                    <th className="py-3 px-4 font-semibold text-right">Reads</th>
                    <th className="py-3 px-4 font-semibold text-right">Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/8">
                  {pagedGates.map((gate) => (
                    <tr key={gate.id} className="hover:bg-white/45 transition-colors">
                      <td className="py-2.5 px-4 font-display font-semibold text-slate-950">
                        {gate.code} — {gate.name}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular">{gate.laneDirection}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            gate.status === 'ONLINE'
                              ? 'bg-emerald-600 text-white'
                              : gate.status === 'MAINTENANCE'
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-rose-600 text-white'
                          }`}
                        >
                          {gate.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">{gate.barrierState}</td>
                      <td className="py-2.5 px-3 font-mono-tabular">
                        {gate.lastOcrConfidence != null
                          ? `${(gate.lastOcrConfidence * 100).toFixed(1)}%`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono-tabular text-slate-700">
                        {gate.lastPlate ?? '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular">
                        {gate.readsToday.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => navigate(`/gates/${gate.id}`)}
                          className="px-3 py-1 rounded-lg bg-slate-900 text-white font-medium cursor-pointer"
                        >
                          Open →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {/* Bottom Floating Control Dock */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 glass-panel-strong rounded-2xl px-2.5 py-1.5 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setAddModalOpen(true)}
          aria-label="Add gate"
          className="w-8 h-8 rounded-xl bg-white/80 hover:bg-white flex items-center justify-center text-slate-800 cursor-pointer"
        >
          <Add16Regular />
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('ALL');
            setLaneFilter('ALL');
          }}
          className="px-3 h-8 rounded-xl bg-slate-950 text-white text-xs font-mono-tabular font-medium cursor-pointer whitespace-nowrap"
        >
          [Gates: {filteredGates.length}]
        </button>

        <button
          type="button"
          onClick={() => setViewMode('list')}
          aria-label="List view"
          className={`w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer ${
            viewMode === 'list' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600 hover:bg-white/60'
          }`}
        >
          <TextBulletListLtr16Regular />
        </button>

        <button
          type="button"
          onClick={() => setViewMode('grid')}
          aria-label="Grid view"
          className={`w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer ${
            viewMode === 'grid' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600 hover:bg-white/60'
          }`}
        >
          <Grid16Regular />
        </button>

        <button
          type="button"
          onClick={cycleLaneFilter}
          title={`Filter lane direction (${laneFilter})`}
          aria-label="Cycle lane direction filter"
          className={`w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer ${
            laneFilter !== 'ALL' ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600 hover:bg-white/60'
          }`}
        >
          <BranchFork16Regular />
        </button>

        <button
          type="button"
          onClick={() => void loadDirectory(true)}
          aria-label="Refresh gate directory"
          className="w-8 h-8 rounded-xl hover:bg-white/60 flex items-center justify-center text-slate-700 cursor-pointer"
        >
          <ArrowClockwise16Regular className={refreshing ? 'animate-spin' : ''} />
        </button>

        <span className="h-4 w-px bg-slate-900/12 mx-0.5" />

        <div className="flex items-center gap-1 px-1 text-xs text-slate-700 font-mono-tabular">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            aria-label="Previous page"
            className="w-7 h-7 rounded-lg hover:bg-white/70 disabled:opacity-40 flex items-center justify-center cursor-pointer"
          >
            <ChevronLeft16Regular />
          </button>
          <span className="px-1 whitespace-nowrap">
            {safePage} of {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            aria-label="Next page"
            className="w-7 h-7 rounded-lg hover:bg-white/70 disabled:opacity-40 flex items-center justify-center cursor-pointer"
          >
            <ChevronRight16Regular />
          </button>
        </div>
      </div>

      <AddGateModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onSaved={() => void loadDirectory(true)}
      />

      <RegistrySessionsDrawer
        open={registryOpen}
        gates={gates}
        onClose={() => setRegistryOpen(false)}
      />

      <DiagnosticsDrawer
        open={diagnosticsOpen}
        gates={gates}
        onClose={() => setDiagnosticsOpen(false)}
      />
    </div>
  );
}
