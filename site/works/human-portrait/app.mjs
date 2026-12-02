import { EyeComposite } from "../dokkaebi/lib/eye-composite.mjs?v=scene-polish";
import { Gaze } from "../dokkaebi/lib/gaze.js?v=2.3.1";
import { Audience, frameInterval, lostMs } from "./audience.mjs";
import { prepareGwan } from "./gwan.mjs?v=flow-motion";

import { Interaction } from "./interaction.mjs";
import { options, mountSettings } from "./motion-controls.mjs";

const $ = id => document.getElementById(id);
const clock = () => performance.now();
const video = $("camera");
const portrait = $("portrait");
const panel = $("operator");
const key = "gogwandaemyeon-human-portrait-v1";
const gaze = new Gaze();
const audience = new Audience();
const motion = new Interaction();
let simulation = null, autoAt = null, simulated = false, simStage = 0, metrics, candidates = [], frameCount = 0, fps = 0, nextFPS = 0;
mountSettings($("motion-controls"));
const controls = ["cameraSelect", "mirror", "priority", "zone", "minWidth", "portraitMode",
  "gazeGain", "gazeSmooth", "gazeHold", "gwanRange", "humanRange", "haunt"];
const errors = {
  NotAllowedError: "카메라 권한을 허용한 뒤 다시 시작해 주세요.",
  NotFoundError: "연결된 카메라가 없습니다. 마우스 시연을 선택할 수 있습니다.",
  NotReadableError: "카메라를 열 수 없습니다. 카메라를 사용하는 다른 앱을 확인해 주세요.",
  OverconstrainedError: "선택한 카메라를 사용할 수 없습니다. 기본 카메라로 시도해 주세요.",
};

let eyes = [], stream, worker, workerReady = false, ready = false;
let mode = "idle", cameraNote = "연결 전", token = 0, startTimer, noticeTimer;
let busy = false, submittedAt = 0, captureTime = -1, frameAt = 0, requestAt = -Infinity;
let videoTime = -1, average = 0, lastPanel = -Infinity, lastTick = clock(), lastShift = Infinity;
let mouseX = null, cameraId = "";
let gwanDraw, portraitMode, responseFrom = null, heldX = null, movedAt = 0, lastLead = -Infinity;

function settingNumber(id) {
  const field = $(id);
  return Math.min(+field.max, Math.max(+field.min, Number.isFinite(field.valueAsNumber) ? field.valueAsNumber : +field.defaultValue));
}

function observeGaze(x, now) {
  if (responseFrom === null || Math.abs(x - responseFrom) >= .014) {
    const movement = responseFrom === null ? 0 : x - responseFrom;
    responseFrom = x; movedAt = now; heldX = x;
    if ($("haunt").checked && Math.abs(movement) > .12 && now - lastLead > 8500) {
      heldX = Math.max(0, Math.min(1, x + Math.sign(movement) * .012));
      lastLead = now;
    }
  }
  if (now - movedAt >= ($("haunt").checked ? 55 : 0)) gaze.observe(now - lastLead < 160 ? heldX : responseFrom, now);
}

function settings() {
  cameraId = $("cameraSelect").value;
  const choice = $("portraitMode").value;
  if (choice !== portraitMode) {
    portraitMode = choice; gaze.reset(); responseFrom = null; lastShift = Infinity;
    document.body.classList.toggle("gwan-mode", choice === "gwan");
    $("gwan").hidden = choice !== "gwan";
    $("startPortraitMode").value = choice;
    $("portraitTitle").textContent = choice === "gwan" ? "고관대면" : "인물 영정";
  }
  gaze.configure({ hold: settingNumber("gazeHold") / 1000, smoothing: settingNumber("gazeSmooth") / 1000,
    sensitivity: settingNumber("gazeGain"), deadband: .012, returnTime: 1.1 });
  audience.configure({
    zone: Number($("zone").value) / 100,
    minWidth: Number($("minWidth").value) / 100,
    priority: $("priority").value,
  });
  $("zoneValue").textContent = `${$("zone").value}%`;
  $("minWidthValue").textContent = `${$("minWidth").value}%`;
  $("aimZone").style.width = $("zoneValue").textContent;
}

function loadSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    for (const id of controls) {
      const el = $(id);
      if (id === "cameraSelect" && typeof stored[id] === "string") {
        cameraId = stored[id].slice(0, 300);
        el.append(new Option("저장된 카메라", cameraId));
        el.value = cameraId;
      } else if (el.type === "checkbox" && typeof stored[id] === "boolean") el.checked = stored[id];
      else if (typeof stored[id] === "number" || id === "priority" && ["nearest", "center"].includes(stored[id]) ||
        id === "portraitMode" && ["gwan", "human"].includes(stored[id])) el.value = stored[id];
    }
  } catch {}
}
for (const id of controls) $(id).addEventListener("change", () => {
  settings();
  if (id === "mirror") gaze.reset();
  try {
    const values = Object.fromEntries(controls.map(name => {
      const el = $(name);
      return [name, el.type === "checkbox" ? el.checked : ["number", "range"].includes(el.type) ? settingNumber(name) : el.value];
    }));
    localStorage.setItem(key, JSON.stringify(values));
  } catch {}
});
$("startPortraitMode").onchange = event => {
  $("portraitMode").value = event.target.value;
  $("portraitMode").dispatchEvent(new Event("change"));
};
$("zone").addEventListener("input", settings);
$("minWidth").addEventListener("input", settings);
loadSettings();
settings();

function showPanel(open) {
  panel.hidden = !open;
  document.body.classList.toggle("operator-open", open);
  if (open) drawPanel(clock(), gaze.value);
}
function enter() {
  clearTimeout(startTimer);
  $("startScreen").hidden = true;
  $("cancelCamera").hidden = true;
  document.body.classList.add("started");
}
function stopInput(note = "연결 전") {
  token++;
  clearTimeout(startTimer);
  worker?.terminate();
  worker = null;
  workerReady = false;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.pause();
  video.srcObject = null;
  busy = false;
  mode = "idle";
  cameraNote = note;
  requestAt = -Infinity;
  captureTime = videoTime = -1;
  average = 0;
  mouseX = null;
  responseFrom = null;
  gaze.reset();
  audience.reset();
  motion.reset(); simulation = null; simulated = false; autoAt = null; candidates = [];
  $("startCamera").disabled = $("reconnectCamera").disabled = !ready;
  $("cancelCamera").hidden = true;
}
function welcome(message) {
  document.body.classList.remove("started");
  $("startScreen").hidden = false;
  $("startupStatus").textContent = message;
}
function fail(message) {
  stopInput(message);
  welcome(message);
  showPanel(false);
}

async function refreshCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(item => item.kind === "videoinput");
    const select = $("cameraSelect");
    select.replaceChildren(new Option("기본 카메라", ""));
    for (const [index, camera] of cameras.entries()) {
      if (camera.deviceId && camera.deviceId !== "default") select.append(new Option(camera.label || `카메라 ${index + 1}`, camera.deviceId));
    }
    if (cameraId && ![...select.options].some(option => option.value === cameraId)) {
      select.append(new Option("이전 카메라", cameraId));
    }
    select.value = cameraId;
  } catch {}
}

async function openCamera() {
  if (!ready) return;
  stopInput("권한 확인 중");
  showPanel(false);
  welcome("브라우저에서 카메라 권한을 허용해 주세요.");
  mode = "camera";
  $("startCamera").disabled = $("reconnectCamera").disabled = true;
  $("cancelCamera").hidden = false;
  const active = token;
  startTimer = setTimeout(() => fail("카메라 또는 분석 도구 연결 시간이 초과됐습니다."), 40000);
  try {
    if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      fail("카메라는 HTTPS 또는 localhost 주소에서 열 수 있습니다.");
      return;
    }
    const input = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { ...(cameraId ? { deviceId: { exact: cameraId } } : {}),
        width: { ideal: options.resolution }, height: { ideal: Math.round(options.resolution * 9 / 16) }, frameRate: { ideal: 24, max: 30 } },
    });
    if (active !== token) {
      input.getTracks().forEach(track => track.stop());
      return;
    }
    stream = input;
    video.srcObject = input;
    const [track] = input.getVideoTracks();
    track.addEventListener("ended", () => {
      if (active === token) fail("카메라 연결이 끊겼습니다. 다시 연결하거나 마우스로 시연할 수 있습니다.");
    }, { once: true });
    await video.play();
    if (active !== token) return;
    frameAt = clock();
    await refreshCameras();
    if (active !== token) return;
    cameraNote = "분석 도구 준비 중";
    $("startupStatus").textContent = "카메라가 연결됐습니다. 첫 화면을 분석하고 있습니다.";
    worker = new Worker(new URL("./vision.js", import.meta.url));
    worker.onmessage = event => receive(event.data, active);
    worker.onerror = () => {
      if (active === token) fail("카메라 분석 도구를 시작하지 못했습니다.");
    };
    worker.postMessage({ type: "init" });
  } catch (error) {
    if (active === token) fail(errors[error.name] ?? "카메라를 시작하지 못했습니다.");
  }
}

