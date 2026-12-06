import { Camera } from '../src/camera.mjs';
import { FaceInput } from './detector.mjs?v=tracked-crop';
import { COPY, PHOTO_DELAY, NOTICE_READ_HOLD, POWER_OFF_SIGNAL, Episode, Proximity, clamp, smooth, timing } from './episode.mjs?v=mimic-tail';
import { BroadcastAudio } from './audio.mjs?v=jangsan-cut';
import { NewsPicture, SignalPicture, clearPhoto, drawCover, loadImage, webcamPortrait } from './visual.mjs?v=portrait-echo';
import { DistanceReadings, minimumRange, rangeLimit } from './distance.mjs';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const cameraSetup = params.get('camera') === '1';
const musicBox = params.get('variant') === 'music-box';
const portraitEcho = musicBox || params.get('variant') === 'portrait-echo';
const ranges = {
  ...timing,
  faceConfidence: { value: .48, min: .32, max: .75 },
  sensitivity: { value: .34, min: .12, max: .82 },
  volume: { value: .55, min: 0, max: .8 },
  musicVolume: { value: .55, min: 0, max: 1 },
  effectsVolume: { value: .78, min: 0, max: 1 },
  voiceVolume: { value: .92, min: 0, max: 1 },
  noise: { value: .72, min: 0, max: 1 },
  scanlines: { value: .46, min: 0, max: 1 },
  chroma: { value: .35, min: 0, max: 1 },
};
const defaults = {
  near: .37, far: .11, mirror: true, lowLight: true, device: '',
  analog: true, cabinet: true, pictureStyle: '480',
};
const kst = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const key = 'dongmyeong-missing-exhibit-settings-v1';
const settings = loadSettings();
const screen = $('screen'), panel = $('operator'), video = $('input');
const newsLayer = $('news');
const portrait = $('portrait');
const echoFrames = [];
let echoBox = null, echoStarted = null;
const prox = new Proximity(), episode = new Episode({ musicBox });
const distance = new DistanceReadings();
const audio = new BroadcastAudio('assets/news.wav', musicBox ? null : 'assets/record-announcement.wav',
  musicBox ? 'assets/music-box-theme.mp3' : null);
const signal = new SignalPicture($('signal'));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const glyphs = COPY.map(row => Array.from(row.text));
const copyNodes = [$('line-0'), $('line-1'), $('line-2'), $('line-3'), $('small-line')];

let mode = 'idle', fallback, defaultPhoto, news, program, filmed;
let latest = null, stableAt = 0, subject = null, portraitLocked = false, customFallback = false;
let cameraState = '카메라 대기', modelState = '', audioError = '', luma = null, faceKind = '';
let generation = 0, busy = false, retryAt = 0, retryCount = 0;
let demo = 0, manual = false, cameraWanted = false, chosenHeadline = -1;
let boot = performance.now(), lastFrame = 0, lastStatus = 0, lastAudio = 0, soundPhase;
let intensity = 0, lastPhase = 'normal', nextClock = 0;
let detectedAt = null, lastIdentMs = null, lastNoticeMs = null;
let wakeLock = null, wakePending = false;
let diagnosticSample = null, diagnosticHz = 0;
const diagnostic = $('recognition-monitor');
const diagnosticFrame = $('recognition-frame');
const diagnosticContext = diagnosticFrame.getContext('2d');

function loadSettings() {
  let data = {};
  try { data = JSON.parse(localStorage.getItem(key) || localStorage.getItem('dongnam-missing-exhibit-settings-v1') || '{}') || {}; } catch {}
  const number = (value, normal, min, max) => Number.isFinite(value) ? clamp(value, min, max) : normal;
  const far = number(data.far, defaults.far, rangeLimit.farMin, rangeLimit.farMax);
  return {
    far,
    near: number(data.near ?? defaults.near, Math.max(defaults.near, far + minimumRange),
      Math.max(rangeLimit.nearMin, far + minimumRange), rangeLimit.nearMax),
    faceScan: ['off', 'target', '2x2', '3x2'].includes(data.faceScan) ? data.faceScan : 'target',
    mirror: typeof data.mirror === 'boolean' ? data.mirror : true,
    lowLight: typeof data.lowLight === 'boolean' ? data.lowLight : true,
    ...Object.fromEntries(Object.entries(ranges).map(([name, rule]) =>
      [name, number(data[name], rule.value, rule.min, rule.max)])),
    finalScare: typeof data.finalScare === 'boolean' ? data.finalScare : true,
    analog: typeof data.analog === 'boolean' ? data.analog : defaults.analog,
    cabinet: typeof data.cabinet === 'boolean' ? data.cabinet : defaults.cabinet,
    pictureStyle: data.pictureStyle === 'sharp' ? 'sharp' : defaults.pictureStyle,
    device: typeof data.device === 'string' ? data.device : '',
  };
}

