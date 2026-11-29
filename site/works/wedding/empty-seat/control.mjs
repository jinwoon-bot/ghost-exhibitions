import {CameraInput} from './camera.mjs';
import {Occupancy, poseVote} from './occupancy.mjs';
import {Sequence, clamp, defaults, heartbeatMs, normalizeSettings, now, settingsKey, snapshotKey, staleMs, visiblePhase} from './core.mjs';
import {verifyMedia} from './projection.mjs';

const modes = {auto: '자동 감지', manual: '수동 조작', once: '1회 재생'};
const phases = {idle: '대기', candidate: '착석 확인', seated_wait: '착석 후 2초 대기', appearing: '등장',
  revealing: '얼굴 공개', gazing: '응시', leaning: '안쪽으로 기울임', holding: '호흡 · 착석 유지', exiting: '퇴장'};
const formats = {hd: '720p/30', sd: '480p/15', native: '장치 기본값'};
const messages = {
  uncalibrated: '의자 영역을 맞춘 다음 빈 의자를 보정하세요.', calibrated: '빈 의자 보정 완료 · 자동 감지 중',
  'calibration-dark': '빈 의자에서 충분한 영상 신호가 없습니다. 의자 조명을 밝히고 다시 보정하세요.',
  'calibration-motion': '보정 중 영상이 크게 바뀌었습니다. 의자를 비운 상태에서 다시 보정하세요.',
  'dim-fallback': '저조도 간이 감지 중 · 가방이나 다른 물체를 사람과 혼동할 수 있습니다.',
  dark: '의자 영상이 너무 어둡습니다. 자동 감지를 보류합니다.',
  exposure: '조명이 크게 바뀌었습니다. 자동 감지를 보류합니다.',
  'pose-wait': '착석 자세 확인 중 · 머리, 엉덩이, 무릎이 카메라에 보이게 배치하세요.',
  tracking: '자동 감지 중',
};

const currentSettings = () => {
  try { return normalizeSettings(JSON.parse(localStorage.getItem(settingsKey))); }
  catch { return normalizeSettings(); }
};

function fields(container, definitions, changed) {
  const inputs = {};
  for (const [key, text, min, max, step] of definitions) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    label.textContent = text;
    input.type = 'number';
    Object.assign(input, {min, max, step});
    label.append(input);
    container.append(label);
    input.addEventListener('change', () => changed(key, input.valueAsNumber));
    inputs[key] = input;
  }
  return value => {
    for (const [key, input] of Object.entries(inputs)) input.value = String(Math.round(value[key] * 1000) / 1000);
  };
}