function receive(result, active) {
  if (active !== token) return;
  if (result.type === "ready") {
    workerReady = true;
    return;
  }
  busy = false;
  if (result.type === "error" || result.type === "frame-error") {
    fail("카메라 분석을 계속할 수 없습니다. 다시 연결하거나 마우스 시연을 선택해 주세요.");
    return;
  }
  if (result.type !== "result") return;
  average = average ? average * .8 + result.inferenceMs * .2 : result.inferenceMs;
  if (!$("startScreen").hidden) {
    enter();
    $("reconnectCamera").disabled = false;
  }
  const dark = result.light?.unusable;
  const dim = result.light?.gamma < .995;
  const old = clock() - result.sourceMs > 750;
  const lowResolution = video.videoHeight < 360;
  const limitations = [
    dark ? "영상이 너무 어두움" : dim ? "저조도 보정" : "",
    lowResolution ? "낮은 해상도" : "",
    old ? "분석 지연" : "",
    result.posed ? "몸통 보조" : "",
  ].filter(Boolean);
  cameraNote = `${video.videoWidth}×${video.videoHeight}` + (limitations.length ? ` · ${limitations.join(" · ")}` : "");
  candidates = dark || old ? [] : result.faces.filter(item =>
    item.score >= options.sensitivity && item.y >= options.roiTop && item.y <= options.roiBottom);
  const selected = audience.update(candidates, result.sourceMs);
  if (selected) observeGaze($("mirror").checked ? 1 - selected.x : selected.x, result.sourceMs);
}

