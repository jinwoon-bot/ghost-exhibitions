export const defaults = Object.freeze({
  cameraId: "", cameraWidth: 640, cameraFps: 30, mirrorCamera: true,
  cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0,
  pixelDifference: 24, presencePercent: 1.8, compensateLight: true, stillSensitivity: 0.012,
  gatherSeconds: 1.8, followSmoothing: 0.065, waveSeconds: 5.4,
  scale: 94, travel: 62, centerX: 50, centerY: 50,
  people: 3, inputMode: "camera", ghost1: "won-gwi", ghost2: "hands", ghost3: "dalgyal",
  cameraLeft: 0, cameraRight: 100, enterSeconds: 1.2, exitSeconds: 3, trailSeconds: 2.5,
  lagSeconds: 0.3, settleSeconds: 1.2, directionSeconds: 0.23, leadSeconds: 0.25,
  maxOpacity: 85, waveAmplitude: 1, damping: 0.84, videoRate: 1, crossfadeSeconds: 0.7,
  whitePoint: 0, contrast: 1, gamma: 1, feather: 12, renderFps: 60,
  soundLevel: 54,
});

export const tuningGroups = [
  ["감지 영역 · 각 가장자리에서 잘라낼 비율", [
    ["cropLeft", "왼쪽 (%)", 0, 40, 1], ["cropRight", "오른쪽 (%)", 0, 40, 1],
    ["cropTop", "위 (%)", 0, 40, 1], ["cropBottom", "아래 (%)", 0, 40, 1],
  ]],
  ["거리·조명과 움직임", [
    ["pixelDifference", "밝기 차이 기준", 8, 80, 1],
    ["presencePercent", "최소 감지 면적 (%)", 0.3, 15, 0.1],
    ["stillSensitivity", "정지 판정 기준", 0.002, 0.05, 0.001],
    ["gatherSeconds", "멈춘 뒤 집결 (초)", 0.5, 8, 0.1],
    ["followSmoothing", "따라오는 반응 속도", 0.015, 0.22, 0.005],
  ]],
  ["파도와 투사 위치", [
    ["waveSeconds", "파도 한 주기 (초)", 2, 12, 0.1],
    ["scale", "군집 크기 (%)", 45, 115, 1],
    ["travel", "좌우 이동 범위 (%)", 0, 100, 1],
    ["centerX", "투사 중심 좌우 (%)", 10, 90, 1],
    ["centerY", "투사 중심 상하 (%)", 10, 90, 1],
    ["cameraLeft", "카메라 왼쪽 기준 (%)", 0, 40, 1],
    ["cameraRight", "카메라 오른쪽 기준 (%)", 60, 100, 1],
  ]],
  ["등장과 잔상", [
    ["people", "최대 관객 수", 1, 3, 1],
    ["enterSeconds", "등장 (초)", 0.2, 5, 0.1],
    ["exitSeconds", "소멸 (초)", 0.5, 8, 0.1],
    ["trailSeconds", "잔상 (초)", 0.5, 7, 0.1],
    ["maxOpacity", "최대 농도 (%)", 15, 100, 1],
  ]],
  ["움직임과 영상", [
    ["lagSeconds", "따라오는 지연 (초)", 0.1, 1.8, 0.05],
    ["settleSeconds", "정지 후 감쇠 (초)", 0.2, 4, 0.1],
    ["directionSeconds", "방향 판정 완충 (초)", 0.1, 1, 0.05],
    ["leadSeconds", "진행 방향 선행 (초)", 0, 0.8, 0.05],
    ["waveAmplitude", "파도 변형 크기", 0, 2, 0.05],
    ["damping", "관성 감쇠", 0.55, 1.5, 0.05],
    ["videoRate", "영상 재생 배율", 0.5, 1.5, 0.05],
    ["crossfadeSeconds", "영상 전환 (초)", 0.1, 2, 0.05],
  ]],
  ["프로젝터 보정", [
    ["whitePoint", "흰색 기준 조정", -18, 18, 1],
    ["contrast", "귀신 대비", 0.3, 2.2, 0.05],
    ["gamma", "그림자 감마", 0.6, 2.2, 0.05],
    ["feather", "외곽 페더링 (%)", 4, 26, 1],
    ["renderFps", "렌더링 목표 FPS", 30, 60, 30],
  ]],
  ["전시 사운드", [["soundLevel", "사운드 볼륨 (%)", 0, 100, 1]]],
];

const storageKey = "ghost-exhibitions.ghost-crowd.settings.v1";

export function sanitizeSettings(input) {
  const source = input && typeof input === "object" ? input : {};
  const result = { ...defaults };
  for (const [, specs] of tuningGroups) {
    for (const [key, , min, max] of specs) {
      if (Number.isFinite(source[key])) result[key] = Math.max(min, Math.min(max, source[key]));
    }
  }
  for (const key of ["mirrorCamera", "compensateLight"]) {
    if (typeof source[key] === "boolean") result[key] = source[key];
  }
  if (typeof source.cameraId === "string") result.cameraId = source.cameraId;
  if ([0, 640, 1280, 1920].includes(source.cameraWidth)) result.cameraWidth = source.cameraWidth;
  if ([15, 30].includes(source.cameraFps)) result.cameraFps = source.cameraFps;
  for (const key of ["ghost1", "ghost2", "ghost3"]) {
    if (typeof source[key] === "string") result[key] = source[key];
  }
  if (["camera", "mouse", "simulation"].includes(source.inputMode)) result.inputMode = source.inputMode;
  result.people = Math.round(result.people);
  result.renderFps = result.renderFps < 45 ? 30 : 60;
  return result;
}

export function loadSettings() {
  try {
    return sanitizeSettings(JSON.parse(localStorage.getItem(storageKey)));
  } catch {
    return { ...defaults };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
