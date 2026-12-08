import { createMediaPipeLandmarker } from "../src/services/mediaPipeEyeMonitoring";

export { toEyeObservation } from "../src/services/mediaPipeEyeMonitoring";

export function createComparisonLandmarker() {
  return createMediaPipeLandmarker({ blendshapes: true });
}
