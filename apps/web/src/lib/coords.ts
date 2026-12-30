export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export function pixelToNormalized(
  px: number,
  py: number,
  pageWidth: number,
  pageHeight: number,
  boxW: number,
  boxH: number,
): NormalizedRect {
  return {
    x: clamp01(px / pageWidth),
    y: clamp01(py / pageHeight),
    width: clamp01(boxW / pageWidth),
    height: clamp01(boxH / pageHeight),
  };
}

export function normalizedToStyle(
  rect: NormalizedRect,
): { left: string; top: string; width: string; height: string } {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
}
