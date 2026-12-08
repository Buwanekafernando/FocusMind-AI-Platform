import { describe, expect, it } from "vitest";
import { toEyeObservation } from "./mediaPipeEyeComparison";
import { calculateEyeMetrics } from "../src/utils/eyeAspectRatio";

const mesh = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
const eye = (indices, x) => {
  const points = [[0, 0], [.01, -.01], [.03, -.01], [.04, 0], [.03, .01], [.01, .01]];
  indices.forEach((index, i) => { mesh[index] = { x: x + points[i][0], y: .4 + points[i][1] }; });
};
eye([33, 160, 158, 133, 153, 144], .41);
eye([362, 385, 387, 263, 373, 380], .55);
mesh[1] = { x: .5, y: .52 };

describe("MediaPipe comparison adapter", () => {
  it("maps ordered contour points to pixel-space EAR and reads subject-side scores by name", () => {
    const observation = toEyeObservation({
      faceLandmarks: [mesh],
      faceBlendshapes: [{ categories: [{ categoryName: "eyeBlinkRight", score: 0.1 }, { categoryName: "eyeBlinkLeft", score: 0.8 }] }],
    }, { width: 640, height: 480 }, 200);
    expect(observation).toMatchObject({ status: "face-detected", quality: "usable", blinkLeft: 0.8, blinkRight: 0.1, timestamp: 200, eyePoseUsable: true });
    expect(calculateEyeMetrics(observation.landmarks).left).toBeCloseTo(0.375);
    expect(calculateEyeMetrics(observation.landmarks).right).toBeCloseTo(0.375);
  });

  it("rejects missing, multiple, and partial mesh results", () => {
    const size = { width: 640, height: 480 };
    expect(toEyeObservation({ faceLandmarks: [] }, size, 0).status).toBe("no-face");
    expect(toEyeObservation({ faceLandmarks: [mesh, mesh] }, size, 0).status).toBe("multiple-faces");
    expect(toEyeObservation({ faceLandmarks: [[]] }, size, 0).status).toBe("missing-landmarks");
  });
});
