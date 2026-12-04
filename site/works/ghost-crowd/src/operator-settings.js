export const defaults = Object.freeze({
  cameraId: "", cameraWidth: 640, cameraFps: 30, mirrorCamera: true,
  cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0,
  pixelDifference: 24, presencePercent: 1.8, compensateLight: true, stillSensitivity: 0.012,
  gatherSeconds: 1.8, followSmoothing: 0.065, waveSeconds: 5.4,
  scale: 94, travel: 62, centerX: 50, centerY: 50,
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
  ]],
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
