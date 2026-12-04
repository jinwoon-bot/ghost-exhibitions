import { CONFIG } from "./config.js";
import { CameraInput } from "./camera.js";
import { MotionTracker } from "./motion-tracker.js?v=operator-1";
import { OperatorPanel } from "./operator-panel.js";
import { loadSettings } from "./operator-settings.js";
import { Audience, simulatedAudience } from "./audience.js";
import { PoseCamera } from "./pose-camera.js";
import { Membrane } from "./membrane.js";
import { WallAudio } from "./wall-audio.js";

const $ = (id) => document.getElementById(id);
const canvas = $("wall");
const ctx = canvas.getContext("2d", { alpha: false });
const video = $("camera");
const tracker = new MotionTracker(video, { ...CONFIG.tracking });
const wall = new Membrane();
const audience = new Audience();
const sound = new WallAudio();
const params = new URLSearchParams(location.search);
const settings = loadSettings();
const demo = params.get("demo");
if (demo !== null) {
  settings.inputMode = demo === "3" ? "simulation" : "mouse";
}
let prefs = settings;
let operator;
let debug = params.has("debug");
let keyboardOn = false;
let keyboardX = 0.5;
let lastFrame = -Infinity;
let elapsed = 0;
let meter = 60;
let quality = 1;
let sampleAt = -Infinity;
let nextPointerAt = 0;
let lastSource = "";
let cameraMessage = "대기";
const clamp = (x) => Math.max(0, Math.min(1, x));

const pose = new PoseCamera((detections, now) => {
  if (prefs.inputMode !== "camera" || keyboardOn || !video.srcObject) return;
  const mapX = (x) => {
    const position = prefs.mirrorCamera ? 1 - x : x;
    return clamp((position * 100 - prefs.cameraLeft) / (prefs.cameraRight - prefs.cameraLeft));
  };
  audience.ingest(detections.map((d) => ({ ...d, x: mapX(d.x) })), now, prefs.people);
  sampleAt = now;
});
const camera = new CameraInput(video, (info) => {
  tracker.setCamera(info.status);
  pose.reset();
  cameraMessage = info.status;
  if (info.status === "live") pose.start();
  operator?.cameraChanged(info);
});

function apply(values, old) {
  prefs = values;
  const crop = ["cropLeft", "cropRight", "cropTop", "cropBottom", "mirrorCamera"];
  for (const key of [...crop, "compensateLight", "pixelDifference"]) tracker.config[key] = values[key];
  tracker.config.presenceRatio = values.presencePercent / 100;
  if (old && [...crop, "cameraLeft", "cameraRight"].some((key) => old[key] !== values[key])) {
    tracker.recaptureBackground();
    pose.reset();
  }
  if (old && old.inputMode !== values.inputMode) {
    keyboardOn = false;
    if (values.inputMode === "camera") void camera.start(values);
    else camera.stop();
  }
}
apply(settings);
operator = new OperatorPanel(camera, tracker, settings, apply, () => {
  if (prefs.inputMode === "camera") void camera.start(prefs);
  else operator.updateSettings({ ...prefs, inputMode: "camera" });
});
async function toggleSound() {
  const enabled = await sound.toggle();
  $("sound-toggle").textContent = enabled ? "전시 사운드 끄기" : "전시 사운드 켜기";
  $("sound-toggle").setAttribute("aria-pressed", String(enabled));
}
$("sound-toggle").addEventListener("click", () => void toggleSound());
if (params.has("settings")) operator.show(true);
if (prefs.inputMode === "camera") void camera.start(prefs);
else camera.stop();
void wall.load().then(() => {
  operator.setGhosts(wall.assets);
  operator.linkVideoInputs(wall.assets, (id, file) => wall.useLocalVideo(id, file));
});