function save() {
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
  syncSettings();
}

const settingInput = name => $(name === 'notice' ? 'setting-notice' : name);

function syncSettings() {
  $('far').value = settings.far;
  $('near').value = settings.near;
  $('far-value').value = settings.far.toFixed(3);
  $('near-value').value = settings.near.toFixed(3);
  for (const name of Object.keys(ranges)) {
    settingInput(name).value = settings[name];
    $(name + '-value').value = name in timing ? settings[name].toFixed(1) + '초' : Math.round(settings[name] * 100) + '%';
  }
  $('face-scan').value = settings.faceScan;
  $('mirror').checked = settings.mirror;
  $('low-light').checked = settings.lowLight;
  $('analog').checked = settings.analog;
  $('cabinet').checked = settings.cabinet;
  $('picture-style').value = settings.pictureStyle;
  $('television').dataset.cabinet = settings.cabinet ? 'on' : 'off';
  screen.dataset.analog = settings.analog ? 'on' : 'off';
  screen.dataset.pictureStyle = settings.pictureStyle;
  screen.style.setProperty('--scan-alpha', settings.scanlines * .51);
  screen.style.setProperty('--chroma-offset', settings.chroma * .20 + 'cqw');
  screen.style.setProperty('--chroma-alpha', settings.chroma * .7);
  $('scanlines').disabled = $('chroma').disabled = $('picture-style').disabled = !settings.analog;
  video.classList.toggle('mirror', settings.mirror);
}

const camera = new Camera(video, ({ state, label, message }) => {
  const labels = { off: '카메라 대기', requesting: '카메라 권한 확인 중', connected: '카메라 연결됨', live: label || '카메라 작동 중' };
  cameraState = labels[state] || message || state;
  if (['stalled', 'disconnected'].includes(state)) {
    clearObservation();
    scheduleRetry();
  }
  status();
});

const face = new FaceInput(sample => {
  if (mode === 'camera' && cameraWanted && !document.hidden) receive(sample);
}, message => {
  modelState = message;
  status();
});

function receive({ candidates, luma: light, now }) {
  if (performance.now() - now > 760) return;
  luma = light;
  if (diagnosticSample && now > diagnosticSample.at && now - diagnosticSample.at < 1400) {
    const hz = 1000 / (now - diagnosticSample.at);
    diagnosticHz = diagnosticHz ? diagnosticHz * .8 + hz * .2 : hz;
  }
  diagnosticSample = { at: now, candidates };
  const faces = candidates.filter(item => item.kind === 'face');
  const best = (faces.length ? faces : candidates).reduce((maximum, item) => !maximum || item.score > maximum.score ? item : maximum, null);
  prox.feed(now, best);
  if (subject && !portraitLocked) {
    const fromPerson = subject.kind === 'person';
    const headY = subject.y - (fromPerson ? subject.h * .43 : 0);
    const separation = item => Math.hypot(subject.x - item.x, headY - item.y);
    const matches = candidates.filter(item => item.kind === 'face' &&
      separation(item) < (fromPerson ? .16 : .115) &&
      Math.abs(subject.score - item.score) < Math.max(.15, subject.score * .44));
    const closest = matches.reduce((a, b) => !a || separation(b) < separation(a) ? b : a, null);
    if (closest) subject = { ...closest, now };
  }
  faceKind = best?.kind || '';
  if (!best) {
    if (latest && now - latest.now > 370) latest = null;
    distance.clear();
    if (episode.phase === 'normal') detectedAt = null;
    return;
  }
  const matching = latest && now - latest.now < 340 && latest.kind === best.kind &&
    Math.hypot(latest.x - best.x, latest.y - best.y) < .105 &&
    Math.abs(latest.score - best.score) < .13;
  if (!matching) {
    stableAt = now;
    distance.clear();
  }
  latest = { ...best, now };
  distance.feed(now, best.kind, best.score);
  if (episode.phase === 'normal' && !manual) detectedAt ??= now;
  if (++receive.count % 12 === 0) status();
}
receive.count = 0;

function clearObservation() {
  diagnosticSample = null;
  diagnosticHz = 0;
  latest = null;
  stableAt = 0;
  luma = null;
  faceKind = '';
  distance.clear();
  detectedAt = null;
  prox.lastSeen = prox.lastAnalysis = -Infinity;
}

