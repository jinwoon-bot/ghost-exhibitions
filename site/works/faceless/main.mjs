import {config, controls} from './config.mjs';
import {clamp, smooth, surface, facePose, composite, skinColor, clearScratch} from './composite.mjs';

const $ = id => document.getElementById(id);
const canvas = $('c'), ctx = canvas.getContext('2d'), video = $('v');
const status = $('status'), panel = $('panel'), cameras = $('camera');
const live = surface(), held = surface();
const heldContext = held.getContext('2d');
const buffer = [], spare = [];
const report = message => { status.textContent = message; };
let art, imageRequest = 0, skin = [155, 151, 145];
let stream, tracker, trackerLoad, generation = 0, lastVideo = -1, lastDetect = -Infinity;
let identity, pose, began = null, lastSeen = -Infinity, fading = null, opacity = 0, hasFrame = false;

async function loadArt(url) {
  const version = ++imageRequest;
  const image = new Image();
  image.src = url;
  await image.decode();
  if (version !== imageRequest) return;
  if (image.width !== image.height) throw new Error('1:1 이미지를 선택하세요.');
  art = image;
  skin = skinColor(art, config);
}

function clearDelay() {
  for (const frame of buffer) frame.image.width = 256;
  buffer.length = 0;
  spare.length = 0;
}

function reset() {
  clearDelay();
  clearScratch();
  live.width = held.width = 256;
  identity = pose = undefined;
  began = fading = null;
  lastSeen = -Infinity;
  opacity = 0;
  hasFrame = false;
}

function stop() {
  generation++;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  lastVideo = -1;
  reset();
}

