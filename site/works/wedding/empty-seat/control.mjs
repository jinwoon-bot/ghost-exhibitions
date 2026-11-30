import {CameraInput} from './camera.mjs';
import {Occupancy, sensorGraceMs} from './occupancy.mjs';
import {analyzePoses,drawPose,poseFreshMs} from './pose.mjs';
import {Sequence,actors,calibrationKey,clamp,defaults,easySeatedDetection,heartbeatMs,normalizeSettings,now,settingsKey,snapshotKey,staleMs,visiblePhase} from './core.mjs';
import {runProjection} from './projection.mjs';
import {verifyAnchors,verifyMedia} from './media-check.mjs';
import {createDirector} from './director.mjs';
import {createCalibration} from './calibration.mjs';
import {phaseLabels as phases} from './timeline.mjs';

const modes = {auto: '실제 카메라 · 자동 감지', manual: '수동 테스트 · AI 판정과 별도'};
const formats = {hd: '720p/30', sd: '480p/15', native: '장치 기본값'};
const messages = {
  uncalibrated:'의자 영역을 맞춘 다음 빈 의자 보정을 시작하세요.',calibrated:'빈 의자 기준 저장 완료 · 착석 예시를 등록할 수 있습니다.',
  'calibration-dark': '빈 의자에서 충분한 영상 신호가 없습니다. 의자 조명을 밝히고 다시 보정하세요.',
  'calibration-motion': '보정 중 영상이 크게 바뀌었습니다. 의자를 비운 상태에서 다시 보정하세요.',
  'calibration-occupied':'의자 영역에서 사람이 감지됐습니다. 영역을 비운 뒤 다시 보정하세요.',
  'calibration-light':'빈 의자 기록 중 밝기가 크게 변했습니다. 조명을 고정하고 다시 보정하세요.',
  'calibration-roi':'의자 영역이 너무 작습니다. 영역을 넓힌 뒤 다시 보정하세요.',
  'calibration-stale':'카메라 구도가 바뀐 것으로 감지됐습니다. 빈 의자부터 다시 보정하세요.',
  'dim-fallback': '저조도 간이 감지 중 · 가방이나 다른 물체를 사람과 혼동할 수 있습니다.',
  dark: '의자 영상이 너무 어둡습니다. 자동 감지를 보류합니다.',
  exposure: '조명이 크게 바뀌었습니다. 자동 감지를 보류합니다.',
  'pose-wait': '착석 자세 확인 중 · 머리, 엉덩이, 무릎이 카메라에 보이게 배치하세요.',
  hybrid:'자세와 의자 점유를 함께 확인 중','partial-hybrid':'부분 자세와 의자 점유를 함께 확인 중',
  'upper-hybrid':'등록된 상체 자세와 의자 점유를 함께 확인 중','ai-fallback':'AI 오류 · 운영자가 허용한 배경 감지 적용',background:'의자 배경 감지 중 · 자세 분석 꺼짐',
  'reference-hybrid':'이 카메라에서 등록한 착석 자세와 의자 점유를 함께 확인 중',
};
const poseReasons={outside:'의자 영역 밖',torso:'상체 자세 불충분',standing:'서 있는 자세',visibility:'관절 가시도 부족',partial:'관절 가시도 부족',
  'compact-seat':'골반·무릎·발의 수직 배치가 착석과 일치',seated:'골반 위치와 다리 접힘 확인','posture-uncertain':'앉은 높이 또는 골반·상체 배치 불확실',
  'partial-seat':'부분 자세와 등록 기준 확인','upper-seat':'등록한 상체 자세 확인','upper-unregistered':'상체만 보임 · 착석 기준 등록 필요'};
const methods={hybrid:'자세 + 배경','height-hybrid':'기립 대비 높이 감소 + 배경','partial-hybrid':'부분 자세 + 배경','upper-hybrid':'등록 상체 + 배경',
  'reference-hybrid':'등록 착석 기준 + 의자 점유','occupancy-test':'임시 점유 전용','ai-fallback':'AI 오류 · 배경 대체','dim-fallback':'저조도 배경 보조',background:'배경만 사용','pose-wait':'착석 자세 근거 대기'};