export function runControl(media, channel) {
  const node = id => document.getElementById(id);
  const root = node('control');
  document.body.classList.add('operating');
  root.hidden = false;
  const device = node('device');
  const video = node('camera');
  const frame = node('camera-frame');
  const roiOutline = node('roi-box');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', {willReadFrequently: true});
  const projectors = new Map();
  const projectorButtons = [...root.querySelectorAll('[data-view]')];
  let settings = currentSettings();
  const occupancy = new Occupancy(settings);
  let revision = crypto.randomUUID(), permitOutput = false, ownsControl = false, useStills = false;
  let cameraWanted = false, cameraStatus = 'off', seen = null, cameraInfo = {}, notice = '', lastCapture = -Infinity, connectedAt = 0;
  let poseWorker, poseReady = false, poseBusy = false, poseState = '', poseResult, poseErrors = 0, lastPose = -Infinity;
  let releaseControl, frameLost = false, disconnectTimer, manualInhibit = false, restartAt = null, cameraCalibrated = false;
  let lastSnapshotAt = -Infinity, lastMediaError = '', preservedWarning = '', framerate = 0, screenWindowId = 0;
  const sequence = new Sequence(state => {
    record(phases[state.phase]);
    renderState();
    publish();
  });

  function record(text) {
    const entry = document.createElement('li');
    const date = document.createElement('time');
    date.textContent = new Date().toLocaleTimeString('ko-KR', {hour12: false});
    entry.append(date, document.createTextNode(text));
    node('log').prepend(entry);
    if (node('log').children.length > 50) node('log').lastElementChild.remove();
  }

  function publish() {
    if (!ownsControl) return;
    const at = now();
    lastSnapshotAt = at;
    const snapshot = {type: 'snapshot', at, revision, settings, state: sequence.state,
      preview: useStills, blackout: sequence.blackout || (!permitOutput && !useStills)};
    channel.postMessage(snapshot);
    try { localStorage.setItem(snapshotKey, JSON.stringify(snapshot)); } catch { /* BroadcastChannel remains active. */ }
  }

  function renderState() {
    const phase = node('phase');
    phase.textContent = sequence.blackout ? '암전' : phases[sequence.state.phase];
    phase.dataset.active = String(visiblePhase(sequence.state.phase));
    phase.dataset.blackout = String(sequence.blackout);
    node('mode').textContent = modes[sequence.mode];
    const canStart = (permitOutput || useStills) && !sequence.blackout;
    for (const id of ['seat', 'once', 'restart']) node(id).disabled = !canStart;
  }

  function blackout() {
    if (!ownsControl) { channel.postMessage({type: 'blackout'}); return; }
    manualInhibit = true;
    restartAt = null;
    sequence.reset(now(), true);
    record('운영자 암전');
    renderState();
    publish();
  }

  function reset() {
    restartAt = null;
    manualInhibit = Boolean(seen?.occupied);
    sequence.reset(now());
    channel.postMessage({type: 'clear-projector-errors'});
    lastMediaError = '';
    record('상태 초기화 · 암전 해제');
    renderState();
    publish();
  }

  function manual(mode) {
    if ((!permitOutput && !useStills) || sequence.blackout) return;
    manualInhibit = true;
    if (!sequence.seat(now(), mode) && visiblePhase(sequence.state.phase)) {
      sequence.mode = mode;
      renderState();
    }
  }

  async function listCameras() {
    try {
      const entries = await camera.devices();
      const selected = device.value;
      device.replaceChildren(new Option('기본 카메라', ''));
      entries.forEach((entry, index) => device.add(new Option(entry.label || `카메라 ${index + 1}`, entry.deviceId)));
      if (entries.some(entry => entry.deviceId === selected)) device.value = selected;
      return entries;
    } catch { return []; }
  }

  function stopPose() {
    const worker = poseWorker;
    poseWorker = null;
    worker?.terminate();
    poseReady = false;
    poseBusy = false;
    poseResult = null;
    poseState = '';
    poseErrors = 0;
    lastPose = -Infinity;
  }

  function startPose() {
    stopPose();
    if (!settings.poseFilter) return;
    poseState = '자세 분석 준비 중';
    const failed = () => {
      stopPose();
      poseState = '자세 분석을 시작할 수 없습니다. 자세 확인을 끄거나 수동 조작을 사용하세요.';
      record('자세 분석 중단');
    };
    try {
      const worker = new Worker(new URL('./pose-worker.js', import.meta.url));
      poseWorker = worker;
      worker.onerror = failed;
      worker.onmessage = ({data}) => {
        if (worker !== poseWorker) return;
        if (data.type === 'ready') { poseReady = true; poseState = ''; }
        if (data.type === 'error' || (data.type === 'frame-error' && ++poseErrors >= 3)) failed();
        if (data.type === 'pose' || data.type === 'frame-error') poseBusy = false;
        if (data.type === 'pose') {
          poseErrors = 0;
          poseResult = data.poses.length ? {at: data.source, seated: poseVote(data.poses, settings.roi, settings.mirror)} : null;
        }
      };
      worker.postMessage({type: 'init'});
    } catch { failed(); }
  }

  async function samplePose(time) {
    if (!poseReady || poseBusy || time - lastPose < 240 || document.hidden) return;
    poseBusy = true;
    lastPose = time;
    const worker = poseWorker;
    try {
      const width = Math.min(video.videoWidth, 400);
      const bitmap = await createImageBitmap(video, {resizeWidth: width, resizeHeight: Math.round(width * video.videoHeight / video.videoWidth), resizeQuality: 'low'});
      if (worker !== poseWorker) { bitmap.close(); return; }
      worker.postMessage({type: 'frame', source: time, bitmap}, [bitmap]);
    } catch { if (worker === poseWorker) poseBusy = false; }
  }

  function ignoreAuto() {
    if (sequence.mode === 'auto') sequence.leave(now());
    seen = null;
  }

  function reportCamera(info) {
    cameraStatus = info.status;
    cameraInfo = info;
    notice = info.message ?? '';
    preservedWarning = '';
    node('camera-status').textContent = {live: '연결됨', off: '꺼짐', requesting: '연결 중', lost: '연결 끊김', error: '오류'}[info.status];
    node('camera-status').dataset.live = String(info.status === 'live');
    node('calibrate').disabled = info.status !== 'live';
    node('camera-start').disabled = info.status === 'requesting';
    node('camera-stop').disabled = info.status === 'off';
    node('camera-placeholder').hidden = info.status === 'live';
    frameLost = false;
    framerate = 0;
    lastCapture = -Infinity;
    cameraCalibrated = false;
    occupancy.invalidate();
    canvas.width = canvas.height = 1;
    ignoreAuto();
    if (info.status === 'live') {
      connectedAt = performance.now();
      const ratio = (info.actual.width || video.videoWidth) / (info.actual.height || video.videoHeight);
      if (Number.isFinite(ratio) && ratio > 0) frame.style.aspectRatio = String(ratio);
      startPose();
      listCameras();
      record(`카메라 연결 · ${info.label || '기본 장치'}`);
    } else stopPose();
    if (notice) record(notice);
    displayCamera();
  }

  function diagnose(result) {
    if (['calibration-dark', 'calibration-motion'].includes(result.status)) preservedWarning = messages[result.status];
    if (result.status === 'calibrated') { cameraCalibrated = true; preservedWarning = ''; record(messages.calibrated); }
    if (!seen?.occupied && result.occupied) record('착석 확인');
    if (seen?.occupied && !result.occupied) record('이탈 확인');
    seen = result;
    if (!result.occupied && !result.suspended) manualInhibit = false;
    applyAuto();
  }

  function applyAuto() {
    if (sequence.mode !== 'auto' || sequence.blackout || !seen || (!permitOutput && !useStills)) return;
    if (seen.suspended) {
      if (!seen.occupied || sequence.state.phase === 'seated_wait') sequence.leave(now());
      return;
    }
    if (manualInhibit) return;
    if (!seen.occupied && !seen.candidate && !['idle', 'candidate'].includes(sequence.state.phase)) sequence.leave(now());
    else {
      sequence.candidate(seen.candidate, now());
      if (seen.occupied) sequence.seat(now());
    }
  }

  const camera = new CameraInput(video, reportCamera, time => {
    if (time - lastCapture < 105 || video.videoWidth < 1) return;
    lastCapture = time;
    if (frameLost) {
      frameLost = false;
      occupancy.invalidate();
      cameraCalibrated = false;
      record('영상 복구 · 빈 의자 재보정 필요');
    }
    const height = Math.max(40, Math.round(160 * video.videoHeight / video.videoWidth));
    if (canvas.width !== 160 || canvas.height !== height) { canvas.width = 160; canvas.height = height; }
    context.setTransform(settings.mirror ? -1 : 1, 0, 0, 1, settings.mirror ? 160 : 0, 0);
    context.drawImage(video, 0, 0, 160, height);
    const rgba = context.getImageData(0, 0, 160, height).data;
    const luma = new Uint8Array(160 * height);
    for (let i = 0, k = 0; i < luma.length; i++, k += 4) luma[i] = (77 * rgba[k] + 150 * rgba[k + 1] + 29 * rgba[k + 2]) >> 8;
    const result = occupancy.sample(luma, 160, height, time, poseResult);
    if (result) diagnose(result);
    if ((cameraCalibrated || result?.status === 'calibrating') && settings.poseFilter) samplePose(time);
  });

  function beginCamera() {
    cameraWanted = true;
    camera.start(device.value, settings.quality);
  }

  function displayCamera() {
    const cameraMessage = node('camera-message');
    framerate = camera.fps();
    if (cameraStatus === 'live') {
      const {requested, actual, label} = cameraInfo;
      node('camera-format').textContent = `${requested.map(key => formats[key]).join(' → ')} / ${actual.width ?? '?'}×${actual.height ?? '?'} · ${actual.frameRate ?? '?'} fps 장치 · ${framerate ? framerate.toFixed(1) : '–'} fps 실측`;
      const status = frameLost ? '영상 프레임이 멈췄습니다. 자동 감지를 중지했습니다.' : preservedWarning ||
        (seen?.status === 'calibrating' ? `빈 의자 보정 중 · ${Math.round(seen.progress * 100)}%` : messages[seen?.status] ?? messages.uncalibrated);
      const fpsMessage = framerate > 0 && framerate < 9 ? ' · 저속 카메라' : '';
      cameraMessage.textContent = [label, status + fpsMessage, poseState].filter(Boolean).join(' · ');
    } else {
      node('camera-format').textContent = '–';
      cameraMessage.textContent = notice || (cameraStatus === 'requesting' ? '브라우저 카메라 권한을 기다리는 중입니다.' : '카메라 원본 영상은 저장되지 않습니다.');
    }
    node('confidence').textContent = seen ? `${Math.round(seen.score * 100)}%` : '–';
    node('confidence-meter').value = seen?.score ?? 0;
    node('brightness').textContent = seen ? `${seen.brightness.toFixed(1)} / 255` : '–';
  }

  function drawRoi(roi = settings.roi) {
    Object.assign(roiOutline.style, {left: `${roi.x * 100}%`, top: `${roi.y * 100}%`,
      width: `${roi.w * 100}%`, height: `${roi.h * 100}%`});
  }

  function updateSettings(value, freshBackground = false) {
    settings = normalizeSettings(value);
    revision = crypto.randomUUID();
    occupancy.settings = settings;
    if (freshBackground) {
      occupancy.invalidate();
      cameraCalibrated = false;
      preservedWarning = '';
      ignoreAuto();
    }
    try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch { /* Current tab still operates. */ }
    syncForm();
    publish();
  }

  const roiFields = fields(node('roi-fields'), [['x','왼쪽',0,1,.01], ['y','위쪽',0,1,.01],
    ['w','너비',.15,1,.01], ['h','높이',.15,1,.01]], (key, value) => updateSettings({...settings, roi: {...settings.roi, [key]: value}}, true));
  const detectFields = fields(node('detect-fields'), [['enter','착석 기준',.3,.9,.01], ['exit','이탈 기준',.1,.72,.01],
    ['enterMs','착석 확인 (ms)',300,3500,50], ['exitMs','이탈 확인 (ms)',350,3500,50], ['lowLight','저조도 민감도',0,1,.05]],
  (key, value) => updateSettings({...settings, [key]: value}));
  const layoutView = node('layout-view'), layoutActor = node('layout-actor');
  const layoutFields = fields(node('layout-fields'), [['x','가로 중심 (%)',3,97,1], ['y','세로 중심 (%)',4,96,1],
    ['scale','크기 (%)',10,100,1], ['brightness','밝기 (%)',15,100,1]], (key, value) => {
    const layout = structuredClone(settings.layout);
    layout[layoutView.value][layoutActor.value][key] = value;
    updateSettings({...settings, layout});
  });
  const syncLayout = () => layoutFields(settings.layout[layoutView.value][layoutActor.value]);
  function syncForm() {
    node('quality').value = settings.quality;
    node('mirror').checked = settings.mirror;
    node('pose-filter').checked = settings.poseFilter;
    node('swap').checked = settings.swap;
    video.classList.toggle('mirror', settings.mirror);
    drawRoi();
    roiFields(settings.roi);
    detectFields(settings);
    syncLayout();
  }

  const bind = (id, event, callback) => node(id).addEventListener(event, callback);
  bind('quality', 'change', event => { updateSettings({...settings, quality: event.target.value}); if (cameraWanted) beginCamera(); });
  bind('device', 'change', () => { if (cameraWanted) beginCamera(); });
  bind('layout-view', 'change', syncLayout);
  bind('layout-actor', 'change', syncLayout);
  bind('swap', 'change', event => updateSettings({...settings, swap: event.target.checked}));
  bind('mirror', 'change', event => updateSettings({...settings, mirror: event.target.checked}, true));
  bind('pose-filter', 'change', event => {
    updateSettings({...settings, poseFilter: event.target.checked});
    if (cameraStatus === 'live') startPose();
  });
  bind('camera-start', 'click', beginCamera);
  bind('camera-stop', 'click', () => { cameraWanted = false; camera.stop(); reportCamera({status: 'off'}); });
  bind('calibrate', 'click', () => {
    ignoreAuto();
    occupancy.calibrate();
    cameraCalibrated = false;
    preservedWarning = '';
    record('빈 의자 보정 시작');
  });
  bind('blackout', 'click', blackout);
  bind('seat', 'click', () => manual('manual'));
  bind('once', 'click', () => manual('once'));
  bind('leave', 'click', () => { manualInhibit = true; restartAt = null; sequence.leave(now()); });
  bind('restart', 'click', () => {
    manualInhibit = true;
    sequence.leave(now());
    restartAt = now();
  });
  bind('reset', 'click', reset);
  bind('preview', 'change', event => {
    restartAt = null;
    sequence.leave(now());
    useStills = event.target.checked;
    record(useStills ? '리허설 모드 시작' : '리허설 모드 종료');
    renderState();
    publish();
  });
  bind('preset', 'click', () => { updateSettings(defaults, true); if (cameraStatus === 'live') startPose(); record('기본 암실 프리셋 적용'); });
  bind('export', 'click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({version: 1, settings}, null, 2)], {type: 'application/json'}));
    const link = Object.assign(document.createElement('a'), {href: url, download: 'empty_wedding_seat_settings.json'});
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  bind('import', 'change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 25000) throw Error('설정 파일 크기가 너무 큽니다.');
      const input = JSON.parse(await file.text());
      if (input.version !== 1 || typeof input.settings !== 'object' || !input.settings) throw Error('지원하지 않는 설정 형식');
      updateSettings(input.settings, true);
      if (cameraStatus === 'live') startPose();
      record('설정 가져오기 완료');
    } catch (error) { record(`설정 가져오기 실패 · ${error.message}`); }
  });

  let drag;
  const point = event => {
    const box = frame.getBoundingClientRect();
    return {x: clamp((event.clientX - box.left) / box.width, 0, 1), y: clamp((event.clientY - box.top) / box.height, 0, 1)};
  };
  const rectangle = (a, b) => ({x: Math.min(a.x,b.x), y: Math.min(a.y,b.y), w: Math.abs(a.x-b.x), h: Math.abs(a.y-b.y)});
  frame.addEventListener('pointerdown', event => {
    if (cameraStatus !== 'live' || event.button !== 0) return;
    drag = point(event);
    frame.setPointerCapture(event.pointerId);
  });
  frame.addEventListener('pointermove', event => { if (drag) drawRoi(rectangle(drag, point(event))); });
  frame.addEventListener('pointercancel', () => { drag = null; drawRoi(); });
  frame.addEventListener('pointerup', event => {
    if (!drag) return;
    const roi = rectangle(drag, point(event));
    drag = null;
    if (roi.w >= .15 && roi.h >= .15) updateSettings({...settings, roi}, true);
    else drawRoi();
  });

  for (const button of projectorButtons) button.addEventListener('click', () => {
    const view = button.dataset.view;
    const url = new URL(location.href);
    url.search = `?view=${view}`;
    const windowName = `empty-wedding-seat-${view}-${++screenWindowId}`;
    if (!window.open(url, windowName, 'popup')) node('projector-message').textContent = '팝업이 차단되었습니다. 주소창에서 허용하세요.';
  });
  channel.addEventListener('message', ({data}) => {
    if (!ownsControl) return;
    if (data?.type === 'blackout') blackout();
    if (data?.type === 'projector' && data.at > now() - staleMs) projectors.set(data.id, data);
    if (data?.type === 'projector-close') projectors.delete(data.id);
  });
  addEventListener('keydown', event => {
    if (event.key === 'Escape' || (event.key.toLowerCase() === 'b' && !['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName))) blackout();
  });
  navigator.mediaDevices?.addEventListener('devicechange', async () => {
    const previous = device.value;
    const entries = await listCameras();
    if (!cameraWanted) return;
    if (['lost','error'].includes(cameraStatus) && entries.length) {
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => { if (cameraWanted) beginCamera(); }, 500);
    } else if (previous && !entries.some(entry => entry.deviceId === previous) && cameraStatus === 'live') {
      camera.stop();
      reportCamera({status: 'lost', message: '선택한 카메라 연결이 끊겼습니다. 다시 연결하세요.'});
    }
  });

  addEventListener('pagehide', () => {
    if (!ownsControl) return;
    camera.stop();
    stopPose();
    sequence.reset(now(), true);
    publish();
    ownsControl = false;
    releaseControl?.();
  });
  addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  function updateProjectors() {
    for (const [id, value] of projectors) if (now() - value.at >= staleMs) projectors.delete(id);
    node('connections').textContent = `${projectors.size}개 연결`;
    for (const button of projectorButtons) button.dataset.linked = String([...projectors.values()].some(data => data.view === button.dataset.view));
    const failures = [...projectors.values()].flatMap(data => data.errors ?? []);
    if (failures.length) {
      const error = [...new Set(failures)].join(' · ');
      node('projector-message').textContent = error;
      if (lastMediaError !== error) {
        lastMediaError = error;
        record(`투사 오류 · ${error}`);
        if (!useStills) blackout();
      }
    } else if (lastMediaError) {
      node('projector-message').textContent = '';
      lastMediaError = '';
    }
  }

  function run() {
    ownsControl = true;
    node('board').inert = false;
    renderState();
    publish();
    listCameras();
    record('운영 창 준비 · 출력 대기');
    displayCamera();
    setInterval(() => {
      if (!ownsControl) return;
      const time = now();
      if (time - lastSnapshotAt > staleMs) {
        manualInhibit = true;
        restartAt = null;
        sequence.reset(time, true);
        record('브라우저 정지 후 안전 암전');
        renderState();
      }
      if (cameraStatus === 'live' && !frameLost && performance.now() - Math.max(lastCapture, connectedAt) > 1850) {
        frameLost = true;
        ignoreAuto();
        record('영상 프레임 정지');
      }
      applyAuto();
      sequence.tick(time, media);
      if (restartAt !== null && sequence.seat(time, 'manual')) restartAt = null;
      if (time - lastSnapshotAt >= heartbeatMs) publish();
    }, 34);
    setInterval(() => { if (ownsControl) { updateProjectors(); displayCamera(); } }, 250);
  }

  if (navigator.locks) navigator.locks.request(snapshotKey, {ifAvailable: true}, lock => {
    if (!lock) {
      node('lock-state').textContent = '이미 운영 창이 열려 있습니다. 기존 창을 사용하거나 닫은 후 이 페이지를 새로 여세요.';
      node('lock-state').hidden = false;
      return;
    }
    run();
    return new Promise(resolve => { releaseControl = resolve; });
  }).catch(() => {
    node('lock-state').textContent = '운영 창 잠금을 설정할 수 없습니다. Chrome 또는 Edge의 localhost 주소에서 여세요.';
    node('lock-state').hidden = false;
  });
  else {
    node('lock-state').textContent = '운영 창 잠금을 지원하는 Chrome 또는 Edge에서 여세요.';
    node('lock-state').hidden = false;
  }
  syncForm();
  renderState();
  verifyMedia(media).then(results => {
    permitOutput = results.every(result => result.status === 'ready');
    node('media-status').textContent = permitOutput ? '검수 등록 영상 6개 재생 준비 완료' : '검수 등록 영상이 부족합니다. 리허설 모드에서 동선을 확인할 수 있습니다.';
    for (const {name, status, info} of results) {
      const item = document.createElement('li');
      item.textContent = `${name}.mp4 · ${status === 'missing' ? '미등록' : info}`;
      node('media-list').append(item);
    }
    renderState();
    publish();
  });
}