function input(now, tracking) {
  const activePose = prefs.inputMode === "camera" && cameraMessage === "live"
    && pose.status !== "error" && tracking.status !== "stalled" && !keyboardOn;
  if (activePose) void pose.sample(video, prefs, now);
  if (activePose && pose.status === "ready" && now - sampleAt < 1300) return "pose";
  if (now < nextPointerAt) return lastSource;
  nextPointerAt = now + 70;
  if (keyboardOn) {
    audience.ingest([{ x: keyboardX, y: 0.5 }], now, 1);
    return "keyboard";
  }
  if (prefs.inputMode === "simulation") {
    audience.ingest(simulatedAudience(elapsed * 1000, prefs.people), now, prefs.people);
    return "simulation";
  }
  if (activePose && pose.status !== "error") return "pose 준비 중";
  if (tracking.present) audience.ingest([{ x: tracking.x, y: 0.5 }], now, 1);
  return tracking.source;
}

function frame(now) {
  requestAnimationFrame(frame);
  const interval = 1000 / prefs.renderFps;
  if (now - lastFrame < interval - 1.8) return;
  const dt = Number.isFinite(lastFrame) ? Math.min(0.066, (now - lastFrame) / 1000) : 0.016;
  lastFrame = now;
  elapsed += dt;
  meter += ((1 / dt) - meter) * 0.04;
  const targetQuality = meter < 34 && prefs.renderFps === 60 ? 0.75 : 1;
  quality += (targetQuality - quality) * 0.02;
  const density = Math.min(devicePixelRatio || 1, 1920 / innerWidth, 1080 / innerHeight, 1.5);
  const w = Math.max(1, Math.round(innerWidth * density * (quality < 0.82 ? 0.75 : 1)));
  const h = Math.max(1, Math.round(innerHeight * density * (quality < 0.82 ? 0.75 : 1)));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const tracking = tracker.analyze(now);
  lastSource = input(now, tracking);
  const tracks = audience.step(now, dt, prefs);
  wall.draw(ctx, w, h, tracks, prefs, elapsed);
  sound.update(tracks, elapsed, prefs.soundLevel);
  operator.render(now);
  $("debug").hidden = !debug;
  if (debug) {
    $("debug-readout").value = [
      `camera: ${tracking.status} / pose: ${pose.status}`,
      `input: ${lastSource} / ${Math.round(meter)} fps / assets: ${wall.readyCount} / video: ${wall.videoCount ?? 0}`,
      `audience: ${tracks.length}`,
      `sound: ${sound.enabled ? "on" : "off"} · ${(sound.peak() * 100).toFixed(1)}%`,
      ...tracks.map((t) => `#${t.id} · ${t.state} · x: ${t.x.toFixed(2)} · slot ${t.slot + 1}`),
      "H 설정 · D 진단 · C 빈 화면 · F 전체화면 · S 사운드",
      "Space 가상 관객 · ← → 이동",
    ].join("\n");
  }
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !operator.element.hidden) operator.show(false);
  if (event.target.closest?.("input, select, textarea, button")) return;
  const key = event.key.toLowerCase();
  if (key === "h" && !event.repeat) operator.show(operator.element.hidden);
  if (key === "d" && !event.repeat) debug = !debug;
  if (key === "s" && !event.repeat) void toggleSound();
  if (key === "c") tracker.recaptureBackground();
  if (key === "f" && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  if ((event.code === "Space" || event.key === " ") && !event.repeat) {
    event.preventDefault();
    keyboardOn = !keyboardOn;
  }
  if (keyboardOn && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    keyboardX = clamp(keyboardX + (event.key === "ArrowLeft" ? -0.055 : 0.055));
  }
});
canvas.addEventListener("dblclick", () => document.documentElement.requestFullscreen?.().catch(() => {}));
let resume = false;
addEventListener("pagehide", (event) => {
  resume = event.persisted && camera.enabled;
  camera.stop();
  pose.stop();
  sound.mute();
});
addEventListener("pageshow", (event) => {
  if (event.persisted && resume) void camera.start(prefs);
});
requestAnimationFrame(frame);
