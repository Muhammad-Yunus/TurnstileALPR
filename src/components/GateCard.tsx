import { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import {
  ArrowRight16Regular,
  Video24Regular,
  VideoOff24Regular,
  Warning24Filled,
} from '@fluentui/react-icons';
import type { GateWithStream } from '../lib/api';

interface GateCardProps {
  gate: GateWithStream;
  onOpenDashboard: (gateId: number) => void;
}

function formatBarrierLabel(state: string): string {
  switch (state) {
    case 'AUTO_CLOSED':
      return 'Auto-Closed';
    case 'AUTO_OPEN':
      return 'Auto-Open';
    case 'OPEN':
      return 'Open';
    case 'MANUAL_HOLD':
      return 'Manual Hold';
    default:
      return 'Closed';
  }
}

function formatTimeOnly(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

export function GateCard({ gate, onOpenDashboard }: GateCardProps) {
  const isOnline = gate.status === 'ONLINE';
  const isMaintenance = gate.status === 'MAINTENANCE';
  const isOffline = gate.status === 'OFFLINE';
  const streamLive = Boolean(gate.streamTelemetry?.rtspConnected);
  const [imgFailed, setImgFailed] = useState(false);

  const statusClasses = isOnline
    ? 'bg-emerald-600 text-white'
    : isMaintenance
      ? 'bg-amber-400 text-slate-950'
      : 'bg-rose-600 text-white';

  const ocrText =
    isOnline && gate.lastOcrConfidence != null
      ? `${(gate.lastOcrConfidence * 100).toFixed(1)}%`
      : isMaintenance
        ? 'Maintenance'
        : isOffline
          ? 'Offline'
          : 'Awaiting read';

  const sampleStamp = gate.streamTelemetry?.lastSampleAt || gate.lastReadAt || '';
  const previewUrl = streamLive
    ? `/api/streams/${gate.id}/latest.jpg${sampleStamp ? `?t=${encodeURIComponent(sampleStamp)}` : ''}`
    : gate.thumbnailUrl || '';

  useEffect(() => {
    setImgFailed(false);
  }, [previewUrl]);

  return (
    <article className="glass-panel rounded-2xl p-4 flex flex-col justify-between gap-2.5 transition-transform duration-200 hover:-translate-y-0.5">
      {/* Header Row */}
      <div>
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-display font-semibold text-[13.5px] tracking-tight text-slate-950 truncate">
            {gate.code} — {gate.name}
          </h3>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide shrink-0 whitespace-nowrap ${statusClasses}`}
          >
            {gate.status}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-3 text-[12px] text-slate-600 tabular-nums">
          <span>
            Lane: <strong className="font-medium text-slate-800">{gate.laneDirection}</strong>
          </span>
          <span>
            Reads:{' '}
            <strong className="font-medium text-slate-800">
              {gate.readsToday.toLocaleString()}
            </strong>
          </span>
        </div>
      </div>

      {/* Live Stream / Last RustFS Capture Preview */}
      <button
        type="button"
        onClick={() => onOpenDashboard(gate.id)}
        className="relative w-full aspect-[16/7.6] rounded-xl overflow-hidden bg-slate-900 group cursor-pointer focus-visible:outline-2 focus-visible:outline-slate-900"
      >
        {previewUrl && !imgFailed ? (
          <img
            src={previewUrl}
            alt={`${gate.code} ${gate.name} camera feed`}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className={`w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03] ${
              isMaintenance || isOffline ? 'brightness-75 contrast-90' : ''
            }`}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-slate-300 px-3 text-center bg-gradient-to-br from-slate-800 to-slate-950">
            {isOffline ? <VideoOff24Regular /> : <Video24Regular />}
            <span className="font-mono-tabular text-[11px] text-slate-200 truncate max-w-full">
              {streamLive
                ? `LIVE ${gate.streamTelemetry?.fps ?? 0} FPS`
                : gate.streamTelemetry?.lastError
                  ? 'RTSP Disconnected'
                  : 'Connecting RTSP...'}
            </span>
          </div>
        )}

        {isMaintenance && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/35">
            <div className="w-10 h-10 rounded-full bg-slate-950/70 border border-white/40 text-white flex items-center justify-center">
              <Warning24Filled />
            </div>
          </div>
        )}
      </button>

      {/* Telemetry Readout */}
      <div className="space-y-1 text-[12px] text-slate-700 leading-tight py-0.5">
        <div className="flex items-center gap-2 truncate">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
          <span className="text-slate-600">ALPR OCR:</span>
          <span className="font-medium text-slate-900 tabular-nums">{ocrText}</span>
        </div>
        <div className="flex items-center gap-2 truncate">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
          <span className="text-slate-600">Barrier:</span>
          <span className="font-medium text-slate-900">
            {formatBarrierLabel(gate.barrierState)}
          </span>
        </div>
        <div className="flex items-center gap-2 truncate">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
          <span className="text-slate-600 shrink-0">Last Read:</span>
          <span className="font-medium text-slate-900 truncate tabular-nums">
            {gate.lastPlate ? (
              <>
                <span className="font-mono-tabular">{gate.lastPlate}</span>{' '}
                <span className="text-slate-600 font-normal">
                  ({gate.lastVehicleType ? `${gate.lastVehicleType} · ` : ''}
                  {formatTimeOnly(gate.lastReadAt)})
                </span>
              </>
            ) : (
              'No reads yet'
            )}
          </span>
        </div>
      </div>

      {/* Primary Action */}
      <Button
        appearance="secondary"
        onClick={() => onOpenDashboard(gate.id)}
        icon={<ArrowRight16Regular />}
        iconPosition="after"
        className="!w-full !rounded-xl !bg-white/75 hover:!bg-white/95 !border-white/70 !text-slate-900 !font-medium !h-9"
      >
        Open Dashboard
      </Button>
    </article>
  );
}
