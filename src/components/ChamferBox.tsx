import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export interface ChamferCorners {
  tl?: number; // >0 = diagonal bevel with curved fillets, 0 = smooth rounded corner, -1 = square 0px
  tr?: number;
  br?: number;
  bl?: number;
}

interface ChamferBoxProps {
  corners?: ChamferCorners;
  radius?: number;
  className?: string;
  wrapperClassName?: string;
  borderColor?: string;
  borderWidth?: number;
  shadow?: string;
  style?: CSSProperties;
  children: ReactNode;
}

const SQRT1_2 = Math.SQRT1_2;

function buildFilletedPath(
  w: number,
  h: number,
  corners: ChamferCorners,
  defaultRadius: number
): string {
  const maxDim = Math.max(4, Math.min(w, h) * 0.42);
  const clampR = (c: number | undefined) => {
    if (c === -1) return { mode: 'square' as const, c: 0, r: 0, f: 0 };
    if (c && c > 0) {
      const clampedC = Math.min(c, maxDim);
      const f = Math.min(7, clampedC * 0.36);
      return { mode: 'chamfer' as const, c: clampedC, r: 0, f };
    }
    return { mode: 'round' as const, c: 0, r: Math.min(defaultRadius, maxDim), f: 0 };
  };

  const tl = clampR(corners.tl);
  const tr = clampR(corners.tr);
  const br = clampR(corners.br);
  const bl = clampR(corners.bl);

  const d: string[] = [];

  // Start on top edge after TL corner
  if (tl.mode === 'square') {
    d.push('M 0 0');
  } else if (tl.mode === 'round') {
    d.push(`M ${tl.r} 0`);
  } else {
    d.push(`M ${tl.c + tl.f} 0`);
  }

  // Top edge -> TR corner
  if (tr.mode === 'square') {
    d.push(`L ${w} 0`);
  } else if (tr.mode === 'round') {
    d.push(`L ${w - tr.r} 0`, `Q ${w} 0 ${w} ${tr.r}`);
  } else {
    const diagIn = tr.f * SQRT1_2;
    d.push(
      `L ${w - tr.c - tr.f} 0`,
      `Q ${w - tr.c} 0 ${w - tr.c + diagIn} ${diagIn}`,
      `L ${w - diagIn} ${tr.c - diagIn}`,
      `Q ${w} ${tr.c} ${w} ${tr.c + tr.f}`
    );
  }

  // Right edge -> BR corner
  if (br.mode === 'square') {
    d.push(`L ${w} ${h}`);
  } else if (br.mode === 'round') {
    d.push(`L ${w} ${h - br.r}`, `Q ${w} ${h} ${w - br.r} ${h}`);
  } else {
    const diagIn = br.f * SQRT1_2;
    d.push(
      `L ${w} ${h - br.c - br.f}`,
      `Q ${w} ${h - br.c} ${w - diagIn} ${h - br.c + diagIn}`,
      `L ${w - br.c + diagIn} ${h - diagIn}`,
      `Q ${w - br.c} ${h} ${w - br.c - br.f} ${h}`
    );
  }

  // Bottom edge -> BL corner
  if (bl.mode === 'square') {
    d.push(`L 0 ${h}`);
  } else if (bl.mode === 'round') {
    d.push(`L ${bl.r} ${h}`, `Q 0 ${h} 0 ${h - bl.r}`);
  } else {
    const diagIn = bl.f * SQRT1_2;
    d.push(
      `L ${bl.c + bl.f} ${h}`,
      `Q ${bl.c} ${h} ${bl.c - diagIn} ${h - diagIn}`,
      `L ${diagIn} ${h - bl.c + diagIn}`,
      `Q 0 ${h - bl.c} 0 ${h - bl.c - bl.f}`
    );
  }

  // Left edge -> TL corner
  if (tl.mode === 'square') {
    d.push('L 0 0');
  } else if (tl.mode === 'round') {
    d.push(`L 0 ${tl.r}`, `Q 0 0 ${tl.r} 0`);
  } else {
    const diagIn = tl.f * SQRT1_2;
    d.push(
      `L 0 ${tl.c + tl.f}`,
      `Q 0 ${tl.c} ${diagIn} ${tl.c - diagIn}`,
      `L ${tl.c - diagIn} ${diagIn}`,
      `Q ${tl.c} 0 ${tl.c + tl.f} 0`
    );
  }

  d.push('Z');
  return d.join(' ');
}

export function ChamferBox({
  corners = { tr: 20 },
  radius = 12,
  className = '',
  wrapperClassName = '',
  borderColor = 'rgba(255, 255, 255, 0.78)',
  borderWidth = 2,
  shadow = 'drop-shadow(0 12px 26px rgba(15, 23, 42, 0.13))',
  style,
  children,
}: ChamferBoxProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const svgPath =
    size.w > 0 && size.h > 0 ? buildFilletedPath(size.w, size.h, corners, radius) : '';

  return (
    <div
      className={wrapperClassName}
      style={shadow ? { filter: shadow } : undefined}
    >
      <div
        ref={ref}
        className={`relative ${className}`}
        style={{
          ...style,
          borderRadius: svgPath ? undefined : `${radius}px`,
          clipPath: svgPath ? `path('${svgPath}')` : undefined,
          WebkitClipPath: svgPath ? `path('${svgPath}')` : undefined,
        }}
      >
        {children}
        {svgPath && (
          <svg
            aria-hidden="true"
            width={size.w}
            height={size.h}
            viewBox={`0 0 ${size.w} ${size.h}`}
            className="pointer-events-none absolute inset-0 z-30"
          >
            <path
              d={svgPath}
              fill="none"
              stroke={borderColor}
              strokeWidth={borderWidth}
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>
    </div>
  );
}
