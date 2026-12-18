import { parentPort } from 'worker_threads';
import jpeg from 'jpeg-js';

const GRID_W = 32;
const GRID_H = 24;
const prevLumaByGate = new Map();

function extractRoiLumaGrid(decoded) {
  const { width, height, data } = decoded;
  const grid = new Uint8Array(GRID_W * GRID_H);
  // Focus on primary barrier lane ROI: x [10%..90%], y [22%..95%]
  const startX = Math.floor(width * 0.1);
  const spanX = Math.max(1, Math.floor(width * 0.8));
  const startY = Math.floor(height * 0.22);
  const spanY = Math.max(1, Math.floor(height * 0.73));

  for (let gy = 0; gy < GRID_H; gy++) {
    const py = Math.min(height - 1, startY + Math.floor(((gy + 0.5) / GRID_H) * spanY));
    for (let gx = 0; gx < GRID_W; gx++) {
      const px = Math.min(width - 1, startX + Math.floor(((gx + 0.5) / GRID_W) * spanX));
      const idx = (py * width + px) * 4;
      // Fast perceptual luminance approximation
      const luma = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
      grid[gy * GRID_W + gx] = luma;
    }
  }
  return grid;
}

function cropFromDecoded(decoded, bbox, minW, minH, quality) {
  const { width, height, data } = decoded;
  const x0 = Math.max(0, Math.floor((bbox.x / 1000) * width));
  const y0 = Math.max(0, Math.floor((bbox.y / 1000) * height));
  const cw = Math.max(minW, Math.min(width - x0, Math.floor((bbox.w / 1000) * width)));
  const ch = Math.max(minH, Math.min(height - y0, Math.floor((bbox.h / 1000) * height)));

  if (cw <= 0 || ch <= 0 || x0 + cw > width || y0 + ch > height) {
    return null;
  }

  const cropped = new Uint8Array(cw * ch * 4);
  for (let row = 0; row < ch; row++) {
    const srcOffset = ((y0 + row) * width + x0) * 4;
    const dstOffset = row * cw * 4;
    cropped.set(data.subarray(srcOffset, srcOffset + cw * 4), dstOffset);
  }

  const encoded = jpeg.encode({ data: cropped, width: cw, height: ch }, quality);
  return Buffer.from(encoded.data);
}

parentPort?.on('message', (task) => {
  const { id, type, gateId, jpegBytes } = task;
  try {
    if (type === 'resetGate') {
      prevLumaByGate.delete(gateId);
      parentPort.postMessage({ id, ok: true, result: true });
      return;
    }

    const buf = Buffer.isBuffer(jpegBytes) ? jpegBytes : Buffer.from(jpegBytes);
    const decoded = jpeg.decode(buf, { useTArray: true });

    if (type === 'motion') {
      const curr = extractRoiLumaGrid(decoded);
      const prev = prevLumaByGate.get(gateId);
      prevLumaByGate.set(gateId, curr);

      if (!prev) {
        parentPort.postMessage({
          id,
          ok: true,
          result: { changed: true, deltaPct: 100, width: decoded.width, height: decoded.height },
        });
        return;
      }

      let changedPixels = 0;
      let totalAbsDiff = 0;
      for (let i = 0; i < curr.length; i++) {
        const diff = Math.abs(curr[i] - prev[i]);
        totalAbsDiff += diff;
        if (diff >= 18) changedPixels++;
      }
      const changedPct = (changedPixels / curr.length) * 100;
      const meanDiffPct = (totalAbsDiff / (curr.length * 255)) * 100;
      const scorePct = Number(Math.max(changedPct, meanDiffPct * 3).toFixed(2));
      const thresholdPct = Number(task.thresholdPct ?? 2.2);

      parentPort.postMessage({
        id,
        ok: true,
        result: {
          changed: scorePct >= thresholdPct,
          deltaPct: scorePct,
          width: decoded.width,
          height: decoded.height,
        },
      });
      return;
    }

    if (type === 'crop') {
      const cropped = cropFromDecoded(
        decoded,
        task.bbox,
        task.minW ?? 32,
        task.minH ?? 16,
        task.quality ?? 90
      );
      parentPort.postMessage({
        id,
        ok: true,
        result: {
          didCrop: Boolean(cropped),
          buffer: cropped ?? buf,
          width: decoded.width,
          height: decoded.height,
        },
      });
      return;
    }

    if (type === 'resetGate') {
      prevLumaByGate.delete(gateId);
      parentPort.postMessage({ id, ok: true, result: true });
      return;
    }

    parentPort.postMessage({ id, ok: false, error: `Unknown worker task: ${type}` });
  } catch (err) {
    parentPort.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
