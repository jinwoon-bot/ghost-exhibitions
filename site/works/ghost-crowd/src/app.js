import { CONFIG } from "./config.js";
import { MotionTracker } from "./motion-tracker.js?v=operator-1";
import { ExperienceState } from "./state-machine.js";
import { ProceduralWall } from "./procedural-wall.js";
import { VideoBank } from "./video-bank.js?v=operator-1";
import { StillBank } from "./still-bank.js";
import { CameraInput } from "./camera.js";
import { OperatorPanel } from "./operator-panel.js";
import { loadSettings } from "./operator-settings.js";

const canvas = document.querySelector("#wall");
const camera = document.querySelector("#camera");
const debugPanel = document.querySelector("#debug");
const debugReadout = document.querySelector("#debug-readout");
const ctx = canvas.getContext("2d", { alpha: false });
const tracker = new MotionTracker(camera, { ...CONFIG.tracking });
const behavior = new ExperienceState({ ...CONFIG.behavior });
const wall = new ProceduralWall();
const videos = new VideoBank(CONFIG.finalVideo);
const stills = new StillBank(CONFIG.cinematicStills);
const params = new URLSearchParams(location.search);
const settings = loadSettings();
let operator;
const cameraInput = new CameraInput(camera, (info) => {
  tracker.setCamera(info.status);
  operator?.cameraChanged(info);
});
function applySettings(values, old) {
  const cropKeys = ["cropLeft", "cropRight", "cropTop", "cropBottom", "mirrorCamera"];
  for (const key of [...cropKeys, "pixelDifference", "compensateLight"]) tracker.config[key] = values[key];
  tracker.config.presenceRatio = values.presencePercent / 100;
  if (old && cropKeys.some((key) => old[key] !== values[key])) tracker.recaptureBackground();
  behavior.config.gatherAfterStillMs = values.gatherSeconds * 1000;
  behavior.config.stillMovementThreshold = values.stillSensitivity;
  behavior.config.followSmoothing = values.followSmoothing;
  videos.placement = values;
}
applySettings(settings);
operator = new OperatorPanel(cameraInput, tracker, settings, applySettings);
if (params.has("settings")) operator.show(true);
let debug = params.has("debug");
let lastFrame = performance.now();
let width = 0;
let height = 0;
let manualPresence = false;
let manualX = 0.5;
let manualMoveUntil = 0;
const finalVideoMode = CONFIG.visual.mode === "final-video";
document.documentElement.classList.toggle("white-wall", finalVideoMode);

function resize() {
  const scale = Math.min(devicePixelRatio || 1, CONFIG.visual.renderScaleMax);
  width = Math.max(1, Math.round(innerWidth * scale));
  height = Math.max(1, Math.round(innerHeight * scale));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

function render(now) {
  resize();
  const deltaMs = Math.min(100, now - lastFrame);
  lastFrame = now;
  let tracking = tracker.analyze(now);
  if (manualPresence) tracking = {
    ...tracking, present: true, confidence: 1, x: manualX,
    movement: now < manualMoveUntil ? 0.05 : 0, source: "manual",
  };
  const state = behavior.update(tracking, deltaMs);

  if (finalVideoMode) {
    ctx.fillStyle = CONFIG.visual.wallColor;
    ctx.fillRect(0, 0, width, height);
    videos.draw(ctx, state, width, height, now, deltaMs);
  } else {
    wall.render(ctx, width, height, state, now, CONFIG.visual, CONFIG.visual.mode === "procedural");
    if (CONFIG.visual.mode === "cinematic-stills") stills.draw(ctx, state, width, height, now);
  }

  if (debug) {
    debugPanel.hidden = false;
    debugReadout.value = [
      `camera: ${tracking.status}`,
      `source: ${tracking.source}`,
      `scene: ${state.scene}  direction: ${state.direction}`,
      finalVideoMode ? `videos: ${videos.readyCount}/${Object.keys(CONFIG.finalVideo).length}  playback: ${videos.followPhase || state.scene}` : `visual: ${CONFIG.visual.mode}`,
      finalVideoMode && videos.followPhase ? `wave: ${Math.round(videos.waveLevel * 100)}%` : "",
      `presence: ${tracking.present}  confidence: ${tracking.confidence.toFixed(2)}`,
      `x: ${tracking.x.toFixed(3)}  visible-x: ${state.x.toFixed(3)}`,
      `movement: ${tracking.movement.toFixed(4)}`,
      `foreground: ${(tracking.foregroundRatio * 100).toFixed(2)}%`,
      `still: ${(state.stillMs / 1000).toFixed(1)}s  gather: ${state.gather.toFixed(2)}`,
      "",
      "H settings · D debug · C background · F fullscreen",
      "SPACE manual presence · ← → position",
    ].join("\n");
  } else {
    debugPanel.hidden = true;
  }
  operator.render(now);
  requestAnimationFrame(render);
}

window.addEventListener("keydown", async (event) => {
  const key = event.key.toLowerCase();
  if (key === "escape" && !operator.element.hidden) {
    operator.show(false);
    return;
  }
  if (event.target.closest?.("input, select, textarea, button")) return;
  if (key === "h" && !event.repeat) {
    operator.show(operator.element.hidden);
    return;
  }
  if (key === "d") debug = !debug;
  if (key === "c") tracker.recaptureBackground();
  if (key === "f" && !document.fullscreenElement) await document.documentElement.requestFullscreen().catch(() => {});
  if ((event.code === "Space" || event.key === " ") && !event.repeat) {
    event.preventDefault();
    manualPresence = !manualPresence;
  }
  if (manualPresence && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    manualX = Math.max(0.05, Math.min(0.95, manualX + (event.key === "ArrowLeft" ? -0.08 : 0.08)));
    manualMoveUntil = performance.now() + 260;
  }
});

window.addEventListener("dblclick", (event) => {
  if (operator.element.contains(event.target)) return;
  document.documentElement.requestFullscreen?.().catch(() => {});
});

if (params.has("demo")) cameraInput.stop();
else void cameraInput.start(settings);
let resumeCamera = false;
window.addEventListener("pagehide", (event) => {
  resumeCamera = event.persisted && cameraInput.enabled;
  cameraInput.stop();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted && resumeCamera) void cameraInput.start(operator.settings);
});
if (finalVideoMode) videos.load();
else if (CONFIG.visual.mode === "cinematic-stills") void stills.load();
requestAnimationFrame(render);