const formatPercent=value=>Number.isFinite(value)?`${Math.round(value*100)}%`:'–';
const formatMs=value=>Number.isFinite(value)?`${Math.round(value)} ms`:'–';
const assetKinds={black:'암전',video:'실제 MP4 재생','video-held':'실제 MP4 프레임 유지',hold:'연출용 정지 프레임',still:'수동 정지 이미지',fallback:'정지 이미지 또는 이전 프레임으로 대체 중'};
const rejections={'uniform-light':'의자 영역 전체의 밝기 변화',standing:'의자 영역 안에서 서 있는 자세',outside:'감지된 사람의 골반·상체가 의자 영역 밖',
  insufficient:'의자 영역의 전경 분포 부족',posture:'앉은 자세 또는 기립 대비 높이 감소 근거 부족',reference:'등록된 착석 기준과 충분히 일치하지 않음',score:'합산 점유 점수가 기준 미만'};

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
  let revision = crypto.randomUUID(), permitOutput = false, ownsControl = false, useStills = false, operation='auto';
  let cameraWanted = false, cameraStatus = 'off', seen = null, cameraInfo = {}, notice = '', lastCapture = -Infinity, connectedAt = 0, captureSize='';
  let poseWorker, poseReady = false, poseBusy = false, poseState = '', poseResult, poseErrors = 0, lastPose = -Infinity;
  let poseTimes=[], poseRestarts=0, departureAt=-Infinity;
  let releaseControl, frameLost = false, cameraFaultAt=null, disconnectTimer, manualInhibit = false, restartAt = null, cameraCalibrated = false;
  let lastSnapshotAt = -Infinity, lastMediaError = '', preservedWarning = '', framerate = 0, screenWindowId = 0;
  let director,wizard,poseStatus='off',poseStartupTimer,checking=false;
  let detectionTest=false,occupancyOnly=false,testConfirmed=false,testDeparted=false;
  const sequence = new Sequence(state => {
    record(phases[state.phase]);
    renderState();
    publish();
  });

  const projection=runProjection('dual',media,new BroadcastChannel(snapshotKey),{root:node('operator-preview'),monitor:true,
    readPresentation:()=>director?.presentation(),onStatus:({assets,errors,elapsed,simulation})=>{
    for(const [index,actor] of ['mongdal','songaksi'].entries()){
      node(`asset-${actor}`).textContent=assets[index].name;
      node(`asset-state-${actor}`).textContent=assetKinds[assets[index].kind];
    }
    node('projection-elapsed').textContent=`${simulation?'미리보기':'현재 단계'} 경과 · ${elapsed===null?'–':`${(elapsed/1000).toFixed(1)}초`}`;
    node('preview-error').hidden=errors.length===0;
    node('preview-error').textContent=errors.join(' · ');
  }});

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
    const snapshot = {type: 'snapshot', at, revision, settings,timing:sequence.timing,state: sequence.state,
      preview: useStills, blackout: detectionTest || occupancyOnly || wizard?.recording() || sequence.blackout || (!permitOutput && !useStills)};
    channel.postMessage(snapshot);
    try { localStorage.setItem(snapshotKey, JSON.stringify(snapshot)); } catch { /* BroadcastChannel remains active. */ }
  }

  function renderState() {
    const phase = node('phase');
    phase.textContent = sequence.blackout ? '암전' : phases[sequence.state.phase];
    phase.dataset.active = String(visiblePhase(sequence.state.phase));
    phase.dataset.blackout = String(sequence.blackout);
    if(!director?.simulating())node('preview-phase').textContent=phase.textContent;
    node('mode').textContent = modes[operation];
    const canStart = operation==='manual' && (permitOutput || useStills) && !sequence.blackout && !detectionTest && !occupancyOnly;
    for (const id of ['seat', 'once', 'restart']) node(id).disabled = !canStart;
    node('leave').disabled=operation!=='manual';
    node('preview-option').hidden=operation!=='manual';
  }

  function blackout() {
    if (!ownsControl) { channel.postMessage({type: 'blackout'}); return; }
    director?.stop();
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
    if (operation!=='manual' || (!permitOutput && !useStills) || sequence.blackout || detectionTest || occupancyOnly) return;
    manualInhibit = true;
    if (!sequence.seat(now(),mode,settings.timing) && visiblePhase(sequence.state.phase)) {
      sequence.mode = mode;
      renderState();
    }
  }

  function setOperation(value) {
    if(value===operation)return;
    operation=value;
    useStills=false;
    node('preview').checked=false;
    restartAt=null;
    manualInhibit=Boolean(seen?.occupied || seen?.candidate);
    sequence.leave(now());
    record(modes[operation]);
    renderState();
    publish();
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
    clearTimeout(poseStartupTimer);
    const worker = poseWorker;
    poseWorker = null;
    worker?.terminate();
    poseReady = false;
    poseBusy = false;
    poseResult = null;
    poseState = '';
    poseStatus='off';
    poseErrors = 0;
    lastPose = -Infinity;
    poseTimes=[];
  }

  function startPose() {
    stopPose();
    if (!settings.poseFilter) return;
    poseState = '자세 분석 준비 중';
    poseStatus='loading';
    const failed = detail => {
      stopPose();
      poseStatus='error';
      poseState = `자세 분석을 시작할 수 없습니다${detail?` · ${detail}`:''}`;
      record('자세 분석 중단');
    };
    try {
      const worker = new Worker(new URL('./pose-worker.js', import.meta.url));
      poseWorker = worker;
      worker.onerror = event=>failed(event.message);
      poseStartupTimer=setTimeout(()=>failed('모델 준비 시간 초과'),15000);
      worker.onmessage = ({data}) => {
        if (worker !== poseWorker) return;
        if (data.type === 'ready') { clearTimeout(poseStartupTimer);poseReady=true;poseState='';poseStatus='ready'; }
        if (data.type === 'error' || (data.type === 'frame-error' && ++poseErrors >= 3)) {failed(data.message);return;}
        if (data.type === 'pose' || data.type === 'frame-error') poseBusy = false;
        if (data.type === 'pose') {
          poseErrors = 0;
          if(data.source!==lastPose)return;
          const received=performance.now();
          if(Number.isFinite(data.inferenceMs))poseTimes.push(received);
          poseTimes=poseTimes.filter(time=>received-time<2200);
          poseResult={...analyzePoses(data.poses,data.worlds,settings.roi,settings.mirror,settings.poseMin,null,occupancy.reference,settings.cameraAngle),at:data.source,
            inferenceMs:data.inferenceMs,latencyMs:received-data.source,unusable:data.unusable,source:data.method};
        }
      };
      worker.postMessage({type: 'init'});
    } catch(error) { failed(error.message); }
  }

  async function samplePose(time) {
    if (poseBusy && time-lastPose>2000 && poseRestarts<1) { poseRestarts++;startPose();return; }
    if (!poseReady || poseBusy || time - lastPose < 200) return;
    poseBusy = true;
    lastPose = time;
    const worker = poseWorker;
    try {
      const width = Math.min(video.videoWidth, 640);
      const bitmap = await createImageBitmap(video, {resizeWidth: width, resizeHeight: Math.round(width * video.videoHeight / video.videoWidth), resizeQuality: 'low'});
      if (worker !== poseWorker) { bitmap.close(); return; }
      const roi=settings.mirror?{...settings.roi,x:1-settings.roi.x-settings.roi.w}:settings.roi;
      worker.postMessage({type:'frame',source:time,bitmap,roi},[bitmap]);
    } catch { if (worker === poseWorker) poseBusy = false; }
  }

  function ignoreAuto() {
    if (sequence.mode === 'auto') sequence.leave(now());
    seen = null;
  }

  function reportCamera(info) {
    const previouslyCalibrated=cameraCalibrated;
    const recoverable = info.status==='lost' || (cameraFaultAt!==null && ['live','requesting'].includes(info.status));
    cameraStatus = info.status;
    cameraInfo = info;
    notice = info.message ?? '';
    preservedWarning=previouslyCalibrated?'카메라 연결 또는 모드 변경 · 빈 의자를 다시 보정하세요.':'';
    node('camera-status').textContent = {live: '연결됨', off: '꺼짐', requesting: '연결 중', lost: '연결 끊김', error: '오류'}[info.status];
    node('camera-status').dataset.live = String(info.status === 'live');
    node('calibrate').disabled = info.status !== 'live';
    node('camera-start').disabled = info.status === 'requesting';
    node('camera-stop').disabled = info.status === 'off';
    node('camera-placeholder').hidden = info.status === 'live';
    frameLost = false;
    framerate = 0;
    lastCapture = -Infinity;
    captureSize='';
    cameraCalibrated = false;
    occupancy.invalidate();
    wizard?.reset();
    canvas.width = canvas.height = 1;
    if (recoverable) {
      cameraFaultAt??=performance.now();
      if(seen)seen={...seen,suspended:true,entryValid:false};
    } else { cameraFaultAt=null;ignoreAuto(); }
    poseRestarts=0;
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
    if(messages[result.status]&&result.status.startsWith('calibration-'))preservedWarning=messages[result.status];
    if(result.status==='calibration-stale'){cameraCalibrated=false;ignoreAuto();wizard?.reset();record(messages[result.status]);}
    if (result.status === 'calibrated') { cameraCalibrated = true; preservedWarning = ''; record(messages.calibrated); }
    if (!seen?.occupied && result.occupied) record('착석 확인');
    if (seen?.occupied && !result.occupied && result.departed) { departureAt=performance.now();record('이탈 확인'); }
    if(detectionTest){
      if(result.occupied&&result.entryValid)testConfirmed=true;
      if(testConfirmed&&result.departed)testDeparted=true;
    }
    seen = result;
    if (result.departed || (Number.isFinite(result.raw) && result.raw<.10 && result.score<.13 && !result.occupied && !poseResult?.seated)) manualInhibit=false;
    applyAuto();
  }

  function automaticBlock(at=now()) {
    if(detectionTest)return '착석 감지 테스트 중 · 투사 차단';
    if(occupancyOnly)return '임시 점유 전용 시험 중 · 투사 차단';
    if(wizard?.recording())return '착석 예시 기록 중 · 투사 일시 차단';
    if(operation!=='auto')return '수동 모드';
    if(sequence.blackout)return '즉시 암전 상태';
    if(cameraStatus!=='live'||frameLost||cameraFaultAt!==null)return '카메라 영상 수신 대기';
    if(!cameraCalibrated)return '빈 의자 보정 필요';
    if(seen?.suspended)return '노출 또는 카메라 신호가 불안정함';
    if(!seen?.entryValid)return seen?.candidate?'연속 착석 확인 중':rejections[seen?.rejection]??'안정된 착석 대기';
    if(manualInhibit)return '안전을 위해 관객이 일어선 뒤 다시 착석해야 함';
    if(at<sequence.cooldownUntil)return '이전 관객 종료 후 대기 중';
    if(!permitOutput)return checking?'착석 확인됨 · MP4 검사 중':'착석 확인됨 · MP4 재생 검증 실패';
    return '';
  }

  function applyAuto() {
    if(operation!=='auto'||detectionTest||occupancyOnly||wizard?.recording()||sequence.mode!=='auto'||sequence.blackout||!seen)return;
    if (seen.suspended || cameraFaultAt!==null) {
      if (!seen.occupied && cameraFaultAt===null) sequence.leave(now());
      return;
    }
    if (manualInhibit) return;
    if (!seen.occupied && !seen.candidate && !['idle', 'candidate'].includes(sequence.state.phase)) sequence.leave(now());
    else {
      sequence.candidate(seen.candidate, now());
      const at=now();
      if(seen.occupied&&!automaticBlock(at))sequence.seat(at,'auto',settings.timing);
    }
  }

  const camera = new CameraInput(video, reportCamera, time => {
    if(video.videoWidth<1)return;
    const size=`${video.videoWidth}×${video.videoHeight}`;
    if (captureSize && size!==captureSize) {
      occupancy.invalidate();cameraCalibrated=false;poseResult=null;lastPose=-Infinity;ignoreAuto();wizard?.reset();
      preservedWarning='카메라 해상도 변경 · 빈 의자를 다시 보정하세요.';
      frame.style.aspectRatio=String(video.videoWidth/video.videoHeight);
      record('카메라 해상도 변경 · 빈 의자 재보정 필요');
    }
    captureSize=size;
    if(settings.poseFilter)samplePose(time);
    if(time-lastCapture<105)return;
    lastCapture=time;
    if (frameLost) {
      frameLost = false;
      cameraFaultAt=null;
      record('영상 프레임 수신 복구');
    }
    const height = Math.max(40, Math.round(160 * video.videoHeight / video.videoWidth));
    if (canvas.width !== 160 || canvas.height !== height) { canvas.width = 160; canvas.height = height; }
    context.setTransform(settings.mirror ? -1 : 1, 0, 0, 1, settings.mirror ? 160 : 0, 0);
    context.drawImage(video, 0, 0, 160, height);
    const rgba = context.getImageData(0, 0, 160, height).data;
    const luma = new Uint8Array(160 * height);
    for (let i = 0, k = 0; i < luma.length; i++, k += 4) luma[i] = (77 * rgba[k] + 150 * rgba[k + 1] + 29 * rgba[k + 2]) >> 8;
    const result=occupancy.sample(luma,160,height,time,poseResult,poseStatus==='error',occupancyOnly);
    if(result?.status==='uncalibrated' && cameraCalibrated){cameraCalibrated=false;record('카메라 영상 크기 변경 · 재보정 필요');}
    if (result && (cameraFaultAt===null || result.status==='calibrated')) {
      cameraFaultAt=null;
      diagnose(result);
    }
  });

  function beginCamera() {
    cameraWanted = true;
    camera.start(device.value, settings.quality);
  }

  function displayCamera() {
    const cameraMessage = node('camera-message');
    framerate = performance.now()-camera.lastFrame<1600 ? camera.fps() : 0;
    if (cameraStatus === 'live') {
      const {requested, actual, label} = cameraInfo;
      node('camera-format').textContent = `${requested.map(key => formats[key]).join(' → ')} / ${captureSize||`${actual.width??'?'}×${actual.height??'?'}`} · ${actual.frameRate ?? '–'} fps`;
      const status = frameLost ? '영상 프레임이 멈췄습니다. 자동 감지를 중지했습니다.' : preservedWarning ||
        (seen?.status === 'calibrating' ? `빈 의자 보정 중 · ${Math.round(seen.progress * 100)}%` : messages[seen?.status] ?? messages.uncalibrated);
      const fpsMessage = framerate > 0 && framerate < 9 ? ' · 저속 카메라' : '';
      const reason=poseReasons[seen?.poseReason];
      cameraMessage.textContent = [label, status + fpsMessage, reason, poseState].filter(Boolean).join(' · ');
    } else {
      node('camera-format').textContent = '–';
      cameraMessage.textContent = notice || (cameraStatus === 'requesting' ? '브라우저 카메라 권한을 기다리는 중입니다.' : '카메라 원본 영상은 저장되지 않습니다.');
    }
    const currentPose=poseResult&&performance.now()-poseResult.at<poseFreshMs?poseResult:null;
    const currentTime=performance.now();
    poseTimes=poseTimes.filter(time=>currentTime-time<2200);
    const inferenceFps=poseTimes.length>1?1000*(poseTimes.length-1)/(poseTimes.at(-1)-poseTimes[0]):null;
    node('measured-fps').textContent=`${framerate?framerate.toFixed(1):'–'} / ${inferenceFps?.toFixed(1)??'–'}`;
    node('inference-time').textContent=`${formatMs(currentPose?.inferenceMs)} / ${formatMs(currentPose?.latencyMs)}`;
    node('pose-confidence').textContent=formatPercent(currentPose?.confidence);
    node('confidence').textContent = `${formatPercent(seen?.raw)} / ${Number.isFinite(seen?.raw)?formatPercent(seen.score):'–'}`;
    node('confidence-meter').value = seen?.score ?? 0;
    node('brightness').textContent = `${seen?seen.brightness.toFixed(1):'–'} / ${cameraCalibrated?'보정 완료':seen?.status==='calibrating'?'보정 중':'보정 필요'}`;
    const signal=node('detection-state');
    const [label,level]=seen?.persistent?['감지 불가 · 조명 확인','red'] :
      frameLost||cameraFaultAt!==null||seen?.suspended ? ['감지 일시 불확실','yellow'] : cameraStatus==='error'||cameraStatus==='lost' ? ['카메라 오류','red'] : cameraStatus!=='live' ? ['카메라 대기','red'] :
      !seen?.occupied && currentTime-departureAt<1500?['이탈 확인','red'] :
      seen?.occupied ? (seen.entryValid?['착석 확인','green']:['이탈 확인 중','yellow']) : seen?.candidate?['착석 가능성 확인 중','yellow'] :
      currentPose?.present?[`착석 미확인 · ${rejections[seen?.rejection]??poseReasons[currentPose.reason]??'판정 근거 확인'}`,'yellow'] : currentPose && !currentPose.unusable ? ['사람 감지 없음','red'] : ['유효 착석 없음','red'];
    if(signal.textContent!==label)signal.textContent=label;
    signal.dataset.level=level;
    if(node('debug').checked)drawPose(node('pose-overlay'),currentPose,level==='green'?'#a0f2ab':level==='yellow'?'#ffd280':'#f9a1a1',seen?.evidenceBox);
    const frames=cameraStatus==='live'&&!frameLost&&performance.now()-camera.lastFrame<1550&&camera.lastFrame>0;
    const usable=frames&&currentPose&&!currentPose.unusable;
    const detected=usable&&currentPose.present;
    const block=automaticBlock();
    const seconds=value=>Number.isFinite(value)?`${(value/1000).toFixed(1)}초`:'–';
    const height=seen?.heightChange;
    const diagnostics={camera:{live:'연결됨',requesting:'권한·연결 확인 중',lost:'연결 끊김',error:'연결 또는 권한 오류',off:'꺼짐'}[cameraStatus],
      frames:frames?'수신 중':frameLost?'수신 중단':cameraStatus==='live'?'프레임 대기':'수신 없음',
      model:{off:settings.poseFilter?'미실행':'설정에서 꺼짐',loading:'불러오는 중',ready:'준비됨',error:'실패'}[poseStatus],
      person:!usable?'판정 불가':detected?'감지됨':'감지 없음',pose:currentPose?.unusable?'암부 신호 부족':detected?(currentPose.source==='chair'?'의자 영역 관절':'전체 영상 관절'):'관절 자료 없음',
      roi:!detected?'대기':currentPose.inChair?'의자 영역 안':'의자 영역 밖',
      seated:seen?.entryValid?'착석 확인':detected&&currentPose.reason==='standing'?'서 있는 자세':detected&&currentPose.seated?'착석 자세 · 점유 확인 중':'불확실',
      occupied:!frames||!cameraCalibrated?'판정 불가':seen?.suspended?'판정 보류':seen?.occupied?'예':'아니요',
      reason:seen?.suspended?(messages[seen.status]??'판정 보류'):seen?.occupied?'점유 유지':
        rejections[seen?.rejection]??poseReasons[seen?.poseReason]??(seen?.candidate?'연속 착석 확인 중':cameraCalibrated?'착석 근거 대기':'빈 의자 보정 필요'),
      method:methods[seen?.method]??(cameraCalibrated?'보류':'빈 의자 보정 필요'),
      calibrated:cameraCalibrated?'완료':seen?.status==='calibrating'?'진행 중':'미완료',
      'pose-seat':detected?formatPercent(seen?.poseConfidence??currentPose.seatedConfidence):'–',
      fusion:`${formatPercent(seen?.fusionScore)} / ${formatPercent(seen?.threshold)}`,
      stable:`${seconds(seen?.stableMs)} / ${seconds(seen?.requiredMs)}`,
      auto:block?'아니요':'예','auto-block':block||'없음',
      foreground:[seen?.coverage,seen?.torso,seen?.seat,seen?.rows].map(formatPercent).join(' / '),
      'height-change':height?(Number.isFinite(height.reduction)?formatPercent(height.reduction):'골반·상체 하강 비교'):'기립 기준 대기',
      reference:`${occupancy.reference?'사용 중':settings.seatReference?'저장됨 · 현장 재확인 필요':'미등록'} / ${formatPercent(seen?.referenceScore)}`,
      sensor:!cameraCalibrated||seen?.suspended?'판정 보류':({empty:'빈 의자',candidate:'착석 후보',seated:'착석 확정',departing:'이탈 확인 중'}[seen?.state]??'판정 대기'),
      media:checking?'검사 중':permitOutput?'재생 준비 완료':'재생 검증 실패',
      scene:sequence.blackout||detectionTest||occupancyOnly||wizard?.recording()?'투사 차단':phases[sequence.state.phase]??'대기'};
    for(const [key,value] of Object.entries(diagnostics)){const output=node(`diag-${key}`);if(output.textContent!==value)output.textContent=value;}
    const result=node('seated-test-result');
    const testMessage=testDeparted?'착석 확인과 이탈 확인 완료':testConfirmed?'착석 확인 완료 · 이제 자리에서 일어나세요':
      !cameraCalibrated?'빈 의자를 보정한 뒤 관객이 앉아 주세요':`착석 확인 대기 · ${diagnostics.reason}`;
    result.hidden=!detectionTest;
    if(detectionTest&&result.textContent!==testMessage)result.textContent=testMessage;
    wizard?.update({frames,poseEnabled:settings.poseFilter,poseReady:poseStatus==='ready',occupancyOnly,calibrated:cameraCalibrated,pose:currentPose,occupancy:seen,roi:settings.roi,geometry:{
      width:video.videoWidth,height:video.videoHeight,roi:calibrationKey(settings.roi,settings.mirror)}});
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
      preservedWarning='카메라 또는 의자 영역 설정 변경 · 빈 의자를 다시 보정하세요.';
      poseResult=null;
      lastPose=-Infinity;
      wizard?.reset();
      ignoreAuto();
    }
    try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch { /* Current tab still operates. */ }
    syncForm();
    publish();
  }

  const roiFields = fields(node('roi-fields'), [['x','왼쪽',0,1,.01], ['y','위쪽',0,1,.01],
    ['w','너비',.15,1,.01], ['h','높이',.15,1,.01]], (key, value) => updateSettings({...settings, roi: {...settings.roi, [key]: value}}, true));
  const detectFields = fields(node('detect-fields'), [['enter','착석 기준',.3,.9,.01], ['exit','이탈 기준',.1,.72,.01],
    ['enterMs','착석 유지 시간 (ms)',300,3500,50], ['exitMs','이탈 유지 시간 (ms)',350,3500,50],
    ['lowLight','저조도 민감도',0,1,.05],
    ['poseMin','최소 관절 가시도',.4,.86,.01]],
  (key, value) => updateSettings({...settings, [key]: value}));
  function syncForm() {
    node('quality').value = settings.quality;
    node('mirror').checked = settings.mirror;
    node('pose-filter').checked = settings.poseFilter;
    node('dim-fallback').checked = settings.dimFallback;
    node('ai-fallback').checked=settings.aiFallback;
    node('camera-angle').value=settings.cameraAngle;
    node('swap').checked = settings.swap;
    video.classList.toggle('mirror', settings.mirror);
    drawRoi();
    roiFields(settings.roi);
    detectFields(settings);
    director?.sync();
  }

  const bind = (id, event, callback) => node(id).addEventListener(event, callback);
  bind('quality', 'change', event => { updateSettings({...settings, quality: event.target.value}); if (cameraWanted) beginCamera(); });
  bind('device', 'change', () => { if (cameraWanted) beginCamera(); });
  bind('swap', 'change', event => updateSettings({...settings, swap: event.target.checked}));
  bind('mirror', 'change', event => updateSettings({...settings, mirror: event.target.checked}, true));
  bind('pose-filter', 'change', event => {
    updateSettings({...settings, poseFilter: event.target.checked});
    if (cameraStatus === 'live') startPose();
  });
  bind('pose-retry','click',()=>{
    if(cameraStatus!=='live')return;
    poseRestarts=0;
    if(!settings.poseFilter)updateSettings({...settings,poseFilter:true});
    startPose();
  });
  bind('dim-fallback','change',event=>updateSettings({...settings,dimFallback:event.target.checked}));
  bind('ai-fallback','change',event=>updateSettings({...settings,aiFallback:event.target.checked}));
  bind('camera-angle','change',event=>updateSettings({...settings,cameraAngle:event.target.value}));
  bind('easy-seated','click',()=>{
    updateSettings({...settings,...easySeatedDetection});
    record('쉬운 착석 감지 · Easy Seated Detection 적용');
  });
  bind('occupancy-only','change',event=>{
    occupancyOnly=event.target.checked;
    occupancy.resetEvidence();
    manualInhibit=Boolean(seen?.occupied);
    if(occupancyOnly){restartAt=null;sequence.leave(now());}
    node('occupancy-warning').hidden=!occupancyOnly;
    record(occupancyOnly?'임시 점유 전용 모드 시작':'임시 점유 전용 모드 종료');
    renderState();publish();displayCamera();
  });
  bind('test-seated','click',event=>{
    detectionTest=!detectionTest;
    testConfirmed=false;testDeparted=false;
    event.currentTarget.setAttribute('aria-pressed',String(detectionTest));
    event.currentTarget.textContent=detectionTest?'착석 감지 테스트 종료':'착석 감지 테스트';
    if(detectionTest){restartAt=null;sequence.leave(now());}
    else manualInhibit=Boolean(seen?.occupied);
    record(detectionTest?'착석 감지 테스트 · 투사 차단':'착석 감지 테스트 종료');
    renderState();publish();displayCamera();
  });
  bind('media-recheck','click',checkMedia);
  bind('debug','change',event=>{
    node('pose-overlay').hidden=!event.target.checked;
    displayCamera();
  });
  bind('mode-auto','change',()=>setOperation('auto'));
  bind('mode-manual','change',()=>setOperation('manual'));
  bind('camera-start', 'click', beginCamera);
  bind('camera-stop', 'click', () => { cameraWanted = false; camera.stop(); reportCamera({status: 'off'}); });
  function beginCalibration(){
    if(cameraStatus!=='live')return;
    ignoreAuto();
    occupancy.calibrate();
    cameraCalibrated = false;
    preservedWarning = '';
    record('빈 의자 보정 시작');
  }
  bind('calibrate','click',()=>{wizard?.reset();beginCalibration();});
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
    if(operation!=='manual')return;
    restartAt = null;
    sequence.leave(now());
    useStills = event.target.checked;
    record(useStills ? '리허설 모드 시작' : '리허설 모드 종료');
    renderState();
    publish();
  });
  function applyProfile(value,mode){
    const previous=settings.quality;
    updateSettings(value,true);
    node(mode==='manual'?'mode-manual':'mode-auto').checked=true;
    setOperation(mode==='manual'?'manual':'auto');
    if(cameraWanted && previous!==settings.quality)beginCamera();
    else if(cameraStatus==='live')startPose();
  }
  bind('original-preset','click',()=>{
    applyProfile(defaults,'auto');
    record('기존 기본값 적용');
  });
  bind('export', 'click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({version: 1, settings}, null, 2)], {type: 'application/json'}));
    const link = Object.assign(document.createElement('a'), {href: url, download: 'empty_wedding_seat_settings.json'});
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  bind('import-trigger','click',()=>node('import').click());
  bind('import', 'change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 25000) throw Error('설정 파일 크기가 너무 큽니다.');
      const input = JSON.parse(await file.text());
      if (input.version !== 1 || typeof input.settings !== 'object' || !input.settings) throw Error('지원하지 않는 설정 형식');
      applyProfile(input.settings,operation);
      record('설정 가져오기 완료');
    } catch (error) { record(`설정 가져오기 실패 · ${error.message}`); }
  });

  director=createDirector(node,media,{getSettings:()=>settings,update:updateSettings,applyProfile,operation:()=>operation,
    refresh:projection.refresh,record});
  wizard=createCalibration(node,{beginEmpty:beginCalibration,applyReference:value=>{
    occupancy.useReference(value);
    manualInhibit=Boolean(seen?.occupied);
    ignoreAuto();
  },getSavedReference:()=>settings.seatReference,commitReference:(value,name)=>{
    const next={...settings,seatReference:value};
    if(!director.saveProfile(name,next))return false;
    updateSettings(next);return true;
  },record});
  node('pose-overlay').hidden=!node('debug').checked;

  let drag;
  const point = event => {
    const box = frame.getBoundingClientRect();
    return {x: clamp((event.clientX - box.left) / box.width, 0, 1), y: clamp((event.clientY - box.top) / box.height, 0, 1)};
  };
  const rectangle = (a, b) => ({x: Math.min(a.x,b.x), y: Math.min(a.y,b.y), w: Math.abs(a.x-b.x), h: Math.abs(a.y-b.y)});
  const resizeRoi = (roi,dx,dy) => ({...roi,w:clamp(roi.w+dx,.15,1-roi.x),h:clamp(roi.h+dy,.15,1-roi.y)});
  const editedRoi = (gesture,end) => gesture.resize ?
    resizeRoi(gesture.roi,end.x-gesture.start.x,end.y-gesture.start.y) : rectangle(gesture.start,end);
  frame.addEventListener('pointerdown', event => {
    if (cameraStatus !== 'live' || event.button !== 0) return;
    drag = {start:point(event),roi:settings.roi,resize:event.target.closest('#roi-resize')};
    frame.setPointerCapture(event.pointerId);
  });
  frame.addEventListener('pointermove', event => { if (drag) drawRoi(editedRoi(drag, point(event))); });
  frame.addEventListener('pointercancel', () => { drag = null; drawRoi(); });
  frame.addEventListener('pointerup', event => {
    if (!drag) return;
    const roi = editedRoi(drag, point(event));
    const tooSmall=roi.w<.15||roi.h<.15;
    drag = null;
    if (!tooSmall && calibrationKey(roi,settings.mirror)!==calibrationKey(settings.roi,settings.mirror)) updateSettings({...settings, roi}, true);
    else drawRoi();
    if(tooSmall&&(roi.w>.025||roi.h>.025))preservedWarning='의자 영역이 너무 작습니다. 화면 너비와 높이의 각각 15% 이상으로 그리세요.';
  });
  bind('roi-resize','keydown',event=>{
    const delta={ArrowLeft:[-.01,0],ArrowRight:[.01,0],ArrowUp:[0,-.01],ArrowDown:[0,.01]}[event.key];
    if(!delta||cameraStatus!=='live')return;
    event.preventDefault();
    const roi=resizeRoi(settings.roi,...delta);
    if(calibrationKey(roi,settings.mirror)!==calibrationKey(settings.roi,settings.mirror))updateSettings({...settings,roi},true);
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
    if (data?.type === 'projector-close' && projectors.delete(data.id)) record('프로젝터 창 연결 종료');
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
    for (const [id, value] of projectors) if (now() - value.at >= staleMs) {
      projectors.delete(id);
      record(`프로젝터 신호 종료 · ${value.view}`);
    }
    node('connections').textContent = `${projectors.size}개 연결`;
    node('projector-fallback').hidden=![...projectors.values()].some(data=>data.fallback);
    const selected=[...projectors.values()].find(data=>data.view===node('layout-view').value&&Number.isFinite(data.aspect)&&data.aspect>0);
    const aspect=String(selected?.aspect??16/9);
    if(node('operator-preview').style.aspectRatio!==aspect)node('operator-preview').style.aspectRatio=aspect;
    for (const button of projectorButtons) button.dataset.linked = String([...projectors.values()].some(data => data.view === button.dataset.view));
    const failures = [...projectors.values()].flatMap(data => data.errors ?? []);
    if (failures.length) {
      const error = [...new Set(failures)].join(' · ');
      node('projector-message').textContent = error;
      if (lastMediaError !== error) {
        lastMediaError = error;
        record(`투사 오류 · ${error}`);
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
        cameraFaultAt??=performance.now();
        if(seen)seen={...seen,suspended:true,entryValid:false};
        record('영상 프레임 정지 · 기존 장면 유지');
      }
      if(cameraFaultAt!==null && performance.now()-cameraFaultAt>=sensorGraceMs){
        cameraFaultAt=null;
        manualInhibit=Boolean(seen?.occupied);
        occupancy.resetEvidence();
        ignoreAuto();
        record('카메라 신호 장기 끊김 · 자동 장면 종료');
      }
      applyAuto();
      sequence.tick(time,media,operation==='manual' || Boolean(seen?.entryValid && !seen.suspended && !frameLost && cameraFaultAt===null));
      if (restartAt !== null && sequence.seat(time,'manual',settings.timing)) restartAt = null;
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
  async function checkMedia(){
    if(checking)return;
    checking=true;
    node('media-recheck').disabled=true;
    node('media-list').replaceChildren();
    const total=actors.length*media.kinds.length;
    node('media-status').textContent=`MP4 재생 확인 중 · 0 / ${total}`;
    let count=0;
    try{
      const [results,anchorErrors]=await Promise.all([verifyMedia(media,({name,status,info})=>{
        const item = document.createElement('li');
        item.dataset.status=status;
        item.textContent=`${name}.mp4 · ${info}`;
        node('media-list').append(item);
        node('media-status').textContent=`MP4 재생 확인 중 · ${++count} / ${total}`;
      }),verifyAnchors(media)]);
      for(const path of anchorErrors){
        const item=document.createElement('li');
        item.dataset.status='error';
        item.textContent=`${path.split('/').at(-1)} · 자세 이미지 불러오기 실패`;
        node('media-list').append(item);
      }
      permitOutput=results.length===total&&results.every(result=>result.status==='ready')&&!anchorErrors.length;
      node('media-status').textContent=permitOutput?`검수 등록 영상 ${total}개 재생 준비 완료`:
        '영상 검증 실패 · 영상 파일 상태를 확인하세요. 수동 정지 이미지 리허설은 사용할 수 있습니다.';
    }finally{
      checking=false;
      node('media-recheck').disabled=false;
      renderState();
      publish();
    }
  }
  checkMedia();
}
