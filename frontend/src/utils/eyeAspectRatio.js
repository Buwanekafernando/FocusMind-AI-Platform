export function pointDistance(a, b) {
  if (!Number.isFinite(a?.x) || !Number.isFinite(a?.y) || !Number.isFinite(b?.x) || !Number.isFinite(b?.y)) return null;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function calculateEyeAspectRatio(points, { minimumHorizontalDistance = 1 } = {}) {
  if (!Array.isArray(points) || points.length !== 6 || points.some((point) => !Number.isFinite(point?.x) || !Number.isFinite(point?.y))) {
    return { valid: false, value: null, reason: "invalid-landmarks" };
  }
  const horizontal = pointDistance(points[0], points[3]);
  const verticalOne = pointDistance(points[1], points[5]);
  const verticalTwo = pointDistance(points[2], points[4]);
  if (horizontal === null || verticalOne === null || verticalTwo === null || horizontal < minimumHorizontalDistance) {
    return { valid: false, value: null, reason: "degenerate-eye-geometry" };
  }
  const value = (verticalOne + verticalTwo) / (2 * horizontal);
  return Number.isFinite(value) && value >= 0 && value <= 2
    ? { valid: true, value, reason: null }
    : { valid: false, value: null, reason: "out-of-range-ear" };
}

// Nose tip (68-point index 30) relative to the line between the eye centers.
export function hasUsableEyePose({ leftEye, rightEye, nose }) {
  const center = (eye) => ({
    x: (eye[0].x + eye[3].x) / 2,
    y: (eye[0].y + eye[3].y) / 2,
  });
  const left = center(leftEye);
  const right = center(rightEye);
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const spanSquared = dx * dx + dy * dy;
  if (spanSquared < 1) return false;
  const noseX = nose[3].x - (left.x + right.x) / 2;
  const noseY = nose[3].y - (left.y + right.y) / 2;
  const sideways = (noseX * dx + noseY * dy) / spanSquared;
  const below = (noseY * dx - noseX * dy) / spanSquared;
  return Math.abs(sideways) <= 0.4 && below >= 0.1 && below <= 1.2;
}

export function calculateEyeMetrics(landmarks, { maximumAsymmetry = 0.12 } = {}) {
  const left = calculateEyeAspectRatio(landmarks?.leftEye);
  const right = calculateEyeAspectRatio(landmarks?.rightEye);
  if (!left.valid || !right.valid) return { valid: false, left: left.value, right: right.value, combined: null, asymmetry: null, reason: left.reason || right.reason };
  const asymmetry = Math.abs(left.value - right.value);
  return {
    valid: asymmetry <= maximumAsymmetry,
    left: left.value,
    right: right.value,
    combined: asymmetry <= maximumAsymmetry ? (left.value + right.value) / 2 : null,
    asymmetry,
    reason: asymmetry <= maximumAsymmetry ? null : "asymmetric-eyes",
  };
}
