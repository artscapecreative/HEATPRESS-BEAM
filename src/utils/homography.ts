import type { ProjectorCalibration } from '../types.ts';

interface Point2D {
  x: number;
  y: number;
}

/**
 * Solves an 8x8 linear system using Gaussian elimination with partial pivoting
 * to map source rectangle corners to arbitrary 4-corner keystone destination points.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) {
        pivot = row;
      }
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }

    const div = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= div;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

function computeHomographyMatrix3d(src: Point2D[], dst: Point2D[]): string | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;

    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    b.push(dx);
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    b.push(dy);
  }

  const h = solveLinearSystem(A, b);
  if (!h) return null;

  const [a, bCoeff, c, d, e, f, g, hCoeff] = h;
  // Column-major 4x4 CSS matrix3d
  const m = [
    a, d, 0, g,
    bCoeff, e, 0, hCoeff,
    0, 0, 1, 0,
    c, f, 0, 1,
  ];
  return `matrix3d(${m.map((v) => Number(v.toFixed(7))).join(',')})`;
}

export function buildKeystoneTransform(
  calibration: ProjectorCalibration,
  width: number,
  height: number
): string {
  const { tl, tr, br, bl } = calibration.corners;
  const hasWarp =
    tl.x !== 0 || tl.y !== 0 ||
    tr.x !== 0 || tr.y !== 0 ||
    br.x !== 0 || br.y !== 0 ||
    bl.x !== 0 || bl.y !== 0;

  if (!hasWarp || width <= 0 || height <= 0) {
    return 'none';
  }

  const src: Point2D[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];

  const dst: Point2D[] = [
    { x: (tl.x / 100) * width, y: (tl.y / 100) * height },
    { x: width + (tr.x / 100) * width, y: (tr.y / 100) * height },
    { x: width + (br.x / 100) * width, y: height + (br.y / 100) * height },
    { x: (bl.x / 100) * width, y: height + (bl.y / 100) * height },
  ];

  return computeHomographyMatrix3d(src, dst) ?? 'none';
}

export function hasKeystoneAdjustment(calibration: ProjectorCalibration): boolean {
  const { tl, tr, br, bl } = calibration.corners;
  return (
    Math.abs(tl.x) > 0.01 || Math.abs(tl.y) > 0.01 ||
    Math.abs(tr.x) > 0.01 || Math.abs(tr.y) > 0.01 ||
    Math.abs(br.x) > 0.01 || Math.abs(br.y) > 0.01 ||
    Math.abs(bl.x) > 0.01 || Math.abs(bl.y) > 0.01
  );
}