async function analyze(now) {
  if (!workerReady || busy || document.hidden || video.readyState < 2 ||
      video.currentTime === captureTime || now - requestAt < frameInterval(average)) return;
  busy = true;
  submittedAt = requestAt = now;
  captureTime = video.currentTime;
  const active = token;
  try {
    const size = Math.min(640, video.videoWidth);
    const bitmap = await createImageBitmap(video, { resizeWidth: size,
      resizeHeight: Math.max(1, Math.round(video.videoHeight * size / video.videoWidth)), resizeQuality: "high" });
    if (active !== token || !worker) {
      bitmap.close();
      return;
    }
    const target = audience.current;
    worker.postMessage({
      type: "frame", bitmap, sourceMs: now, zone: audience.zone, minWidth: audience.minWidth,
      target: target ? { x: target.x, y: target.y, w: target.w, h: target.h } : null,
    }, [bitmap]);
  } catch {
    if (active === token) fail("카메라 화면을 읽을 수 없습니다. 다시 연결해 주세요.");
  }
}
function drawPanel(now, position) {
  if (panel.hidden) return;
  $("inputStatus").textContent = { camera: "카메라", demo: "마우스 시연", idle: "대기" }[mode];
  $("cameraStatus").textContent = cameraNote;
  $("viewStatus").textContent = audience.status;
  $("viewCount").textContent = audience.count;
  $("selectionCount").textContent = audience.selections;
  $("gazeValue").textContent = position.toFixed(3);
  $("sampleRate").textContent = mode === "camera" && average ? `${Math.round(frameInterval(average))}ms` : "—";
  if (metrics) {
    const person = audience.current;
    $("motion-status").textContent = [
      metrics.state, metrics.present ? '관객 입력 있음' : '관객 입력 없음', '거리 ' + metrics.proximity.toFixed(2),
      '확대 ' + metrics.zoom.toFixed(2), '동공 ' + metrics.x.toFixed(2) + ', ' + metrics.y.toFixed(2),
      '기울기 ' + metrics.roll.toFixed(1) + '°', metrics.memory,
      mode === 'camera' ? (workerReady ? '모델 준비' : '모델 대기') + ' · 카메라 ' + fps + ' FPS · 추론 ' +
        (average ? (1000/frameInterval(average)).toFixed(1) + ' FPS / ' + average.toFixed(0)+'ms' : '—') +
        (person ? ' · 위치 ' + person.x.toFixed(2)+', '+person.y.toFixed(2)+' · 신뢰도 '+person.score.toFixed(2) : '') : '',
      gwanDraw?.hasMotion() ? '좌우 영상 준비' : '좌우 영상 대기',
    ].filter(Boolean).join(' · ');
  }
  const preview = $("motion-preview");
  preview.hidden = !options.debugCamera || mode !== "camera" || video.readyState < 2;
  if (!preview.hidden) {
    const ctx=preview.getContext("2d"), w=preview.width, h=preview.height;
    ctx.save();
    if ($("mirror").checked) { ctx.translate(w,0); ctx.scale(-1,1); }
    ctx.drawImage(video,0,0,w,h); ctx.strokeStyle="#86b47c";
    ctx.strokeRect((1-audience.zone)*w/2,options.roiTop*h,audience.zone*w,(options.roiBottom-options.roiTop)*h);
    ctx.strokeStyle="#dbc17d";
    for (const {x,y,w:width,h:height} of candidates) ctx.strokeRect((x-width/2)*w,(y-height/2)*h,width*w,height*h);
    ctx.restore();
  }
  const dot = $("aimDot");
  const selected = audience.current;
  dot.hidden = !selected || now - selected.at > lostMs;
  if (!dot.hidden) dot.style.left = `${($("mirror").checked ? 1 - selected.x : selected.x) * 100}%`;
}
function loop(now) {
  const dt = (now - lastTick) / 1000;
  lastTick = now;
  if (mode === "demo" && mouseX !== null) observeGaze(mouseX, now);
  if (mode === "camera" && stream && !document.hidden) {
    if (video.currentTime !== videoTime) {
      videoTime = video.currentTime;
      frameAt = now; frameCount++;
      if (now >= nextFPS) { fps=frameCount; frameCount=0; nextFPS=now+1000; }
    }
    if (now - frameAt > 3200 || busy && now - submittedAt > 3800) {
      fail("카메라 입력이 멈췄습니다. 연결 상태를 확인해 주세요.");
    } else analyze(now);
  }
  const position = gaze.step(now, dt);
  if (portraitMode === "gwan" && gwanDraw) {
    const cfg = {...options, gazeGain:settingNumber("gazeGain"), gazeSmooth:settingNumber("gazeSmooth")};
    const selected = audience.current;
    const mirrored = $("mirror").checked;
    let sample = mode === "camera" && selected ? {
      at:selected.at, x:mirrored ? 1-selected.x : selected.x, y:selected.y,
      size:selected.kind === "body" ? Math.min(.35, selected.w * .68) : selected.w,
      roll:Number.isFinite(selected.roll) ? selected.roll * (mirrored ? -1 : 1) : null,
    } : null;
    if (mode === "demo") {
      if (autoAt !== null) {
        const t=(now-autoAt)/1000;
        simulation = t>2 && t<16 ? {x:.5 + .24*Math.sin(t*1.2),y:.5 + .12*Math.sin(t*.8),
          n:Math.min(.94,(t-2)/6),roll:t>7?Math.sin(t*1.8)*10:0,yaw:t>7?Math.sin(t)*.6:0} : null;
        if (t>25) autoAt=null;
      }
      if (simulation) sample={...simulation,at:now,size:cfg.far+simulation.n*(cfg.near-cfg.far)};
      else if (!simulated && mouseX !== null) sample={x:mouseX,y:.5,size:cfg.far,at:now};
    }
    metrics=motion.step(now,dt,sample,cfg);
    const stage=$("gwan"), range=settingNumber("gwanRange");
    stage.dataset.phase=metrics.state;
    stage.dataset.zoom=metrics.zoom.toFixed(3);
    stage.style.transform=`translate(${cfg.offsetX}%,${cfg.offsetY}%) scale(${(cfg.baseSize*metrics.zoom).toFixed(4)}) rotate(${metrics.roll.toFixed(3)}deg)`;
    gwanDraw.pose(metrics.yaw);
    gwanDraw(metrics.x*range, metrics.y*range*.34, [cfg.leftX,cfg.leftY,cfg.rightX,cfg.rightY]);
  } else {
    const shift=position*settingNumber("humanRange");
    if (Math.abs(shift-lastShift)>.02 || shift===0 && lastShift!==0) {
      for (const eye of eyes) eye.draw(shift);
      lastShift=shift;
    }
  }
  if (now - lastPanel > 200) {
    drawPanel(now, position);
    lastPanel = now;
  }
  requestAnimationFrame(loop);
}