function clearEcho() {
  for (const { image } of echoFrames) clearPhoto(image);
  echoFrames.length = 0;
  echoBox = echoStarted = null;
}

function clearPortrait() {
  clearEcho();
  clearPhoto(portrait);
  portraitLocked = false;
  subject = null;
  delete screen.dataset.portrait;
  $('photo-status').textContent = '사진 수신 중';
  $('photo-label').textContent = '접수 사진';
}

function resetEpisode(armed = true) {
  episode.reset(armed);
  clearPortrait();
  manual = false;
  audio.silence();
  lastPhase = 'normal';
  detectedAt = null;
  for (const node of copyNodes) {
    node.textContent = '';
    node.classList.remove('typing');
  }
  for (const id of ['station-card', 'notice', 'power-off']) scene(id, false);
  screen.dataset.phase = 'normal';
}

function scene(id, visible) {
  const layer = $(id);
  layer.classList.toggle('on', visible);
  const hidden = String(!visible);
  if (layer.getAttribute('aria-hidden') !== hidden) layer.setAttribute('aria-hidden', hidden);
}

function lockPortrait(now, waitForFace) {
  if (portraitLocked) return;
  const canUseFace = mode === 'camera' && !manual && $('allow-face').checked;
  let image = !canUseFace || customFallback ? fallback : null;
  let kind = image ? 'fallback' : 'unverified';
  if (canUseFace) {
    const seen = subject?.kind === 'face' && now - subject.now < 540 &&
      (luma === null || luma >= 12) && video.readyState >= 2 && camera.healthy(now);
    if (seen) {
      try {
        image = webcamPortrait(video, subject, settings.mirror, settings.lowLight ? luma : 95);
        kind = 'audience';
        if (portraitEcho) echoBox = { ...subject };
      } catch {}
    }
  }
  if (canUseFace && kind !== 'audience' && waitForFace) return;
  portraitLocked = true;
  subject = null;
  if (image) {
    const photo = portrait.getContext('2d');
    photo.filter = 'grayscale(1) contrast(1.19) brightness(.91)';
    drawCover(photo, image, portrait.width, portrait.height);
    if (kind === 'audience') clearPhoto(image);
  }
  screen.dataset.portrait = kind;
  $('photo-status').textContent = kind === 'unverified' ? '사진 미확인' : '';
  $('photo-label').textContent = kind === 'fallback' ? '대체 자료 사진' : '접수 사진';
}

function playPortraitEcho(now, age) {
  if (!echoBox) return;
  if (echoStarted === null && age < 3) {
    const sameArea = latest?.kind === 'face' && now - latest.now < 335 &&
      Math.hypot(latest.x - echoBox.x, latest.y - echoBox.y) < Math.max(.07, echoBox.w * .55);
    if (!sameArea || !camera.healthy(now) || now - (echoFrames.at(-1)?.at ?? -Infinity) < 83) return;
    const expired = echoFrames.length >= 12 ? echoFrames.shift().image : new OffscreenCanvas(144, 180);
    try {
      webcamPortrait(video, echoBox, settings.mirror, settings.lowLight ? (luma ?? 95) : 95, expired);
      echoFrames.push({ at: now, image: expired });
    } catch { clearPhoto(expired); clearEcho(); }
    return;
  }
  if (echoStarted === null) {
    const span = echoFrames.length ? echoFrames.at(-1).at - echoFrames[0].at : 0;
    if (span < 650 || now - echoFrames.at(-1).at > 250) { clearEcho(); return; }
    echoStarted = now;
    if (musicBox) audio.portraitInterference();
    $('photo-label').textContent = '마지막 목격: 이 화면 앞';
  }
  const target = echoFrames[0].at + now - echoStarted;
  const snapshot = echoFrames.findLast(entry => entry.at <= target);
  const photo = portrait.getContext('2d');
  photo.filter = 'grayscale(1) contrast(1.19) brightness(.91)';
  drawCover(photo, snapshot.image, portrait.width, portrait.height);
  if (target >= echoFrames.at(-1).at) clearEcho();
}

function type(t, duration) {
  for (const [i, { at, span }] of COPY.entries()) {
    const count = Math.floor(clamp((t / duration - at) / span) * glyphs[i].length);
    const result = glyphs[i].slice(0, count).join('');
    if (copyNodes[i].textContent !== result) copyNodes[i].textContent = result;
    copyNodes[i].classList.toggle('typing', count > 0 && count < glyphs[i].length);
  }
}

