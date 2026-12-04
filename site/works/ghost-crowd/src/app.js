import { CONFIG } from "./config.js";
import { MotionTracker } from "./motion-tracker.js";
import { ExperienceState } from "./state-machine.js";
import { ProceduralWall } from "./procedural-wall.js";
import { VideoBank } from "./video-bank.js";
import { StillBank } from "./still-bank.js";

const canvas = document.querySelector("#wall");
const camera = document.querySelector("#camera");
const debugPanel = document.querySelector("#debug");
const debugReadout = document.querySelector("#debug-readout");
const ctx = canvas.getContext("2d", { alpha: false });
const tracker = new MotionTracker(camera, CONFIG.tracking);
const behavior = new ExperienceState(CONFIG.behavior);
const wall = new ProceduralWall();
const videos = new VideoBank(CONFIG.finalVideo);
const stills = new StillBank(CONFIG.cinematicStills);
const params = new URLSearchParams(location.search);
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
      "D debug · C background · F fullscreen",
      "SPACE manual presence · ← → position",
    ].join("\n");
  } else {
    debugPanel.hidden = true;
  }
  requestAnimationFrame(render);
}

window.addEventListener("keydown", async (event) => {
  const key = event.key.toLowerCase();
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

window.addEventListener("dblclick", () => {
  document.documentElement.requestFullscreen?.().catch(() => {});
});

if (params.has("demo")) tracker.status = "camera-unavailable / pointer-fallback";
else void tracker.start();
if (finalVideoMode) videos.load();
else if (CONFIG.visual.mode === "cinematic-stills") void stills.load();
requestAnimationFrame(render);
