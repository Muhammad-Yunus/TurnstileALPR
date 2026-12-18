import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Button,
  Spinner,
  Tooltip,
} from '@fluentui/react-components';
import {
  Add16Regular,
  ArrowLeft16Regular,
  ArrowSwap16Regular,
  Camera20Regular,
  ChevronDown16Regular,
  ChevronLeft16Regular,
  ChevronRight16Regular,
  ChevronUp16Regular,
  Crop20Regular,
  Eye20Regular,
  EyeOff20Regular,
  Grid20Regular,
  History20Regular,
  LockClosed20Regular,
  LockOpen20Regular,
  Options20Regular,
  Search16Regular,
  Video20Filled,
  Warning20Regular,
} from '@fluentui/react-icons';
import { api, type HealthInfo } from '../lib/api';
import { useAlprWebSocket } from '../lib/useWebSocket';
import { ChamferBox } from '../components/ChamferBox';
import { TopBar } from '../components/TopBar';
import { WebRtcPlayer } from '../components/WebRtcPlayer';
import { OsdOverlay } from '../components/OsdOverlay';
import { AddGateModal } from '../components/AddGateModal';
import { RegistrySessionsDrawer } from '../components/RegistrySessionsDrawer';
import { DiagnosticsDrawer } from '../components/DiagnosticsDrawer';
import type {
  BBox,
  DetectionLogRecord,
  GateRecord,
  VehicleTelemetry,
} from '../../shared/types';

function parseBbox(json: string | undefined): BBox | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as BBox;
  } catch {
    return null;
  }
}

function parseTelemetry(json: string | null | undefined): VehicleTelemetry | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as VehicleTelemetry;
  } catch {
    return null;
  }
}

function GlassBarSlider({
  label,
  valueText,
  min,
  max,
  step,
  value,
  onChange,
  onCommit,
}: {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (next: number) => void;
  onCommit: (next: number) => void;
}) {
  const pct = Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  const trackPct = pct * 0.72;
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium text-slate-700">{label}</div>
      <div className="relative h-7 rounded-lg bg-slate-900/12 border border-white/60 overflow-hidden select-none">
        <div
          className="absolute inset-y-0 left-0 bg-white/75 border-r border-slate-900/12 transition-[width] duration-75"
          style={{ width: `${trackPct}%` }}
        />
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 flex items-center gap-[2px] pointer-events-none"
          style={{ left: `clamp(10px, ${trackPct}%, calc(100% - 54px))` }}
        >
          <span className="w-[1.5px] h-2.5 rounded-full bg-slate-700" />
          <span className="w-[1.5px] h-2.5 rounded-full bg-slate-700" />
        </div>
        <span className="relative z-10 h-full px-2.5 flex items-center justify-end text-[11px] font-mono-tabular font-semibold text-slate-900 pointer-events-none">
          {valueText}
        </span>
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          onPointerUp={() => onCommit(value)}
          onKeyUp={() => onCommit(value)}
          className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize z-20"
        />
      </div>
    </div>
  );
}