function status() {
  const now = performance.now();
  const observation = luma === null ? '' : ' · 밝기 ' + Math.round(luma);
  const delayed = luma !== null && now - prox.lastAnalysis > 700;
  const detection = delayed ? ' · 분석 결과 지연' : faceKind === 'face' ? ' · 얼굴 감지' :
    faceKind === 'person' ? ' · 사람 영역 감지' : '';
  const dark = !delayed && luma !== null && luma < 22 && !faceKind ? ' · 어두운 상태 / 수동 송출 가능' : '';
  $('status').value = (mode === 'demo' ? '마우스 데모' : cameraState) + (mode === 'camera' && modelState ? ' · ' + modelState : '') + observation + detection + dark;
  $('audio-status').textContent = audioError || (audio.enabled
    ? audio.announcement ? '뉴스·음악·효과음·안내 음성 재생 가능' : '안내 음성 파일을 열 수 없습니다'
    : '브라우저에서 재생하려면 소리 켜기를 눌러 주세요.');
  $('connect').disabled = $('start-camera-exhibit').disabled = busy || !news;
  $('intensity').value = intensity;
  const reading = mode === 'camera' ? distance.read(now) : null;
  $('mark-far').disabled = !reading?.stable;
  $('mark-near').disabled = !reading?.stable;
  const distanceStatus = reading
    ? `${reading.kind === 'face' ? '얼굴 폭' : '사람 영역'} ${reading.score.toFixed(3)} · ${reading.stable ? '기록 가능' : '자세 유지 중'} · 강도 ${Math.round(intensity * 100)}%`
    : '현재 거리값 없음';
  if ($('distance-status').textContent !== distanceStatus) $('distance-status').textContent = distanceStatus;
  const timing = lastIdentMs === null ? '' : `최근 자동 송출 · 안내 카드 ${lastIdentMs}ms${lastNoticeMs === null ? '' : ` · 실종 공지 ${lastNoticeMs}ms`}`;
  if ($('notice-timing').textContent !== timing) $('notice-timing').textContent = timing;
}

async function devices() {
  const select = $('device');
  try {
    const inputs = await camera.devices();
    select.replaceChildren(new Option('기본 웹캠', ''));
    for (const [i, device] of inputs.entries()) {
      if (device.deviceId) select.append(new Option(device.label || '웹캠 ' + (i + 1), device.deviceId));
    }
    select.value = settings.device;
    if (select.selectedIndex < 0) select.value = '';
  } catch {}
}

function scheduleRetry() {
  if (!cameraWanted || retryAt) return;
  retryAt = performance.now() + Math.min(12000,1600 * (retryCount + 1));
}

async function keepScreenAwake() {
  if (!cameraWanted || document.hidden || wakePending || !navigator.wakeLock || (wakeLock && !wakeLock.released)) return;
  wakePending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!cameraWanted) await lock.release();
    else wakeLock = lock;
  } catch {} finally { wakePending = false; }
}

function stopInputs() {
  generation++;
  busy = false;
  cameraWanted = false;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  retryAt = 0;
  retryCount = 0;
  camera.stop();
  face.stop();
  modelState = '';
  clearObservation();
}

async function connect(retry = false) {
  if (busy || !news) return false;
  if (!retry) {
    stopInputs();
    resetEpisode();
  }
  const request = ++generation;
  busy = true;
  cameraWanted = true;
  mode = 'camera';
  status();
  try {
    await camera.start({ cameraId: settings.device, cameraWidth: 1280 });
    if (request !== generation) return false;
    const connectedId = camera.stream?.getVideoTracks()[0]?.getSettings().deviceId;
    if (settings.device && connectedId && connectedId !== settings.device) {
      camera.stop();
      throw Error('선택한 웹캠이 연결되지 않았습니다. 다른 장치를 선택하세요.');
    }
    await devices();
    if (request !== generation) return false;
    await face.start(settings.lowLight);
    if (request !== generation) return false;
    retryCount = 0;
    void keepScreenAwake();
    return true;
  } catch (error) {
    if (request !== generation) return false;
    camera.stop();
    face.stop();
    cameraState = error.message;
    if (retry && !/권한이 거부|접근이 차단|Permission denied/i.test(error.message)) scheduleRetry();
    return false;
  } finally {
    if (request === generation) {
      busy = false;
      status();
    }
  }
}

async function setAudio(enabled) {
  audioError = '';
  try {
    if (enabled && !audio.enabled) await audio.start(programTime(performance.now()));
    if (!enabled) { audio.enabled = false; audio.silence(); }
    $('sound-toggle').textContent = audio.enabled ? '소리 끄기' : '소리 켜기';
  } catch (error) {
    audioError = ' · 소리 연결 실패: ' + error.message;
  }
  status();
  return audio.enabled === enabled;
}

