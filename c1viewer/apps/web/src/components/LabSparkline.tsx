import type { LabFlagCode, NumericLabPoint } from "@1c-to-1r/shared";

interface LabSparklineProps {
  points: NumericLabPoint[];
  norm: { min: number | null; max: number | null } | null;
  latestFlag: LabFlagCode;
}

const WIDTH = 56;
const HEIGHT = 20;
const PAD_X = 3;
const PAD_Y = 3;

function dotColor(flag: LabFlagCode): string {
  if (flag === "normal") return "var(--normal)";
  if (flag === "high" || flag === "low" || flag === "abnormal") return "var(--attention)";
  return "var(--text-muted)";
}

export function LabSparkline({ points, norm, latestFlag }: LabSparklineProps) {
  if (points.length < 2) return null;

  const vals = points.map(p => p.numericValue);
  const domainVals = [...vals];
  if (norm?.min != null) domainVals.push(norm.min);
  if (norm?.max != null) domainVals.push(norm.max);

  const minV = Math.min(...domainVals);
  const maxV = Math.max(...domainVals);
  const spanV = maxV - minV;
  const innerW = WIDTH - PAD_X * 2;
  const innerH = HEIGHT - PAD_Y * 2;

  const mapX = (idx: number) => PAD_X + (idx / (points.length - 1)) * innerW;
  const mapY = (v: number) =>
    spanV === 0 ? HEIGHT / 2 : PAD_Y + (1 - (v - minV) / spanV) * innerH;

  const coords = vals.map((v, i) => ({ x: Number(mapX(i).toFixed(1)), y: Number(mapY(v).toFixed(1)) }));
  const polyline = coords.map(c => `${c.x},${c.y}`).join(" ");
  const last = coords[coords.length - 1]!;

  let bandTop: number | null = null;
  let bandHeight: number | null = null;
  if (norm && (norm.min != null || norm.max != null)) {
    const topY = norm.max != null ? mapY(norm.max) : PAD_Y;
    const bottomY = norm.min != null ? mapY(norm.min) : HEIGHT - PAD_Y;
    bandTop = Math.max(PAD_Y, Math.min(HEIGHT - PAD_Y, Math.min(topY, bottomY)));
    const clampedBottom = Math.max(PAD_Y, Math.min(HEIGHT - PAD_Y, Math.max(topY, bottomY)));
    bandHeight = Math.max(1.5, clampedBottom - bandTop);
  }

  return (
    <svg className="lab-sparkline" width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true">
      {bandTop !== null && bandHeight !== null && (
        <rect x={PAD_X} y={bandTop} width={innerW} height={bandHeight} fill="var(--spark-norm-fill)" rx="1.5" />
      )}
      <polyline
        points={polyline}
        fill="none"
        stroke="var(--spark-stroke)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="2.4" fill={dotColor(latestFlag)} />
    </svg>
  );
}
