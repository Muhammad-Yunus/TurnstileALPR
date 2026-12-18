import {
  Checkmark16Regular,
  ChevronRight16Regular,
  Crop16Regular,
  Grid16Regular,
  TextAlignLeft16Regular,
} from '@fluentui/react-icons';
import { ChamferBox } from './ChamferBox';
import type { BarrierState, BBox, DetectionLogRecord } from '../../shared/types';

interface OsdOverlayProps {
  visible: boolean;
  showBboxes: boolean;
  detection: DetectionLogRecord | null;
  vehicleBbox: BBox | null;
  plateBbox: BBox | null;
  barrierState: BarrierState;
  onToggleBarrier: () => void;
  onInspectPlate: () => void;
}

function formatGatePill(state: BarrierState): string {
  switch (state) {
    case 'OPEN':
    case 'AUTO_OPEN':
      return 'OPEN';
    case 'MANUAL_HOLD':
      return 'MANUAL HOLD';
    default:
      return 'CLOSED';
  }
}

export function OsdOverlay({
  visible,
  showBboxes,
  detection,
  vehicleBbox,
  plateBbox,
  barrierState,
  onToggleBarrier,
  onInspectPlate,
}: OsdOverlayProps) {
  if (!visible) return null;

  const isOpen = barrierState === 'OPEN' || barrierState === 'AUTO_OPEN';
  const vx = vehicleBbox?.x ?? 0;
  const vy = vehicleBbox?.y ?? 0;
  const vw = vehicleBbox?.w ?? 0;
  const vh = vehicleBbox?.h ?? 0;
  const cLen = Math.min(28, Math.max(14, Math.min(vw, vh) * 0.08));

  return (
    <div className="absolute inset-0 z-10 pointer-events-none">
      {/* Real-time SVG Bounding Box Layer (subtle vehicle corner brackets + cyan plate box) */}
      {showBboxes && detection && vehicleBbox && plateBbox && (
        <svg
          className="absolute inset-0 w-full h-full"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
        >
          {/* Vehicle ROI corner brackets */}
          <path
            d={`M ${vx} ${vy + cLen} V ${vy} H ${vx + cLen}
                M ${vx + vw - cLen} ${vy} H ${vx + vw} V ${vy + cLen}
                M ${vx} ${vy + vh - cLen} V ${vy + vh} H ${vx + cLen}
                M ${vx + vw - cLen} ${vy + vh} H ${vx + vw} V ${vy + vh - cLen}`}
            fill="none"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="1.6"
          />
          <rect
            x={plateBbox.x}
            y={plateBbox.y}
            width={plateBbox.w}
            height={plateBbox.h}
            fill="rgba(56, 189, 248, 0.14)"
            stroke="#38BDF8"
            strokeWidth="2.5"
            rx="2"
          />
        </svg>
      )}

      {/* Floating [ALPR: PLATE | CONF: XX.X%] Bracket Tag */}
      {showBboxes && detection && plateBbox && (
        <div
          className="absolute pointer-events-auto transition-all duration-300"
          style={{
            left: `${Math.min(54, Math.max(24, plateBbox.x / 10 - 2.5))}%`,
            top: `${Math.min(78, Math.max(22, (plateBbox.y + plateBbox.h) / 10 + 1.2))}%`,
          }}
        >
          <div className="relative px-3 py-1 bg-slate-900/32 backdrop-blur-md text-white font-mono-tabular text-[12px] tracking-[0.04em] shadow-md whitespace-nowrap drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]">
            <span className="absolute top-0 left-0 w-2 h-2 border-t-2 border-l-2 border-white/90" />
            <span className="absolute bottom-0 left-0 w-2 h-2 border-b-2 border-l-2 border-white/90" />
            <span className="absolute top-0 right-0 w-2 h-2 border-t-2 border-r-2 border-white/90" />
            <span className="absolute bottom-0 right-0 w-2 h-2 border-b-2 border-r-2 border-white/90" />
            [ALPR: {detection.plateNumber} | CONF: {(detection.ocrConfidence * 100).toFixed(1)}%]
          </div>
        </div>
      )}

      {/* Center Frosted-Glass Callout Card */}
      <div className="absolute left-1/2 top-[46%] -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-3 pointer-events-auto">
        <div className="flex items-center gap-2">
          <ChamferBox
            corners={{ tl: 0, tr: 0, br: 0, bl: 0 }}
            radius={10}
            borderColor="rgba(255,255,255,0.62)"
            shadow="drop-shadow(0 8px 20px rgba(15,23,42,0.22))"
            className="glass-surface-pill"
          >
            <button
              type="button"
              onClick={onInspectPlate}
              className="px-4 py-2 text-white text-xs font-medium flex items-center gap-2 hover:bg-white/10 transition-colors cursor-pointer drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
            >
              <span>License Plate</span>
              <ChevronRight16Regular className="opacity-85" />
            </button>
          </ChamferBox>

          <ChamferBox
            corners={{ tl: 0, tr: 0, br: 0, bl: 0 }}
            radius={9}
            borderColor="rgba(255,255,255,0.62)"
            shadow="drop-shadow(0 8px 20px rgba(15,23,42,0.22))"
            className="glass-surface-pill"
          >
            <button
              type="button"
              onClick={onInspectPlate}
              aria-label="Inspect cropped license plate"
              className="w-9 h-9 text-white flex items-center justify-center hover:bg-white/10 transition-colors cursor-pointer drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
            >
              <Crop16Regular />
            </button>
          </ChamferBox>

          <ChamferBox
            corners={{ tl: 0, tr: 0, br: 0, bl: 0 }}
            radius={10}
            borderColor={isOpen ? 'rgba(110,231,183,0.72)' : 'rgba(255,255,255,0.62)'}
            shadow="drop-shadow(0 8px 20px rgba(15,23,42,0.22))"
            className="glass-surface-pill"
          >
            <button
              type="button"
              onClick={onToggleBarrier}
              className={`px-4 py-2 text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)] ${
                isOpen ? 'text-emerald-100' : 'text-white hover:bg-white/10'
              }`}
            >
              <span>Gate: {formatGatePill(barrierState)}</span>
              <ChevronRight16Regular className="opacity-85" />
            </button>
          </ChamferBox>
        </div>

        {detection && (
          <div className="flex flex-col items-start">
            <ChamferBox
              corners={{ tl: 0, tr: 18, br: -1, bl: -1 }}
              radius={10}
              borderColor="rgba(255,255,255,0.58)"
              shadow="drop-shadow(0 6px 14px rgba(0,0,0,0.18))"
              className="glass-surface-pill w-[170px] px-3.5 py-1.5 text-[11px] font-medium text-white/95 drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]"
            >
              ALPR Recognition
            </ChamferBox>
            <ChamferBox
              corners={{ tl: -1, tr: 24, br: 0, bl: 0 }}
              radius={14}
              borderColor="rgba(255,255,255,0.52)"
              shadow="drop-shadow(0 18px 34px rgba(0,0,0,0.34))"
              className="glass-surface-smoked p-4 w-[228px] text-white space-y-3"
            >
              <div className="text-xs font-display font-semibold text-white tracking-tight">
                Detected Vehicle
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-white/16 border border-white/30 text-xs">
                  <Checkmark16Regular className="text-white shrink-0" />
                  <span className="font-mono-tabular truncate">Plate: {detection.plateNumber}</span>
                </div>

                <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-white/16 border border-white/30 text-xs">
                  <Grid16Regular className="text-white shrink-0" />
                  <span className="truncate">Type: {detection.vehicleType}</span>
                </div>

                <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-white/16 border border-white/30 text-xs">
                  <TextAlignLeft16Regular className="text-white shrink-0" />
                  <span className="truncate">Access: {detection.decisionStatus}</span>
                </div>
              </div>
            </ChamferBox>
          </div>
        )}
      </div>
    </div>
  );
}