function toggleAudio() {
  return setAudio(!audio.enabled);
}

async function startCameraExhibit() {
  const [soundReady, connected] = await Promise.all([setAudio(true), connect()]);
  if (soundReady && connected && mode === 'camera' && camera.stream && panel.open) panel.close();
}

function programTime(now) {
  const clock = audio.time() ?? (now - boot) / 1000;
  return clock % (program?.duration || 1);
}

function setHeadline(time, now) {
  const index = program.stories.findLastIndex(story => time >= story.start);
  if (index !== chosenHeadline) {
    chosenHeadline = index;
    $('headline').textContent = program.stories[index]?.headline || program.stories[0].headline;
  }
  if (now >= nextClock) {
    const wallTime = Date.now();
    $('clock').textContent = kst.format(wallTime);
    nextClock = now + 1000 - wallTime % 1000;
  }
}

function trackVerticalSync(time, intrusionAge) {
  let transform = '';
  if (settings.analog && !reduced.matches) {
    // Discrete video fields give the slip a stepped motion, with quiet intervals.
    const field = Math.floor(time * 30) / 30;
    const cadence = (field + .21 * Math.sin(field * .61)) % 3.1;
    const tremor = Math.sin(field * 29) * .15;
    const slip = Math.sin(cadence * 30) * (1 - smooth(.08, .48, cadence)) * .78;
    const disruption = intrusionAge < 0 ? 0
      : Math.sin(intrusionAge * 26) * (1 - smooth(.08, 1.26, intrusionAge)) * 3.9;
    const offset = tremor + slip + disruption;
    // Overscan covers the tube edge as the programme and its captions move together.
    const overscan = 1.022 + (intrusionAge < 0 ? 0 : .083 * (1 - smooth(.09, 1.28, intrusionAge)));
    transform = `translateY(${offset.toFixed(3)}%) scale(${overscan.toFixed(4)})`;
  }
  if (newsLayer.style.transform !== transform) newsLayer.style.transform = transform;
}

function syncFilm(time) {
  if (!filmed || filmed.readyState < 2) return false;
  if (Math.abs(filmed.currentTime - time) > .36 && !filmed.seeking) filmed.currentTime = time;
  if (filmed.paused) filmed.play().catch(() => {});
  const ctx = $('anchor').getContext('2d');
  drawCover(ctx, filmed, 960, 720);
  return true;
}

