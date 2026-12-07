import { describe, expect, it } from "vitest";
import { calculateEyeAspectRatio, calculateEyeMetrics, hasUsableEyePose } from "./eyeAspectRatio";

const eye = (ear, offset = 0) => {
  const halfVertical = ear * 1.5;
  return [
    { x: offset, y: 0 }, { x: offset + 1, y: -halfVertical }, { x: offset + 2, y: -halfVertical },
    { x: offset + 3, y: 0 }, { x: offset + 2, y: halfVertical }, { x: offset + 1, y: halfVertical },
  ];
};

describe("eye aspect ratio", () => {
  it("calculates open and closed six-point measurements", () => {
    expect(calculateEyeAspectRatio(eye(0.3)).value).toBeCloseTo(0.3);
    expect(calculateEyeAspectRatio(eye(0.08)).value).toBeCloseTo(0.08);
  });

  it("rejects missing, malformed, nonfinite and zero-width landmarks", () => {
    expect(calculateEyeAspectRatio([]).valid).toBe(false);
    expect(calculateEyeAspectRatio(eye(0.3).map((point) => ({ ...point, x: Infinity }))).valid).toBe(false);
    const collapsed = eye(0.3).map((point) => ({ ...point, x: 4 }));
    expect(calculateEyeAspectRatio(collapsed).reason).toBe("degenerate-eye-geometry");
  });

  it("accepts frontal geometry and rejects a strong head turn or pitch", () => {
    const groups = { leftEye: eye(0.08), rightEye: eye(0.08, 10) };
    const pose = (x, y) => hasUsableEyePose({ ...groups, nose: Array(9).fill({ x, y }) });
    expect(pose(6.5, 5)).toBe(true);
    expect(pose(1, 5)).toBe(false);
    expect(pose(6.5, 0)).toBe(false);
  });

  it("keeps eye values separate and rejects an asymmetric wink measurement", () => {
    expect(calculateEyeMetrics({ leftEye: eye(0.3), rightEye: eye(0.29, 5) })).toMatchObject({ valid: true, combined: expect.any(Number) });
    expect(calculateEyeMetrics({ leftEye: eye(0.08), rightEye: eye(0.3, 5) })).toMatchObject({ valid: false, combined: null, reason: "asymmetric-eyes" });
  });
});