function startDemo() {
  if (!ready) return;
  stopInput();
  mode = "demo";
  showPanel(false);
  enter();
}
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    clearTimeout(noticeTimer);
    $("notice").textContent = "전체화면은 Chrome의 F11 키로 열 수 있습니다.";
    $("notice").hidden = false;
    noticeTimer = setTimeout(() => $("notice").hidden = true, 4400);
  }
}
const reset = () => { gaze.reset(); audience.reset(); motion.reset(); responseFrom = null; };
function simMode() {
  if (!ready) return false;
  if (mode !== "demo") { stopInput(); mode="demo"; }
  if (portraitMode !== "gwan") { $("portraitMode").value="gwan"; settings(); }
  simulated=true; enter(); return true;
}
function simRead() {
  return {x:+$("sim-x").value,y:+$("sim-y").value,n:+$("sim-near").value,
    roll:+$("sim-roll").value,yaw:+$("sim-yaw").value};
}
$("sim-enter").onclick=()=>{ if (simMode()) {autoAt=null; simulation=simRead();} };
$("sim-leave").onclick=()=>{ if (simMode()) {autoAt=null; simulation=null;} };
$("sim-reset").onclick=()=>{ if (simMode()) {autoAt=null; simulation=null; simStage=0; reset();} };
$("sim-auto").onclick=()=>{ if (simMode()) {reset(); autoAt=clock(); showPanel(false);} };
$("sim-next").onclick=()=>{
  if (!simMode()) return;
  autoAt=null; simStage=(simStage+1)%5;
  simulation=[
    null,{x:.5,y:.5,n:.13,roll:0,yaw:0},{x:.32,y:.45,n:.85,roll:0,yaw:0},
    {x:.67,y:.58,n:.87,roll:11,yaw:.5},null
  ][simStage];
};
for(const id of ["x","y","near","roll","yaw"]) $("sim-"+id).oninput=()=>{
  if (simMode()) {autoAt=null; simulation=simRead();}
};
$("startCamera").onclick = $("reconnectCamera").onclick = openCamera;
$("startDemo").onclick = startDemo;
$("cancelCamera").onclick = $("stopCamera").onclick = () => {
  stopInput();
  showPanel(false);
  welcome("카메라 또는 마우스 시연을 선택하세요.");
};
$("fullscreen").onclick = fullscreen;
$("operatorFull").onclick = fullscreen;
$("operatorDemo").onclick = startDemo;
$("operatorHandle").onclick = () => showPanel(true);
$("closeOperator").onclick = () => showPanel(false);
$("resetGaze").onclick = reset;
addEventListener("keydown", event => {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
  switch (event.key.toLowerCase()) {
    case "d": showPanel(panel.hidden); break;
    case "f": fullscreen(); break;
    case "r": reset(); break;
    case "escape": showPanel(false); break;
  }
});
addEventListener("pointermove", event => {
  if (mode === "demo") mouseX = event.target.closest?.("#operator") ? null : event.clientX / innerWidth;
}, { passive: true });
document.addEventListener("pointerout", event => { if (!event.relatedTarget) mouseX = null; });
addEventListener("blur", () => { mouseX = null; });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    frameAt = submittedAt = clock();
    lastTick = frameAt;
  }
});
addEventListener("pagehide", () => stopInput());
addEventListener("pageshow", event => {
  if (event.persisted) welcome("카메라 또는 마우스 시연을 선택하세요.");
});
navigator.mediaDevices?.addEventListener("devicechange", refreshCameras);
refreshCameras();

try {
  const [config] = await Promise.all([fetch("./assets/eyes.json?v=scene-polish"), portrait.decode()]);
  if (!config.ok) throw new Error("눈 영역 파일을 열 수 없습니다.");
  const calibration = await config.json();
  eyes = calibration.eyes.map(eye => new EyeComposite($(`${eye.id}Eye`), portrait, eye, calibration));
  try {
    const original = new Image();
    original.src = new URL("./assets/gwan-flow-neutral.webp", import.meta.url);
    gwanDraw = await prepareGwan($("gwan"), original);
  } catch (error) {
    for (const id of ["portraitMode", "startPortraitMode"]) $(id).querySelector('[value="gwan"]').disabled = true;
    $("portraitMode").value = "human";
    settings();
    cameraNote = error.message;
  }
  ready = true;
  $("startCamera").disabled = $("startDemo").disabled = $("reconnectCamera").disabled = false;
  welcome(gwanDraw ? "전시 이미지를 고르고 시작하세요." : "고관대면 이미지를 불러오지 못했습니다. 인물 영정으로 시연할 수 있습니다.");
} catch {
  welcome(location.protocol === "file:" ? "이 작품을 localhost나 HTTPS 주소에서 열어 주세요." : "영정 파일을 불러오지 못했습니다.");
}
requestAnimationFrame(loop);
if (new URLSearchParams(location.search).has("simulation")) showPanel(true);