function renderRecognitionMonitor(now) {
  const show = panel.open && $('recognition-overlay').checked;
  if (!show) {
    if (!diagnostic.hidden) {
      diagnostic.hidden = true;
      diagnosticContext.clearRect(0, 0, diagnosticFrame.width, diagnosticFrame.height);
    }
    return;
  }
  diagnostic.hidden = false;
  const readout = $('recognition-readout');
  if (!video.videoWidth || video.readyState < 2 || mode !== 'camera' || !camera.healthy(now)) {
    diagnosticContext.clearRect(0, 0, diagnosticFrame.width, diagnosticFrame.height);
    if (readout.textContent !== '웹캠 연결 대기') readout.textContent = '웹캠 연결 대기';
    return;
  }
  const width = Math.min(video.videoWidth, 960);
  const height = Math.round(width * video.videoHeight / video.videoWidth);
  if (diagnosticFrame.width !== width || diagnosticFrame.height !== height) {
    diagnosticFrame.width = width;
    diagnosticFrame.height = height;
  }
  const ctx = diagnosticContext;
  ctx.save();
  if (settings.mirror) { ctx.translate(width, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, 0, 0, width, height);
  ctx.restore();
  const fresh = diagnosticSample && now - diagnosticSample.at < 700;
  const candidates = fresh ? diagnosticSample.candidates : [];
  let faceCount = 0;
  const fontSize = Math.max(13, Math.round(width * .022));
  ctx.font = '600 ' + fontSize + 'px "Malgun Gothic", sans-serif';
  ctx.lineWidth = Math.max(2, width / 400);
  for (const candidate of candidates) {
    const isFace = candidate.kind === 'face';
    if (isFace) faceCount++;
    const x = (settings.mirror ? 1 - candidate.x : candidate.x) * width;
    const y = candidate.y * height;
    const w = candidate.w * width, h = candidate.h * height;
    const label = isFace ? (candidate.source === 'crop' ? '얼굴 재검출 · ' : '얼굴 · ') + (candidate.w * 100).toFixed(1) + '%' : '사람 영역';
    const labelX = Math.max(0, Math.min(width - ctx.measureText(label).width - 10, x - w / 2));
    const labelY = Math.max(fontSize + 6, y - h / 2);
    const color = isFace ? '#f7ce82' : '#86d8cf';
    ctx.strokeStyle = color;
    ctx.setLineDash(isFace ? [] : [7, 5]);
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.fillStyle = '#101615e8';
    ctx.fillRect(labelX, labelY - fontSize - 6, ctx.measureText(label).width + 10, fontSize + 6);
    ctx.fillStyle = color;
    ctx.fillText(label, labelX + 5, labelY - 4);
  }
  ctx.setLineDash([]);
  const summary = !fresh ? '분석 결과 지연' : faceCount ? '얼굴 ' + faceCount + '명' : candidates.length ? '사람 영역만 감지' : '감지 없음';
  const text = summary + ' · ' + video.videoWidth + '×' + video.videoHeight +
    (fresh && diagnosticHz ? ' · 분석 ' + diagnosticHz.toFixed(1) + ' FPS' : '');
  if (readout.textContent !== text) readout.textContent = text;
}

function frame(now) {
  requestAnimationFrame(frame);
  if (document.hidden || !news) return;
  if (now - lastFrame < 29) return;
  const step = Math.min(.58, (now - (lastFrame || now)) / 1000);
  lastFrame = now;
  renderRecognitionMonitor(now);

  if (mode === 'camera' && cameraWanted) {
    const live = camera.healthy(now);
    if (live) face.tick(video, now, settings.lowLight, settings.faceScan, settings.faceConfidence);
    if (!busy && !retryAt && (face.stalled(now) || (live && !face.ready))) {
      modelState = '인식이 멈춰 재연결 대기 중';
      face.stop();
      scheduleRetry();
    }
    if (retryAt && now >= retryAt && !busy) {
      retryAt = 0;
      retryCount++;
      connect(true);
    }
  }

  const override = manual ? .98 : mode === 'demo' ? demo : null;
  intensity = prox.update(now, step, settings.far, settings.near, override);
  const present = manual || (mode === 'demo' && demo > .08) ||
    (mode === 'camera' && cameraWanted && prox.present(now));
  const observed = mode !== 'camera' || (cameraWanted && camera.healthy(now) && now - prox.lastAnalysis < 760);
  const outcome = episode.update(step, intensity, present, settings, manual, observed,
    mode === 'camera' ? Boolean(latest && now - latest.now < 370) : null);
  if (outcome) resetEpisode(false);
  const { phase, age, durations } = episode;
  const duration = durations[phase] || 1;
  const progress = clamp(age / duration);
  if (phase !== lastPhase) {
    if (phase === 'lead') {
      if (mode === 'camera' && !manual && latest && now - latest.now < 335) subject = { ...latest };
      lastIdentMs = null;
      lastNoticeMs = null;
    }
    if (phase === 'ident' && detectedAt !== null && !manual) lastIdentMs = Math.round(now - detectedAt);
    if (phase === 'notice' && detectedAt !== null && !manual) {
      lastNoticeMs = Math.round(now - detectedAt);
      detectedAt = null;
    }
    if (phase === 'cooldown') {
      manual = false;
      clearPortrait();
    }
    lastPhase = phase;
    screen.dataset.phase = phase;
  }

  const t = programTime(now);
  const showingNews = ['normal', 'lead', 'intrusion', 'cooldown'].includes(phase);
  if (showingNews) {
    const voice = program.envelope[Math.floor(t * program.envelopeRate)] / 255 || 0;
    if (!syncFilm(t)) news.draw(t, voice, 0, reduced.matches);
    setHeadline(t, now);
  }
  scene('station-card', phase === 'ident');
  const losingSignal = phase === 'poweroff' && age < POWER_OFF_SIGNAL;
  scene('notice', phase === 'notice' || losingSignal);
  scene('power-off', phase === 'poweroff' && !losingSignal);
  const interrupted = phase === 'intrusion' && age >= .42 && age < .58;
  screen.toggleAttribute('data-dropout', interrupted);
  trackVerticalSync(now / 1000, phase === 'intrusion' || losingSignal ? age : -1);
  if (phase === 'notice') {
    if (age >= PHOTO_DELAY) lockPortrait(now, age < Math.min(2.55, duration - .6));
    playPortraitEcho(now, age);
    type(age, duration - (musicBox ? NOTICE_READ_HOLD : 0));
  }
  const burst = losingSignal ? (age >= POWER_OFF_SIGNAL - .20 ? 1 :
    age < .29 || (age >= .47 && age < .81) || age >= 1.04 ? .69 : .10)
    : phase === 'intrusion' ? (.65 + .35 * (1 - progress)) * (interrupted ? 0 : 1)
    : phase === 'cut' && age < .14 ? (1 - age / .14) * .13 : 0;
  const stress = phase === 'ident' || phase === 'notice' ? .17 : 0;
  signal.draw(now, stress, 0, reduced.matches, burst, phase, settings.noise);
  if (phase !== soundPhase || now - lastAudio >= 52) {
    soundPhase = phase;
    lastAudio = now;
    audio.update(settings, phase, age, duration, t);
  }

  if (panel.open && now - lastStatus >= 580) {
    lastStatus = now;
    status();
  }
}

function operator() {
  if (panel.open) panel.close();
  else { panel.show(); devices(); status(); }
}

function full() {
  const request = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  request?.catch(error => { cameraState = error.message; status(); });
}

function manualStart() {
  if (!news) return;
  resetEpisode();
  manual = true;
  if (!audio.enabled) void setAudio(true);
  if (panel.open) panel.close();
}

function demoMode() {
  stopInputs();
  resetEpisode();
  mode = 'demo';
  demo = 0;
  $('demo-distance').value = '0';
  status();
}

function calibrate(side, score) {
  if (side === 'near') settings.near = clamp(score, Math.max(rangeLimit.nearMin, settings.far + minimumRange), rangeLimit.nearMax);
  else settings.far = clamp(score, rangeLimit.farMin, Math.min(rangeLimit.farMax, settings.near - minimumRange));
  save();
}

$('connect').onclick = () => connect();
$('start-camera-exhibit').onclick = startCameraExhibit;
$('disconnect').onclick = () => { stopInputs(); mode = 'idle'; resetEpisode(); status(); };
$('manual').onclick = manualStart;
$('reset').onclick = () => {
  resetEpisode(false);
  prox.filtered = 0;
  demo = 0;
  $('demo-distance').value = '0';
};
$('sound-toggle').onclick = toggleAudio;
$('fullscreen').onclick = full;
$('mirror').onchange = e => { settings.mirror = e.target.checked; save(); };
$('open-operator').onclick = operator;
panel.addEventListener('close', () => renderRecognitionMonitor(performance.now()));
const operatorTabs = panel.querySelectorAll('[data-operator-tab]');
const operatorGroups = panel.querySelectorAll('[data-operator-group]');
for (const tab of operatorTabs) {
  tab.addEventListener('click', () => {
    const category = tab.dataset.operatorTab;
    for (const item of operatorTabs) item.setAttribute('aria-pressed', String(item === tab));
    for (const group of operatorGroups) group.hidden = group.dataset.operatorGroup !== category;
  });
}
$('analog').onchange = e => { settings.analog = e.target.checked; save(); };
$('cabinet').onchange = e => { settings.cabinet = e.target.checked; save(); };
$('picture-style').onchange = e => { settings.pictureStyle = e.target.value; save(); };
$('allow-face').onchange = () => {
  if (screen.dataset.portrait === 'audience') {
    clearPortrait();
    portraitLocked = true;
    screen.dataset.portrait = 'unverified';
    $('photo-status').textContent = '사진 미확인';
  }
};
$('face-scan').onchange = e => { settings.faceScan = e.target.value; save(); };
$('low-light').onchange = e => { settings.lowLight = e.target.checked; if (settings.lowLight) face.enableBackup(); save(); };
$('device').onchange = e => { settings.device = e.target.value; save(); if (mode === 'camera') connect(); };
for (const name of Object.keys(ranges)) {
  settingInput(name).oninput = e => { settings[name] = Number(e.target.value); save(); };
}
$('settings-reset').onclick = () => {
  const changedDevice = settings.device !== defaults.device;
  for (const [name, rule] of Object.entries(ranges)) settings[name] = rule.value;
  Object.assign(settings, defaults);
  $('device').value = settings.device;
  face.enableBackup();
  save();
  if (changedDevice && mode === 'camera') void connect();
};
for (const side of ['far', 'near']) {
  $(side).oninput = e => {
    calibrate(side, Number(e.target.value));
    $('calibration-feedback').textContent = '';
  };
  $('mark-' + side).onclick = () => {
    const measurement = distance.read(performance.now());
    if (!measurement?.stable || mode !== 'camera') return;
    const { score, kind } = measurement;
    if (side === 'near' && score - settings.far < minimumRange) {
      $('calibration-feedback').textContent = '가까운 점과 먼 점의 차이가 너무 작습니다. 조금 더 가까이 서거나 먼 점을 다시 기록하세요.';
      return;
    }
    calibrate(side, score);
    $('calibration-feedback').textContent = `${side === 'far' ? '먼 점' : '가까운 점'} ${settings[side].toFixed(3)} 기록 · ${kind === 'face' ? '얼굴 기준' : '사람 영역 기준'}`;
  };
}

$('fallback').onchange = async ({ target }) => {
  const file = target.files?.[0];
  target.value = '';
  if (!file) return;
  const label = $('fallback-status');
  if (file.size > 20 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    label.textContent = '20MB 이하 PNG, JPEG, WebP 파일을 선택하세요.';
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const decoded = await loadImage(url);
    const thumb = new OffscreenCanvas(360, 450);
    drawCover(thumb.getContext('2d'), decoded, 360, 450);
    fallback = thumb;
    customFallback = true;
    label.textContent = '대체 사진 적용 · 현재 탭에서 사용';
  } catch {
    label.textContent = '사진을 열 수 없습니다. 다른 파일을 선택하세요.';
  } finally {
    URL.revokeObjectURL(url);
  }
};

$('restore-fallback').onclick = () => { fallback = defaultPhoto; customFallback = false; $('fallback-status').textContent = '기본 창작 인물 사진'; };
$('mouse-mode').onclick = demoMode;
$('demo-distance').oninput = ({ target }) => {
  const value = Number(target.value);
  if (mode !== 'demo') demoMode();
  demo = value;
  target.value = String(value);
};

screen.addEventListener('pointermove', e => {
  if (mode !== 'demo' || panel.open) return;
  const rect = screen.getBoundingClientRect();
  demo = clamp(1 - (e.clientY - rect.top) / rect.height);
  $('demo-distance').value = demo.toFixed(2);
});
screen.addEventListener('pointerleave', () => {
  if (mode === 'demo') { demo = 0; $('demo-distance').value = '0'; }
});
screen.addEventListener('dblclick', () => operator());
window.addEventListener('keydown', e => {
  const target = e.target;
  const typing = target?.isContentEditable || target?.tagName === 'TEXTAREA' ||
    (target?.tagName === 'INPUT' && /^(text|search|email|password|tel|url|number)$/.test(target.type));
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || typing) return;
  const letter = e.key.toLowerCase();
  if (letter === 'escape' && panel.open) panel.close();
  if (letter === 'd') operator();
  if (letter === 'f') full();
  if (letter === 'm') toggleAudio();
  if (e.code === 'Space' && !target?.closest?.('button,input,select,summary')) {
    e.preventDefault();
    manualStart();
  }
});
navigator.mediaDevices?.addEventListener('devicechange', () => {
  devices();
  if (cameraWanted && !['live', 'connected', 'requesting'].includes(camera.state)) {
    retryCount = 0;
    scheduleRetry();
  }
});
document.addEventListener('visibilitychange', () => {
  lastFrame = 0;
  if (document.hidden) {
    clearObservation();
    prox.filtered = 0;
    resetEpisode(false);
  } else void keepScreenAwake();
});
window.addEventListener('pagehide', () => {
  stopInputs();
  clearPortrait();
  audio.close();
});
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

