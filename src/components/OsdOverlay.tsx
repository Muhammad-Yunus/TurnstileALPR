import {
  Checkmark16Regular,
  ChevronRight16Regular,
  Crop16Regular,
  Grid16Regular,
  TextAlignLeft16Regular,
} from '@fluentui/react-icons';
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

  return (
    <div className="absolute inset-0 z-10 pointer-events-none">
      {/* Real-time SVG Bounding Box Layer (only rendered when a real detection exists) */}
      {showBboxes && detection && vehicleBbox && plateBbox && (
        <svg
          className="absolute inset-0 w-full h-full"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
        >
          <rect
            x={vehicleBbox.x}
            y={vehicleBbox.y}
            width={vehicleBbox.w}
            height={vehicleBbox.h}
            fill="none"
            stroke="rgba(255,255,255,0.38)"
            strokeWidth="1.5"
            strokeDasharray="6 4"
          />
          <rect
            x={plateBbox.x}
            y={plateBbox.y}
            width={plateBbox.w}
            height={plateBbox.h}
            fill="rgba(56, 189, 248, 0.16)"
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
            left: `${Math.min(54, Math.max(24, plateBbox.x / 10 - 2))}%`,
            top: `${Math.min(78, Math.max(22, (plateBbox.y + plateBbox.h) / 10 + 1.5))}%`,
          }}
        >
          <div className="relative px-3 py-1 bg-slate-950/38 backdrop-blur-md text-white font-mono-tabular text-[12px] tracking-wide shadow-lg whitespace-nowrap">
            <span className="absolute top-0 left-0 w-2 h-2 border-t-2 border-l-2 border-white/85" />
            <span className="absolute bottom-0 left-0 w-2 h-2 border-b-2 border-l-2 border-white/85" />
            <span className="absolute top-0 right-0 w-2 h-2 border-t-2 border-r-2 border-white/85" />
            <span className="absolute bottom-0 right-0 w-2 h-2 border-b-2 border-r-2 border-white/85" />
            [ALPR: {detection.plateNumber} | CONF: {(detection.ocrConfidence * 100).toFixed(1)}%]
          </div>
        </div>
      )}

      {/* Center Frosted-Glass Callout Card */}
      <div className="absolute left-1/2 top-[48%] -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-2.5 pointer-events-auto">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onInspectPlate}
            className="glass-osd-callout rounded-xl px-3.5 py-2 text-white text-xs font-medium flex items-center gap-2 hover:bg-slate-600/55 transition-colors cursor-pointer"
          >
            <span>License Plate</span>
            <ChevronRight16Regular className="opacity-80" />
          </button>

          <button
            type="button"
            onClick={onInspectPlate}
            aria-label="Inspect cropped license plate"
            className="glass-osd-callout rounded-xl w-9 h-9 text-white flex items-center justify-center hover:bg-slate-600/55 transition-colors cursor-pointer"
          >
            <Crop16Regular />
          </button>

          <button
            type="button"
            onClick={onToggleBarrier}
            className={`glass-osd-callout rounded-xl px-3.5 py-2 text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
              isOpen
                ? 'text-emerald-100 border-emerald-300/60'
                : 'text-white hover:bg-slate-600/55'
            }`}
          >
            <span>Gate: {formatGatePill(barrierState)}</span>
            <ChevronRight16Regular className="opacity-80" />
          </button>
        </div>

        {detection && (
          <div className="flex flex-col items-start">
            <div className="glass-osd-callout rounded-t-xl px-3.5 py-1.5 text-[11px] font-medium text-white/95 border-b-0 ml-2">
              ALPR Recognition
            </div>
            <div className="glass-osd-callout glass-chamfer rounded-2xl p-3.5 w-[228px] text-white space-y-2.5">
              <div className="text-xs font-display font-semibold text-white">
                Detected Vehicle
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/18 border border-white/25 text-xs">
                  <Checkmark16Regular className="text-white shrink-0" />
                  <span className="font-mono-tabular truncate">Plate: {detection.plateNumber}</span>
                </div>

                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/18 border border-white/25 text-xs">
                  <Grid16Regular className="text-white shrink-0" />
                  <span className="truncate">Type: {detection.vehicleType}</span>
                </div>

                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/18 border border-white/25 text-xs">
                  <TextAlignLeft16Regular className="text-white shrink-0" />
                  <span className="truncate">Access: {detection.decisionStatus}</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
