import { afterEach, describe, expect, it, vi } from "vitest";
import { createMediaPipeLandmarker } from "./mediaPipeEyeMonitoring";

const { create, resolveWasm } = vi.hoisted(() => ({
  create: vi.fn(), resolveWasm: vi.fn(),
}));
vi.mock("@mediapipe/tasks-vision", () => ({
  FaceLandmarker: { createFromOptions: create },
  FilesetResolver: { forVisionTasks: resolveWasm },
}));

const expectedHash = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";
const bytes = (hex) => Uint8Array.from(hex.match(/../g), (part) => parseInt(part, 16)).buffer;
const model = { ok: true, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(4) };

afterEach(() => vi.unstubAllGlobals());

describe("MediaPipe model initialization", () => {
  it("rejects missing models and SPA fallback HTML before loading WASM", async () => {
    const fetch = vi.fn().mockResolvedValue({ ...model, headers: new Headers({ "Content-Type": "text/html" }) });
    vi.stubGlobal("fetch", fetch);
    await expect(createMediaPipeLandmarker()).rejects.toThrow(/missing/i);
    expect(resolveWasm).not.toHaveBeenCalled();
  });

  it("checks the archive digest before initializing the runtime", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(model));
    vi.stubGlobal("crypto", { subtle: { digest: vi.fn().mockResolvedValue(new ArrayBuffer(32)) } });
    await expect(createMediaPipeLandmarker()).rejects.toThrow(/checksum/i);
    expect(resolveWasm).not.toHaveBeenCalled();
  });

  it("loads the pinned two-face configuration and closes the task after cancelled initialization", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(model));
    vi.stubGlobal("crypto", { subtle: { digest: vi.fn().mockResolvedValue(bytes(expectedHash)) } });
    const close = vi.fn();
    const controller = new AbortController();
    resolveWasm.mockResolvedValueOnce({ local: true });
    create.mockImplementationOnce(async () => {
      controller.abort();
      return { close };
    });
    await expect(createMediaPipeLandmarker({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(create).toHaveBeenCalledWith({ local: true }, expect.objectContaining({
      runningMode: "VIDEO", numFaces: 2, outputFaceBlendshapes: false,
      minFaceDetectionConfidence: 0.6, minFacePresenceConfidence: 0.6, minTrackingConfidence: 0.6,
    }));
    expect(close).toHaveBeenCalledOnce();
  });
});