$('music-box-credit').hidden = !musicBox;
syncSettings();
if (!cameraSetup && params.has('demo')) demoMode();
if (cameraSetup || params.has('operator') || params.has('demo')) operator();
$('camera-start-hint').hidden = !cameraSetup;

Promise.all([
  loadImage('assets/anchor-plate.png'),
  loadImage('assets/sample-portrait.jpg'),
  fetch('assets/news.json').then(response => {
    if (!response.ok) throw Error('뉴스 편성 파일을 찾을 수 없습니다.');
    return response.json();
  }),
  ...['campus', 'hall-day'].map(name => loadImage('assets/' + name + '.jpg')),
]).then(([anchor, sample, rundown]) => {
  news = new NewsPicture($('anchor'), anchor);
  defaultPhoto = fallback = sample;
  program = rundown;
  if (program.video) {
    filmed = document.createElement('video');
    filmed.muted = true;
    filmed.loop = true;
    filmed.playsInline = true;
    filmed.src = program.video;
  }
  connectReady();
  boot = performance.now();
  requestAnimationFrame(frame);
}).catch(error => {
  $('fault').hidden = false;
  $('fault').textContent = '방송 자료를 열 수 없습니다.';
  cameraState = error.message;
  status();
});

function connectReady() {
  screen.dataset.phase = 'normal';
  screen.dataset.ready = 'true';
  status();
  if (cameraSetup && panel.open) $('start-camera-exhibit').focus();
}
