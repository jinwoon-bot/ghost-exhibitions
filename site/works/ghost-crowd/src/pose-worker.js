const root = new URL("../../../shared/mediapipe/", self.location.href);
const url = (path) => new URL(path, root).href;
let model;
const canvas = new OffscreenCanvas(384, 216);
const ctx = canvas.getContext("2d");

const score = (point) => Math.min(point?.visibility ?? 0, point?.presence ?? 1);
function body(landmarks) {
  const shoulders = [landmarks[11], landmarks[12]].filter((p) => score(p) >= 0.38);
  if (!shoulders.length) return null;
  const hips = [landmarks[23], landmarks[24]].filter((p) => score(p) >= 0.38);
  const anchor = [...shoulders, ...hips];
  const x = anchor.reduce((sum, point) => sum + point.x, 0) / anchor.length;
  const y = shoulders.reduce((sum, point) => sum + point.y, 0) / shoulders.length;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const size = shoulders.length === 2 ? Math.abs(shoulders[0].x - shoulders[1].x) : 0.13;
  return { x, y, size, confidence: anchor.reduce((sum, p) => sum + score(p), 0) / anchor.length };
}

self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      importScripts(url("vendor/vision_bundle.js"));
      const vision = self.Vision || self.vision;
      const files = await vision.FilesetResolver.forVisionTasks(url("vendor/wasm"));
      model = await vision.PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: url("models/pose_landmarker_lite.task"), delegate: "CPU" },
        runningMode: "VIDEO", numPoses: 3, minPoseDetectionConfidence: 0.44,
        minPosePresenceConfidence: 0.44, minTrackingConfidence: 0.48,
      });
      self.postMessage({ type: "ready" });
    } catch (error) {
      self.postMessage({ type: "error", message: String(error) });
    }
    return;
  }
  if (data.type !== "frame") return;
  try {
    ctx.drawImage(data.bitmap, 0, 0, canvas.width, canvas.height);
    const poses = model.detectForVideo(canvas, data.time).landmarks.map(body).filter(Boolean);
    self.postMessage({ type: "poses", poses, epoch: data.epoch });
  } catch (error) {
    self.postMessage({ type: "error", message: String(error) });
  } finally {
    data.bitmap.close();
  }
};