async function getTracker() {
  if (tracker) return tracker;
  trackerLoad ??= (async () => {
    const {FilesetResolver, FaceLandmarker} = await import('../jangsan/mediapipe/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks('../jangsan/mediapipe/wasm');
    return FaceLandmarker.createFromOptions(files, {
      baseOptions: {modelAssetPath: '../../shared/mediapipe/models/face_landmarker.task'},
      runningMode: 'VIDEO', numFaces: 2,
      minFaceDetectionConfidence: .6, minFacePresenceConfidence: .6, minTrackingConfidence: .6
    });
  })();
  try { return tracker = await trackerLoad; }
  finally { trackerLoad = undefined; }
}

async function refreshCameras() {
  if (!navigator.mediaDevices) return;
  const selected = cameras.value;
  const devices = await navigator.mediaDevices.enumerateDevices();
  cameras.replaceChildren(new Option('기본 카메라', ''));
  for (const device of devices.filter(item => item.kind === 'videoinput' && item.deviceId)) {
    cameras.add(new Option(device.label || `카메라 ${cameras.length}`, device.deviceId));
  }
  if ([...cameras.options].some(option => option.value === selected)) cameras.value = selected;
}

async function start() {
  stop();
  const run = generation;
  try {
    if (!navigator.mediaDevices) throw new Error('localhost에서 실행하세요.');
    report('카메라 권한 확인 중');
    const input = await navigator.mediaDevices.getUserMedia({
      video: {width: {ideal: 640}, height: {ideal: 480},
        ...(cameras.value ? {deviceId: {exact: cameras.value}} : {facingMode: 'user'})},
      audio: false
    });
    if (run !== generation) { input.getTracks().forEach(track => track.stop()); return; }
    stream = input;
    for (const track of input.getTracks()) {
      track.addEventListener('ended', () => {
        if (stream !== input) return;
        stop();
        report('카메라 연결이 끊겼습니다.');
      });
    }
    report('로컬 추적 모델 로딩 중');
    await getTracker();
    if (run !== generation) return;
    video.srcObject = input;
    await video.play();
    if (run !== generation) return;
    report('웹캠 작동 중');
    await refreshCameras();
  } catch (error) {
    if (run !== generation) return;
    stop();
    report(`시작 실패 · ${error.name} · ${error.message}`);
  }
}

function selectFace(faces) {
  const candidates = faces.map(points => facePose(points, video.videoWidth, video.videoHeight))
    .filter(candidate => candidate.span >= video.videoWidth * config.proximity && candidate.tall > 0
      && Math.abs(candidate.roll) < 1.1);
  if (!identity) return candidates.sort((a, b) => b.span - a.span)[0];
  const distance = p => Math.hypot(p.center.x - identity.center.x, p.center.y - identity.center.y)
    / identity.span + Math.abs(Math.log(p.span / identity.span));
  return candidates.filter(p => distance(p) < .73).sort((a, b) => distance(a) - distance(b))[0];
}

function capture(now) {
  const selected = selectFace(tracker.detectForVideo(video, now).faceLandmarks);
  if (!selected || fading !== null) return;
  if (began === null) began = now;
  lastSeen = now;
  identity = selected;
  pose = composite(video, selected, pose, config, skin, live);
  if (!config.delay) {
    heldContext.clearRect(0, 0, 256, 256);
    heldContext.drawImage(live, 0, 0);
    hasFrame = true;
    return;
  }
  const image = spare.pop() || surface();
  const context = image.getContext('2d');
  context.clearRect(0, 0, 256, 256);
  context.drawImage(live, 0, 0);
  buffer.push({time: now, image});
  const target = now - config.delay * 1000;
  while (buffer.length && buffer[0].time <= target) {
    const frame = buffer.shift();
    if (!buffer.length || buffer[0].time > target) {
      heldContext.clearRect(0, 0, 256, 256);
      heldContext.drawImage(frame.image, 0, 0);
      hasFrame = true;
    }
    frame.image.width = 256;
    spare.push(frame.image);
  }
}

function update(now) {
  if (began !== null && fading === null && now - lastSeen > 480) {
    fading = {at: now, opacity};
    clearDelay();
    live.width = 256;
    clearScratch();
  }
  if (fading !== null) {
    opacity = fading.opacity * (1 - smooth((now - fading.at) / (config.fade * 1000)));
    if (opacity <= 0) reset();
  } else if (began !== null && hasFrame) {
    opacity = smooth((now - began - config.delay * 1000) / (config.formation * 1000));
  }
}

function draw() {
  const side = canvas.height, left = (canvas.width - side) / 2;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, side);
  if (art) ctx.drawImage(art, left, 0, side, side);
  const x = left + config.x * side, y = config.y * side;
  const w = config.width * side, h = config.height * side;
  if (art && hasFrame && opacity > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, w/2, h/2, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.globalAlpha = opacity;
    // The tracked oval is centered in a square surface. Preserve proportions on the character.
    const patch = Math.min(w / .66, h / .85);
    ctx.drawImage(held, x - patch/2, y - patch/2, patch, patch);
    ctx.restore();
  }
  if (!panel.hidden && $('guide').checked) {
    ctx.strokeStyle = '#a5e0ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, y, w/2, h/2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  update(now);
  if (stream && tracker && video.readyState >= 2 && now - lastDetect >= 47 && video.currentTime !== lastVideo) {
    lastDetect = now;
    lastVideo = video.currentTime;
    try { capture(now); }
    catch (error) { stop(); report(`추적 오류 · ${error.message}`); }
  }
  draw();
}

for (const [key, title, min, max, step] of controls) {
  const label = document.createElement('label');
  const slider = document.createElement('input');
  const value = document.createElement('output');
  Object.assign(slider, {type: 'range', min, max, step, value: config[key]});
  value.value = config[key];
  label.append(title, slider, value);
  $('settings').append(label);
  slider.addEventListener('input', () => {
    config[key] = Number(slider.value);
    value.value = slider.value;
    if (key === 'delay') reset();
    if (key === 'x' || key === 'y') skin = skinColor(art, config);
  });
}

$('start').addEventListener('click', start);
$('stop').addEventListener('click', () => { stop(); report('카메라 종료'); });
$('reset').addEventListener('click', reset);
$('full').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else { await document.documentElement.requestFullscreen(); panel.hidden = true; }
  } catch (error) { report(error.message); }
});
$('art').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  try { await loadArt(url); reset(); }
  catch (error) { report(error.message); }
  finally { URL.revokeObjectURL(url); }
});
addEventListener('keydown', event => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  switch (event.key.toLowerCase()) {
    case 'h': panel.hidden = !panel.hidden; break;
    case 'r': reset(); break;
    case 's': stop(); report('카메라 종료'); break;
  }
});
addEventListener('pagehide', () => {
  stop();
  tracker?.close();
  tracker = undefined;
});
document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
navigator.mediaDevices?.addEventListener('devicechange', () => refreshCameras().catch(() => {}));
refreshCameras().catch(() => {});
loadArt(config.image).catch(() => report('캐릭터 이미지를 불러올 수 없습니다.'));
requestAnimationFrame(frame);
