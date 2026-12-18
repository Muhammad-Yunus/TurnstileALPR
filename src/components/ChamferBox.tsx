import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export interface ChamferCorners {
  tl?: number;
  tr?: number;
  br?: number;
  bl?: number;
}

interface ChamferBoxProps {
  corners?: ChamferCorners;
  className?: string;
  wrapperClassName?: string;
  borderColor?: string;
  borderWidth?: number;
  shadow?: string;
  style?: CSSProperties;
  children: ReactNode;
}

function buildCssClipPath({ tl = 0, tr = 0, br = 0, bl = 0 }: ChamferCorners): string {
  const pts: string[] = [];
  if (tl > 0) {
    pts.push(`0px ${tl}px`, `${tl}px 0px`);
  } else {
    pts.push('0px 0px');
  }
  if (tr > 0) {
    pts.push(`calc(100% - ${tr}px) 0px`, `100% ${tr}px`);
  } else {
    pts.push('100% 0px');
  }
  if (br > 0) {
    pts.push(`100% calc(100% - ${br}px)`, `calc(100% - ${br}px) 100%`);
  } else {
    pts.push('100% 100%');
  }
  if (bl > 0) {
    pts.push(`${bl}px 100%`, `0px calc(100% - ${bl}px)`);
  } else {
    pts.push('0px 100%');
  }
  return `polygon(${pts.join(', ')})`;
}

function buildSvgPoints(w: number, h: number, { tl = 0, tr = 0, br = 0, bl = 0 }: ChamferCorners): string {
  const pts: string[] = [];
  if (tl > 0) {
    pts.push(`0,${tl}`, `${tl},0`);
  } else {
    pts.push('0,0');
  }
  if (tr > 0) {
    pts.push(`${Math.max(0, w - tr)},0`, `${w},${tr}`);
  } else {
    pts.push(`${w},0`);
  }
  if (br > 0) {
    pts.push(`${w},${Math.max(0, h - br)}`, `${Math.max(0, w - br)},${h}`);
  } else {
    pts.push(`${w},${h}`);
  }
  if (bl > 0) {
    pts.push(`${bl},${h}`, `0,${Math.max(0, h - bl)}`);
  } else {
    pts.push(`0,${h}`);
  }
  return pts.join(' ');
}

export function ChamferBox({
  corners = { tr: 20 },
  className = '',
  wrapperClassName = '',
  borderColor = 'rgba(255, 255, 255, 0.78)',
  borderWidth = 2,
  shadow = 'drop-shadow(0 12px 28px rgba(15, 23, 42, 0.14))',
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

  const clipPath = buildCssClipPath(corners);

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
          clipPath,
          WebkitClipPath: clipPath,
        }}
      >
        {children}
        {size.w > 0 && size.h > 0 && (
          <svg
            aria-hidden="true"
            width={size.w}
            height={size.h}
            viewBox={`0 0 ${size.w} ${size.h}`}
            className="pointer-events-none absolute inset-0 z-30"
          >
            <polygon
              points={buildSvgPoints(size.w, size.h, corners)}
              fill="none"
              stroke={borderColor}
              strokeWidth={borderWidth}
              strokeLinejoin="miter"
            />
          </svg>
        )}
      </div>
    </div>
  );
}