export function GateDashboard() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const parsedId = Number(id);
  const gateId = Number.isInteger(parsedId) && parsedId > 0 ? parsedId : 0;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [gates, setGates] = useState<GateRecord[]>([]);
  const [gate, setGate] = useState<GateRecord | null>(null);
  const [rtspConnected, setRtspConnected] = useState(false);
  const [measuredFps, setMeasuredFps] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [lastTickTs, setLastTickTs] = useState<string>('');
  const [detections, setDetections] = useState<DetectionLogRecord[]>([]);
  const [selectedDetection, setSelectedDetection] = useState<DetectionLogRecord | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [leftTab, setLeftTab] = useState<'live' | 'logs'>('live');
  const [plateSearch, setPlateSearch] = useState('');
  const [zoomPct, setZoomPct] = useState(100);
  const [osdVisible, setOsdVisible] = useState(true);
  const [showBboxes, setShowBboxes] = useState(true);

  const [triggeringAlpr, setTriggeringAlpr] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [registryOpen, setRegistryOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  const [holdDelay, setHoldDelay] = useState(5.0);
  const [ocrMin, setOcrMin] = useState(0.85);
  const [autoOpenMin, setAutoOpenMin] = useState(0.9);
  const [colorCategory, setColorCategory] = useState('Vehicle Color');

  const loadGateData = useCallback(
    async (isManual = false) => {
      if (!gateId) {
        setGate(null);
        setLoadError('Invalid gate ID in route');
        setLoading(false);
        return;
      }
      if (isManual) setRefreshing(true);
      try {
        const [allGates, gateRes, logs, sysHealth] = await Promise.all([
          api.listGates(),
          api.getGate(gateId),
          api.listDetections({ gateId, limit: 40 }),
          api.getHealth(),
        ]);
        setGates(allGates);
        setGate(gateRes.gate);
        setRtspConnected(gateRes.streamTelemetry.rtspConnected);
        setMeasuredFps(gateRes.streamTelemetry.fps);
        setStreamError(gateRes.streamTelemetry.lastError);
        setLastTickTs(gateRes.streamTelemetry.lastSampleAt || new Date().toISOString());
        setHoldDelay(gateRes.gate.barrierHoldDelay);
        setOcrMin(gateRes.gate.ocrConfidenceMin);
        setAutoOpenMin(gateRes.gate.autoOpenThreshold);
        setDetections(logs);
        setSelectedDetection((prev) =>
          prev && logs.some((l) => l.id === prev.id) ? prev : logs[0] ?? null
        );
        setHealth(sysHealth);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load gate data');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [gateId]
  );

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    setSelectedDetection(null);
    void loadGateData();
  }, [loadGateData]);

  useAlprWebSocket(gateId, (event) => {
    if (event.type === 'detection:new' && event.payload.gateId === gateId) {
      setDetections((prev) => {
        if (prev.some((d) => d.id === event.payload.log.id)) return prev;
        return [event.payload.log, ...prev].slice(0, 50);
      });
      setSelectedDetection(event.payload.log);
      setGate((prev) =>
        prev
          ? {
              ...prev,
              barrierState: event.payload.barrierState,
              lastPlate: event.payload.log.plateNumber,
              lastOcrConfidence: event.payload.log.ocrConfidence,
              lastVehicleType: event.payload.log.vehicleType,
              lastReadAt: event.payload.log.detectedAt,
              readsToday: prev.readsToday + 1,
            }
          : prev
      );
    } else if (event.type === 'gate:barrier' && event.payload.gateId === gateId) {
      setGate((prev) =>
        prev ? { ...prev, barrierState: event.payload.barrierState } : prev
      );
      setStatusBanner(
        `Modbus ${event.payload.modbusAction}: Barrier -> ${event.payload.barrierState}`
      );
    } else if (event.type === 'pipeline:tick' && event.payload.gateId === gateId) {
      setRtspConnected(event.payload.rtspConnected);
      setMeasuredFps(event.payload.fps);
      setStreamError(event.payload.lastError ?? null);
      setLastTickTs(event.payload.timestamp);
    } else if (event.type === 'gate:updated' && event.payload.id === gateId) {
      setGate(event.payload);
    }
  });

  const filteredDetections = useMemo(() => {
    const q = plateSearch.trim().toLowerCase();
    if (!q) return detections;
    return detections.filter(
      (d) =>
        d.plateNumber.toLowerCase().includes(q) ||
        d.vehicleType.toLowerCase().includes(q) ||
        d.decisionStatus.toLowerCase().includes(q)
    );
  }, [detections, plateSearch]);

  const activeDet = selectedDetection ?? detections[0] ?? null;
  const activeTelemetry = parseTelemetry(activeDet?.telemetryJson);
  const activeVehicleBbox = parseBbox(activeDet?.vehicleBboxJson);
  const activePlateBbox = parseBbox(activeDet?.plateBboxJson);

  const handlePersistSlider = async (
    patch: Partial<Pick<GateRecord, 'barrierHoldDelay' | 'ocrConfidenceMin' | 'autoOpenThreshold'>>
  ) => {
    if (!gate) return;
    try {
      const updated = await api.updateGate(gate.id, patch);
      setGate(updated);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Failed to save gate threshold');
      setHoldDelay(gate.barrierHoldDelay);
      setOcrMin(gate.ocrConfidenceMin);
      setAutoOpenMin(gate.autoOpenThreshold);
    }
  };

  const handleTriggerAlpr = async (imageBase64?: string) => {
    if (!gate || triggeringAlpr) return;
    setTriggeringAlpr(true);
    setStatusBanner(null);
    try {
      const res = await api.triggerAlpr(gate.id, imageBase64);
      if (!res.detected || !res.log) {
        setStatusBanner(res.reason || 'No vehicle or legible plate detected in frame');
        return;
      }
      setDetections((prev) => [res.log!, ...prev.filter((d) => d.id !== res.log!.id)]);
      setSelectedDetection(res.log);
      setGate(res.gate);
      setStatusBanner(
        `ALPR ${res.log.plateNumber} (${(res.log.ocrConfidence * 100).toFixed(1)}%) · ${res.log.decisionStatus}`
      );
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'ALPR pipeline failed');
    } finally {
      setTriggeringAlpr(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        void handleTriggerAlpr(reader.result);
      }
    };
    reader.onerror = () => {
      setStatusBanner('Failed to read uploaded image file');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleBarrierCommand = async (
    action: 'OPEN_BARRIER' | 'CLOSE_BARRIER' | 'MANUAL_HOLD'
  ) => {
    if (!gate) return;
    try {
      const res = await api.sendBarrierCommand(gate.id, action);
      if (res.gate) setGate(res.gate);
      setStatusBanner(res.result.message);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Barrier command failed');
    }
  };

  const handleSnapshot = async () => {
    if (!gate) return;
    try {
      const res = await api.captureSnapshot(gate.id);
      setStatusBanner(`Snapshot uploaded to RustFS (${res.fullFrameKey.slice(-26)})`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Snapshot capture failed');
    }
  };

  const handleExportLogs = () => {
    const csvRows = [
      ['ID', 'Gate', 'Plate', 'Vehicle', 'Confidence', 'Decision', 'Modbus', 'DetectedAt'].join(','),
      ...detections.map((d) =>
        [
          d.id,
          gate?.code ?? d.gateId,
          d.plateNumber,
          d.vehicleType,
          d.ocrConfidence.toFixed(3),
          d.decisionStatus,
          d.modbusAction,
          d.detectedAt,
        ].join(',')
      ),
    ];
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `turnstile_${gate?.code.replace(/\s+/g, '_') ?? 'gate'}_logs.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentIdx = gates.findIndex((g) => g.id === gateId);
  const prevGate = currentIdx > 0 ? gates[currentIdx - 1] : gates[gates.length - 1];
  const nextGate = currentIdx >= 0 && currentIdx < gates.length - 1 ? gates[currentIdx + 1] : gates[0];

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white gap-3">
        <Spinner size="medium" />
        <span className="font-display text-sm">Loading live gate OSD stream...</span>
      </div>
    );
  }

  if (!gate) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-950 text-white gap-4 px-6 text-center">
        <div className="font-display font-semibold text-lg">
          {loadError || `Gate #${gateId} not found`}
        </div>
        <div className="flex items-center gap-3">
          {gateId > 0 && (
            <Button appearance="secondary" onClick={() => void loadGateData(true)}>
              Retry
            </Button>
          )}
          <Button appearance="primary" onClick={() => navigate('/')}>
            Return to Gate Directory
          </Button>
        </div>
      </div>
    );
  }

  const latestLiveJpgUrl = `/api/streams/${gate.id}/latest.jpg${
    lastTickTs ? `?t=${encodeURIComponent(lastTickTs)}` : ''
  }`;

  const recognitionRate = activeDet
    ? activeDet.ocrConfidence * 100
    : gate.lastOcrConfidence != null
      ? gate.lastOcrConfidence * 100
      : null;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-950 select-none">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={handleFileUpload}
      />

      {/* Background Live WebRTC / FFmpeg RTSP Camera Feed */}
      <WebRtcPlayer
        gate={gate}
        activeFrameUrl={activeDet?.fullFrameKey || gate.thumbnailUrl || undefined}
        rtspConnected={rtspConnected}
        measuredFps={measuredFps}
        streamError={streamError}
        zoomPct={zoomPct}
      />

      {/* Real-Time ALPR SVG Bounding Boxes + Center Callout */}
      <OsdOverlay
        visible={osdVisible}
        showBboxes={showBboxes}
        detection={activeDet}
        vehicleBbox={activeVehicleBbox}
        plateBbox={activePlateBbox}
        barrierState={gate.barrierState}
        onToggleBarrier={() =>
          void handleBarrierCommand(
            gate.barrierState === 'OPEN' || gate.barrierState === 'AUTO_OPEN'
              ? 'CLOSE_BARRIER'
              : 'OPEN_BARRIER'
          )
        }
        onInspectPlate={() => setLeftTab('live')}
      />

      {/* Top Floating Bar */}
      <TopBar
        mode="dashboard"
        gates={gates}
        health={health}
        recognitionRate={recognitionRate}
        zoomPct={zoomPct}
        onZoomChange={setZoomPct}
        onRefresh={() => void loadGateData(true)}
        onOpenRegistry={() => setRegistryOpen(true)}
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        onExportLogs={handleExportLogs}
        isRefreshing={refreshing}
      />

      {/* Left Floating OSD Panel (Chamfered Tabs + 2 Interlocking Chamfered Cards) */}
      <aside className="fixed left-5 top-[72px] bottom-5 w-[262px] z-20 flex flex-col">
        <div className="flex items-end gap-1.5">
          <ChamferBox
            corners={{ tl: 7, tr: 12, br: 0, bl: 0 }}
            shadow="drop-shadow(0 4px 10px rgba(15,23,42,0.08))"
            borderColor={leftTab === 'live' ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.62)'}
            className={
              leftTab === 'live'
                ? 'glass-surface-strong'
                : 'bg-white/46 backdrop-blur-xl hover:bg-white/65'
            }
          >
            <button
              type="button"
              onClick={() => setLeftTab('live')}
              className={`px-4 py-1.5 text-xs font-medium cursor-pointer ${
                leftTab === 'live' ? 'text-slate-950 font-semibold' : 'text-slate-700'
              }`}
            >
              Live Feed
            </button>
          </ChamferBox>

          <ChamferBox
            corners={{ tl: 7, tr: 12, br: 0, bl: 0 }}
            shadow="drop-shadow(0 4px 10px rgba(15,23,42,0.08))"
            borderColor={leftTab === 'logs' ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.62)'}
            className={
              leftTab === 'logs'
                ? 'glass-surface-strong'
                : 'bg-white/46 backdrop-blur-xl hover:bg-white/65'
            }
          >
            <button
              type="button"
              onClick={() => setLeftTab('logs')}
              className={`px-4 py-1.5 text-xs font-medium cursor-pointer ${
                leftTab === 'logs' ? 'text-slate-950 font-semibold' : 'text-slate-700'
              }`}
            >
              Vehicle Logs
            </button>
          </ChamferBox>
        </div>

        <div className="flex-1 flex flex-col min-h-0 gap-2">
          {/* Card 1: Camera Stream */}
          <ChamferBox
            corners={{ tl: 0, tr: 24, br: 20, bl: 10 }}
            className="glass-surface-strong p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between text-xs font-display font-semibold text-slate-900">
              <span>Camera Stream</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  title="Return to Gate Directory"
                  className="text-[11px] font-normal text-slate-600 hover:text-slate-950 flex items-center cursor-pointer"
                >
                  <ArrowLeft16Regular />
                </button>
                <ChevronUp16Regular className="text-slate-600" />
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <div className="flex-1 flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-white/55 border border-white/75 focus-within:bg-white/80">
                <Search16Regular className="text-slate-500 shrink-0" />
                <input
                  type="text"
                  placeholder="Search plate..."
                  value={plateSearch}
                  onChange={(e) => setPlateSearch(e.target.value)}
                  className="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none"
                />
              </div>
              <Tooltip content="Run ALPR on RTSP ring buffer" relationship="label">
                <button
                  type="button"
                  onClick={() => void handleTriggerAlpr()}
                  aria-label="Run ALPR on RTSP ring buffer"
                  className="w-8 h-8 rounded-lg bg-white/55 hover:bg-white/80 border border-white/75 flex items-center justify-center text-slate-700 cursor-pointer shrink-0"
                >
                  <ArrowSwap16Regular />
                </button>
              </Tooltip>
            </div>

            {/* 2x2 Snapshot & RustFS Crop Grid */}
            <div className="grid grid-cols-2 gap-2">
              <div className="relative aspect-[16/11] rounded-lg overflow-hidden bg-slate-900 border border-white/75 flex items-center justify-center text-[10px] text-slate-400">
                {activeDet?.fullFrameKey ? (
                  <>
                    <img
                      src={activeDet.fullFrameKey}
                      alt="Vehicle ROI vehicle zoom"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover scale-[1.42] object-[62%_65%]"
                    />
                    <span className="absolute right-[20%] bottom-[22%] w-[26%] h-[24%] border-[1.5px] border-sky-400 bg-sky-400/15 rounded-[2px] pointer-events-none" />
                  </>
                ) : (
                  <span>No Capture</span>
                )}
              </div>

              <div className="relative aspect-[16/11] rounded-lg overflow-hidden bg-slate-900 border border-white/75 flex items-center justify-center text-[10px] text-slate-400">
                {rtspConnected ? (
                  <img
                    src={latestLiveJpgUrl}
                    alt="Gate RTSP frame snapshot"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span>RTSP Offline</span>
                )}
              </div>

              <div className="relative aspect-[16/11] rounded-lg overflow-hidden bg-slate-900 border border-white/75 flex items-center justify-center">
                {rtspConnected ? (
                  <img
                    src={latestLiveJpgUrl}
                    alt="RTSP channel overview"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover brightness-75"
                  />
                ) : null}
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="w-7 h-7 rounded-full bg-slate-950/60 text-white flex items-center justify-center border border-white/40">
                    <Video20Filled />
                  </span>
                </div>
              </div>

              <div className="relative aspect-[16/11] rounded-lg overflow-hidden bg-slate-900 border border-white/75 flex items-center justify-center text-[10px] text-slate-400">
                {activeDet?.plateCropKey ? (
                  <img
                    src={activeDet.plateCropKey}
                    alt="Cropped license plate"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span>No Plate ROI</span>
                )}
              </div>
            </div>
          </ChamferBox>

          {/* Card 2: Detections Feed */}
          <ChamferBox
            corners={{ tl: 10, tr: 20, br: 18, bl: 12 }}
            wrapperClassName="flex-1 min-h-0 flex flex-col"
            className="glass-surface-strong p-3.5 flex-1 flex flex-col min-h-0"
          >
            <div className="flex items-center justify-between text-xs font-display font-semibold text-slate-900 mb-2 shrink-0">
              <span>{leftTab === 'live' ? 'Detections' : 'All Vehicle Logs'}</span>
              <ChevronUp16Regular className="text-slate-600" />
            </div>

            <div className="flex-1 overflow-y-auto glass-scrollbar divide-y divide-slate-900/8 pr-0.5">
              {filteredDetections.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-600">
                  No real detections logged for {gate.code} yet.
                </div>
              ) : (
                filteredDetections.map((det) => {
                  const isSelected = activeDet?.id === det.id;
                  const dotColor =
                    det.decisionStatus === 'GRANTED'
                      ? 'bg-emerald-600'
                      : det.decisionStatus === 'REGISTERED'
                        ? 'bg-amber-500'
                        : det.decisionStatus === 'DENIED'
                          ? 'bg-rose-600'
                          : 'bg-slate-700';

                  return (
                    <button
                      key={det.id}
                      type="button"
                      onClick={() => setSelectedDetection(det)}
                      className={`w-full text-left rounded-md px-2 py-2 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                        isSelected ? 'bg-white/55' : 'hover:bg-white/35'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                          <span className="font-mono-tabular font-semibold text-xs text-slate-950 truncate">
                            Plate: {det.plateNumber}
                          </span>
                        </div>
                        <div className="pl-3.5 text-[11px] text-slate-600 truncate">
                          {det.vehicleType} · {(det.ocrConfidence * 100).toFixed(1)}%
                        </div>
                        <div className="pl-3.5 text-[11px] font-medium text-slate-800">
                          Status: {det.decisionStatus}
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1.5 shrink-0 text-[11px] text-slate-600 font-mono-tabular">
                        <span>
                          {new Date(det.detectedAt).toLocaleTimeString('en-GB', {
                            hour12: false,
                          })}
                        </span>
                        <ChevronRight16Regular className="text-slate-500" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </ChamferBox>
        </div>
      </aside>

      {/* Right Floating Telemetry & Calibration Cards (3 Interlocking Chamfered Plates) + Tool Strip */}
      <div className="fixed right-5 top-[72px] bottom-5 z-20 flex items-start gap-2.5">
        <ChamferBox
          corners={{ tl: 8, tr: 8, br: 8, bl: 8 }}
          wrapperClassName="mt-0.5"
          className="glass-surface-strong p-1.5 flex flex-col items-center gap-1.5"
        >
          <Tooltip content="Toggle bounding boxes" relationship="label" positioning="before">
            <button
              type="button"
              onClick={() => setShowBboxes((v) => !v)}
              aria-label="Toggle bounding boxes"
              className={`w-8 h-8 rounded-[7px] flex items-center justify-center cursor-pointer transition-colors ${
                showBboxes
                  ? 'bg-slate-950 text-white'
                  : 'text-slate-700 hover:bg-white/60'
              }`}
            >
              <Crop20Regular />
            </button>
          </Tooltip>

          <Tooltip content="Toggle center ALPR OSD" relationship="label" positioning="before">
            <button
              type="button"
              onClick={() => setOsdVisible((v) => !v)}
              aria-label="Toggle OSD visibility"
              className="w-8 h-8 rounded-[7px] hover:bg-white/60 text-slate-700 flex items-center justify-center cursor-pointer"
            >
              {osdVisible ? <Eye20Regular /> : <EyeOff20Regular />}
            </button>
          </Tooltip>

          <Tooltip content="Back to Gate Directory" relationship="label" positioning="before">
            <button
              type="button"
              onClick={() => navigate('/')}
              aria-label="Back to Gate Directory"
              className="w-8 h-8 rounded-[7px] hover:bg-white/60 text-slate-700 flex items-center justify-center cursor-pointer"
            >
              <Grid20Regular />
            </button>
          </Tooltip>

          <Tooltip content="Vehicle Registry & Sessions" relationship="label" positioning="before">
            <button
              type="button"
              onClick={() => setRegistryOpen(true)}
              aria-label="Open Vehicle Registry"
              className="w-8 h-8 rounded-[7px] hover:bg-white/60 text-slate-700 flex items-center justify-center cursor-pointer"
            >
              <History20Regular />
            </button>
          </Tooltip>

          <Tooltip content="Manual Hold Barrier" relationship="label" positioning="before">
            <button
              type="button"
              onClick={() => void handleBarrierCommand('MANUAL_HOLD')}
              aria-label="Set barrier to manual hold"
              className="w-8 h-8 rounded-[7px] hover:bg-white/60 text-slate-700 flex items-center justify-center cursor-pointer"
            >
              <LockClosed20Regular />
            </button>
          </Tooltip>
        </ChamferBox>

        <aside className="w-[260px] h-full overflow-y-auto glass-scrollbar flex flex-col gap-2">
          {/* Card 1: Vehicle Metrics */}
          <ChamferBox
            corners={{ tl: 8, tr: 24, br: 8, bl: 18 }}
            className="glass-surface-strong p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between text-xs font-display font-semibold text-slate-900">
              <span>Vehicle Metrics</span>
              <ChevronUp16Regular className="text-slate-600" />
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-600">Plate Position</div>
              <div className="grid grid-cols-3 gap-1.5">
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5">
                  <div className="text-[11px] font-mono-tabular font-semibold text-slate-950">
                    {activeTelemetry ? `X ${activeTelemetry.platePosition.x}` : '—'}
                  </div>
                  <div className="text-[10px] text-slate-600">Width</div>
                </div>
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5">
                  <div className="text-[11px] font-mono-tabular font-semibold text-slate-950">
                    {activeTelemetry ? `Y ${activeTelemetry.platePosition.y}` : '—'}
                  </div>
                  <div className="text-[10px] text-slate-600">Height</div>
                </div>
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5">
                  <div className="text-[11px] font-mono-tabular font-semibold text-slate-950">
                    {activeTelemetry ? `Z ${activeTelemetry.platePosition.z}` : '—'}
                  </div>
                  <div className="text-[10px] text-slate-600">Depth</div>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-600">Confidence</div>
              <div className="grid grid-cols-3 gap-1.5">
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5">
                  <div className="text-[10px] text-slate-600">Score</div>
                  <div className="text-[11px] font-mono-tabular font-semibold text-slate-950">
                    {activeDet ? `${(activeDet.ocrConfidence * 100).toFixed(1)}%` : '—'}
                  </div>
                </div>
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5">
                  <div className="text-[10px] text-slate-600">Match</div>
                  <div className="text-[11px] font-mono-tabular font-semibold text-slate-950">
                    {activeTelemetry ? `${activeTelemetry.matchScore}%` : '—'}
                  </div>
                </div>
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5">
                  <div className="text-[10px] text-slate-600">Speed</div>
                  <div className="text-[11px] font-mono-tabular font-semibold text-slate-950">
                    {activeTelemetry ? `${activeTelemetry.speedKmh} km/h` : '—'}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-600">Dimensions</div>
              <div className="grid grid-cols-3 gap-1.5">
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5 text-[11px] font-mono-tabular font-medium text-slate-900">
                  {activeTelemetry ? `L ${activeTelemetry.dimensions.lengthM}m` : '—'}
                </div>
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5 text-[11px] font-mono-tabular font-medium text-slate-900">
                  {activeTelemetry ? `W ${activeTelemetry.dimensions.widthM}m` : '—'}
                </div>
                <div className="rounded-[7px] bg-white/48 border border-white/70 px-2 py-1.5 text-[11px] font-mono-tabular font-medium text-slate-900">
                  {activeTelemetry ? `H ${activeTelemetry.dimensions.heightM}m` : '—'}
                </div>
              </div>
            </div>
          </ChamferBox>

          {/* Card 2: Vehicle Classification */}
          <ChamferBox
            corners={{ tl: 18, tr: 8, br: 8, bl: 18 }}
            className="glass-surface-strong p-3.5 space-y-2"
          >
            <div className="text-xs font-display font-semibold text-slate-900">
              Vehicle Classification
            </div>
            <div className="relative">
              <select
                aria-label="Classification dimension"
                value={colorCategory}
                onChange={(e) => setColorCategory(e.target.value)}
                className="w-full h-8 appearance-none rounded-lg bg-white/55 border border-white/75 px-3 pr-8 text-xs text-slate-900 focus:outline-none focus:bg-white/80 cursor-pointer"
              >
                <option value="Vehicle Color">Vehicle Color</option>
                <option value="Chassis Silhouette">
                  Chassis: {activeDet?.vehicleType ?? 'None'}
                </option>
              </select>
              <ChevronDown16Regular className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-600 pointer-events-none" />
            </div>

            <div className="flex items-center h-8 rounded-lg bg-white/55 border border-white/75 overflow-hidden">
              <div className="flex items-center gap-2 px-2.5 flex-1 min-w-0">
                <span
                  className="w-4 h-4 rounded border border-slate-400/50 shrink-0"
                  style={{ backgroundColor: activeDet?.vehicleColorHex ?? 'transparent' }}
                />
                <span className="font-mono-tabular text-xs font-medium text-slate-900 truncate">
                  {activeDet?.vehicleColorHex ?? '—'}
                </span>
              </div>
              <span className="h-4 w-px bg-slate-900/12 shrink-0" />
              <div className="px-2.5 font-mono-tabular text-xs font-medium text-slate-700 shrink-0">
                {activeTelemetry ? `${activeTelemetry.colorConfidence} %` : '—'}
              </div>
            </div>
          </ChamferBox>

          {/* Card 3: Gate & Access Live Sliders */}
          <ChamferBox
            corners={{ tl: 18, tr: 16, br: 12, bl: 12 }}
            wrapperClassName="flex-1 min-h-0 flex flex-col"
            className="glass-surface-strong p-3.5 space-y-2.5 flex-1"
          >
            <div className="flex items-center justify-between text-xs font-display font-semibold text-slate-900">
              <span>Gate &amp; Access</span>
              <ChevronUp16Regular className="text-slate-600" />
            </div>

            <GlassBarSlider
              label="Barrier Hold Delay"
              valueText={`${holdDelay.toFixed(1)} s`}
              min={1}
              max={15}
              step={0.5}
              value={holdDelay}
              onChange={setHoldDelay}
              onCommit={(v) => void handlePersistSlider({ barrierHoldDelay: v })}
            />

            <GlassBarSlider
              label="OCR Confidence Min"
              valueText={ocrMin.toFixed(3)}
              min={0.5}
              max={0.99}
              step={0.01}
              value={ocrMin}
              onChange={setOcrMin}
              onCommit={(v) => void handlePersistSlider({ ocrConfidenceMin: v })}
            />

            <GlassBarSlider
              label="Auto-Open Threshold"
              valueText={autoOpenMin.toFixed(3)}
              min={0.5}
              max={0.99}
              step={0.01}
              value={autoOpenMin}
              onChange={setAutoOpenMin}
              onCommit={(v) => void handlePersistSlider({ autoOpenThreshold: v })}
            />

            {statusBanner && (
              <div className="rounded-lg bg-slate-900/85 text-white px-3 py-2 text-[11px] leading-snug">
                {statusBanner}
              </div>
            )}
          </ChamferBox>
        </aside>
      </div>

      {/* Bottom Floating Control Dock */}
      <ChamferBox
        corners={{ tl: 8, tr: 8, br: 12, bl: 12 }}
        wrapperClassName="fixed bottom-4 left-1/2 -translate-x-1/2 z-30"
        className="glass-surface-strong px-2 py-1.5 flex items-center gap-1.5"
      >
        <Tooltip content="Upload real image frame for ALPR inference" relationship="label">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Upload image frame for ALPR"
            className="w-8 h-8 rounded-[7px] bg-white/55 hover:bg-white/80 border border-white/70 flex items-center justify-center text-slate-900 cursor-pointer"
          >
            <Add16Regular />
          </button>
        </Tooltip>

        <button
          type="button"
          disabled={triggeringAlpr}
          onClick={() => void handleTriggerAlpr()}
          className="px-3.5 h-8 rounded-[7px] bg-slate-950 hover:bg-slate-800 text-white text-xs font-mono-tabular font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60"
        >
          {triggeringAlpr ? '[SCANNING...]' : '[ALPR]'}
        </button>

        <Tooltip content="Capture live RTSP snapshot to RustFS" relationship="label">
          <button
            type="button"
            onClick={() => void handleSnapshot()}
            aria-label="Capture snapshot"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <Camera20Regular />
          </button>
        </Tooltip>

        <Tooltip content="Open Barrier (Modbus Coil)" relationship="label">
          <button
            type="button"
            onClick={() => void handleBarrierCommand('OPEN_BARRIER')}
            aria-label="Open barrier"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-emerald-700 cursor-pointer"
          >
            <LockOpen20Regular />
          </button>
        </Tooltip>

        <Tooltip content="Close Barrier (Modbus Coil)" relationship="label">
          <button
            type="button"
            onClick={() => void handleBarrierCommand('CLOSE_BARRIER')}
            aria-label="Close barrier"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <LockClosed20Regular />
          </button>
        </Tooltip>

        <Tooltip content="Manual Hold / Security Alert" relationship="label">
          <button
            type="button"
            onClick={() => void handleBarrierCommand('MANUAL_HOLD')}
            aria-label="Manual hold barrier"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-amber-700 cursor-pointer"
          >
            <Warning20Regular />
          </button>
        </Tooltip>

        <Tooltip content="Gate & Modbus Settings" relationship="label">
          <button
            type="button"
            onClick={() => setEditModalOpen(true)}
            aria-label="Gate settings"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <Options20Regular />
          </button>
        </Tooltip>

        <span className="h-4 w-px bg-slate-900/12 mx-0.5" />

        <Tooltip content="Previous gate" relationship="label">
          <button
            type="button"
            onClick={() => prevGate && navigate(`/gates/${prevGate.id}`)}
            aria-label="Previous gate"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <ChevronLeft16Regular />
          </button>
        </Tooltip>

        <Tooltip content="Next gate" relationship="label">
          <button
            type="button"
            onClick={() => nextGate && navigate(`/gates/${nextGate.id}`)}
            aria-label="Next gate"
            className="w-8 h-8 rounded-[7px] bg-white/45 hover:bg-white/75 border border-white/65 flex items-center justify-center text-slate-800 cursor-pointer"
          >
            <ChevronRight16Regular />
          </button>
        </Tooltip>
      </ChamferBox>

      <AddGateModal
        open={editModalOpen}
        initialGate={gate}
        onClose={() => setEditModalOpen(false)}
        onSaved={(updated) => setGate(updated)}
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
