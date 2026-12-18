import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Tooltip,
} from '@fluentui/react-components';
import {
  Add20Regular,
  Add16Regular,
  ArrowClockwise20Regular,
  ChevronDown16Regular,
  CloudArrowUp20Regular,
  CloudCheckmark20Regular,
  History20Regular,
  Person20Regular,
  Subtract16Regular,
  Video20Filled,
} from '@fluentui/react-icons';
import { ChamferBox } from './ChamferBox';
import type { DirectorySummaryStats, GateRecord } from '../../shared/types';
import type { HealthInfo } from '../lib/api';

interface TopBarProps {
  mode: 'directory' | 'dashboard';
  gates: GateRecord[];
  summary?: DirectorySummaryStats | null;
  health?: HealthInfo | null;
  recognitionRate?: number | null;
  zoomPct?: number;
  onZoomChange?: (nextZoom: number) => void;
  onRefresh: () => void;
  onOpenRegistry: () => void;
  onOpenDiagnostics?: () => void;
  onOpenAddGate?: () => void;
  onExportLogs?: () => void;
  isRefreshing?: boolean;
}

export function TopBar({
  mode,
  gates,
  summary,
  health,
  recognitionRate = null,
  zoomPct = 100,
  onZoomChange,
  onRefresh,
  onOpenRegistry,
  onOpenDiagnostics,
  onOpenAddGate,
  onExportLogs,
  isRefreshing,
}: TopBarProps) {
  const navigate = useNavigate();
  const [healthOpen, setHealthOpen] = useState(false);

  return (
    <header className="relative z-30 flex items-center justify-between gap-4 px-5 pt-4 pb-2">
      {/* Left Floating Brand Switcher */}
      <ChamferBox
        corners={{ tl: 6, tr: 6, br: 14, bl: 6 }}
        wrapperClassName="shrink-0"
        className="glass-surface-strong px-3 py-2 flex items-center gap-3"
      >
        <button
          type="button"
          onClick={() => navigate('/')}
          className="flex items-center gap-2.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-slate-900 rounded-md"
        >
          <span className="w-8 h-8 rounded-lg bg-slate-950 text-white flex items-center justify-center shadow-sm shrink-0">
            <Video20Filled />
          </span>
          <span className="font-display font-semibold text-[15px] tracking-tight text-slate-900 whitespace-nowrap">
            Turnstile ALPR
          </span>
        </button>

        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <button
              type="button"
              aria-label="Switch gate or view"
              className="w-6 h-6 rounded-md hover:bg-slate-900/5 flex items-center justify-center text-slate-600 cursor-pointer"
            >
              <ChevronDown16Regular />
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => navigate('/')}>Gate Directory Overview</MenuItem>
              <MenuItem onClick={onOpenRegistry}>Vehicle Registry &amp; Sessions</MenuItem>
              {onOpenDiagnostics && (
                <MenuItem onClick={onOpenDiagnostics}>Pipeline Diagnostics &amp; Logs</MenuItem>
              )}
              {gates.map((g) => (
                <MenuItem key={g.id} onClick={() => navigate(`/gates/${g.id}`)}>
                  {g.code} — {g.name}
                </MenuItem>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
      </ChamferBox>

      {/* Center Floating Telemetry / Directory Pill */}
      {mode === 'directory' ? (
        <ChamferBox
          corners={{ tl: 6, tr: 6, br: 14, bl: 14 }}
          wrapperClassName="hidden lg:block"
          className="glass-surface-strong px-5 py-2.5 flex items-center gap-2 text-[13px] text-slate-700 whitespace-nowrap"
        >
          <span className="font-medium text-slate-900">Gate Directory</span>
          <span className="text-slate-400">•</span>
          <span className="font-semibold text-slate-900 tabular-nums">
            {summary?.totalGates ?? gates.length} Gates Connected
          </span>
          <span className="text-slate-500 tabular-nums">
            ({summary?.activeGates ?? 0} Active · {summary?.maintenanceGates ?? 0} Maintenance ·{' '}
            {summary?.offlineGates ?? 0} Offline)
          </span>
        </ChamferBox>
      ) : (
        <ChamferBox
          corners={{ tl: 6, tr: 6, br: 14, bl: 14 }}
          wrapperClassName="hidden md:block"
          className="glass-surface-strong px-4 py-1.5 flex items-center gap-3 text-[13px] text-slate-700 whitespace-nowrap"
        >
          <span className="text-slate-600">
            Recognition Rate:{' '}
            <strong className="text-slate-950 font-mono-tabular">
              {recognitionRate != null ? `${recognitionRate.toFixed(1)}%` : '—'}
            </strong>
          </span>
          <span className="h-4 w-px bg-slate-900/12" />
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Zoom out stream"
              onClick={() => onZoomChange?.(Math.max(75, zoomPct - 10))}
              className="w-7 h-7 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-700 cursor-pointer"
            >
              <Subtract16Regular />
            </button>
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <button
                  type="button"
                  aria-label="Zoom presets"
                  className="px-2 h-7 rounded-lg bg-white/50 hover:bg-white/75 border border-white/65 text-xs font-mono-tabular text-slate-900 min-w-[64px] inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                >
                  <span>{zoomPct}%</span>
                  <ChevronDown16Regular className="w-3.5 h-3.5 text-slate-500" />
                </button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {[75, 100, 125, 150].map((preset) => (
                    <MenuItem key={preset} onClick={() => onZoomChange?.(preset)}>
                      {preset}%
                    </MenuItem>
                  ))}
                </MenuList>
              </MenuPopover>
            </Menu>
            <button
              type="button"
              aria-label="Zoom in stream"
              onClick={() => onZoomChange?.(Math.min(150, zoomPct + 10))}
              className="w-7 h-7 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-700 cursor-pointer"
            >
              <Add16Regular />
            </button>
          </div>
        </ChamferBox>
      )}

      {/* Right Floating Utility Cluster */}
      <ChamferBox
        corners={{ tl: 6, tr: 6, br: 12, bl: 12 }}
        wrapperClassName="shrink-0"
        className="glass-surface-strong px-2 py-1.5 flex items-center gap-1.5"
      >
        <Tooltip content="Refresh telemetry" relationship="label">
          <button
            type="button"
            onClick={onRefresh}
            aria-label="Refresh telemetry"
            className="w-8 h-8 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <ArrowClockwise20Regular className={isRefreshing ? 'animate-spin' : ''} />
          </button>
        </Tooltip>

        <Tooltip content="Vehicle Registry &amp; Parking Sessions" relationship="label">
          <button
            type="button"
            onClick={onOpenRegistry}
            aria-label="Vehicle Registry and Sessions"
            className="w-8 h-8 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <History20Regular />
          </button>
        </Tooltip>

        <Tooltip content="Operator Console" relationship="label">
          <button
            type="button"
            onClick={onOpenRegistry}
            aria-label="Operator Registry"
            className="w-8 h-8 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <Person20Regular />
          </button>
        </Tooltip>

        {mode === 'directory' ? (
          <Button
            appearance="secondary"
            size="small"
            icon={<Add20Regular />}
            onClick={onOpenAddGate}
            className="!h-8 !rounded-lg !bg-white/55 hover:!bg-white/80 !border-white/75 !text-slate-900 !font-medium whitespace-nowrap"
          >
            Add Gate
          </Button>
        ) : (
          <button
            type="button"
            onClick={onExportLogs}
            className="h-8 px-3 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 text-slate-900 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <span>Export</span>
            <CloudArrowUp20Regular className="w-4 h-4 text-slate-700" />
          </button>
        )}

        <Popover open={healthOpen} onOpenChange={(_, data) => setHealthOpen(data.open)}>
          <PopoverTrigger disableButtonEnhancement>
            <button
              type="button"
              aria-label="System storage and database status"
              className="w-8 h-8 rounded-lg bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
            >
              <CloudCheckmark20Regular />
            </button>
          </PopoverTrigger>
          <PopoverSurface className="!rounded-2xl !p-3.5 !min-w-[275px]">
            <div className="space-y-2 text-xs">
              <div className="font-display font-semibold text-slate-900 text-sm">
                Infrastructure Status
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Active DB Engine</span>
                <span className="font-mono-tabular font-semibold text-slate-900 uppercase">
                  {health?.dialect ?? '—'}
                </span>
              </div>
              {health?.dbConnection?.host && (
                <div className="flex justify-between text-slate-600">
                  <span>DB Endpoint</span>
                  <span className="font-mono-tabular text-slate-800">
                    {health.dbConnection.host}:{health.dbConnection.port}
                  </span>
                </div>
              )}
              {health?.dbConnection?.pgError && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-2 py-1 text-[11px] text-amber-900">
                  Postgres fallback: {health.dbConnection.pgError}
                </div>
              )}
              <div className="flex justify-between text-slate-600">
                <span>ALPR Engine</span>
                <span className="font-mono-tabular text-slate-900">
                  {health?.alprMode ?? '—'}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>RustFS Object Store</span>
                <span
                  className={`font-medium ${
                    health?.rustfsS3Connected ? 'text-emerald-700' : 'text-slate-700'
                  }`}
                >
                  {health?.rustfsS3Connected ? 'S3 Connected' : 'Local S3 Mirror'}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Bucket</span>
                <span className="font-mono-tabular text-slate-800 truncate max-w-[150px]">
                  {health?.rustfsBucket ?? '—'}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>WebRTC Signaling</span>
                <span className="font-mono-tabular text-slate-800 truncate max-w-[150px]">
                  {health?.webrtcSignalingUrl || 'Not configured'}
                </span>
              </div>
              {health?.circuitBreakerState && (
                <div className="flex justify-between text-slate-600">
                  <span>Inference Breaker</span>
                  <span className="font-mono-tabular text-slate-900">
                    {health.circuitBreakerState}
                  </span>
                </div>
              )}
              {onOpenDiagnostics && (
                <Button
                  appearance="secondary"
                  size="small"
                  className="!w-full !mt-1 !rounded-xl"
                  onClick={() => {
                    setHealthOpen(false);
                    onOpenDiagnostics();
                  }}
                >
                  Open Pipeline Diagnostics
                </Button>
              )}
            </div>
          </PopoverSurface>
        </Popover>
      </ChamferBox>
    </header>
  );
}
