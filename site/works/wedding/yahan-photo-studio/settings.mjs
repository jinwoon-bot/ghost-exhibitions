import {displayDefaults,formats,outputViews} from './output.mjs';
import {actorDefaults,actors} from './studio-timeline.mjs';

export const settingsKey = 'yahanPhotoStudioCfg';
export const turnKey = 'yahanPhotoStudioTurn';
export const defaults = {
  version: 4, mirror: true, dmin: 3, dmax: 5, lead: 8, beat: 1, show: 20,
  seatHold: .8, exitHold: 2.5, readyDelay: 0, sensitivity: .55, brightness: 100,
  angle: 'front', upperWeight: 1, hipWeight: 1, kneeWeight: 1,
  sepia: true, debug: false, bgComp: true, keepChair: true, cam: '', calibration: null,
  cameraQuality:'auto', outputMode:'single', stageFormat:'standard', stageQuality:'hd',
  displays:Object.fromEntries(outputViews.map(view=>[view,displayDefaults])),
  actorLayout:Object.fromEntries(actors.map(actor=>[actor,actorDefaults])), swapActors:false,
  personZone: {x: 0, y: 0, w: 1, h: 1}, zone: {x: .30, y: .12, w: .40, h: .80},
  chair: {x: .35, y: .45, w: .30, h: .55},
};

export const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const limits = {
  dmin: [0, 60], dmax: [0, 60], lead: [4, 30], beat: [1, 3], show: [3, 120],
  seatHold: [.45, 6], exitHold: [2, 20], readyDelay: [0, 60], sensitivity: [.15, .85],
  brightness: [75, 175], upperWeight: [.3, 2], hipWeight: [.3, 2], kneeWeight: [.3, 2],
};

export function normalizeRect(rect, fallback = defaults.zone) {
  if (!rect || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(rect[key]))) rect = fallback;
  const w = clamp(rect.w, .08, 1), h = clamp(rect.h, .08, 1);
  return {x: clamp(rect.x, 0, 1 - w), y: clamp(rect.y, 0, 1 - h), w, h};
}

const sampleLength = 24 * 18;
function normalizeCalibration(value) {
  if (typeof value?.key !== 'string' || value.key.length > 1500) return null;
  const empty = Array.isArray(value.empty) && value.empty.length === sampleLength &&
    value.empty.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? value.empty : null;
  const seated = {};
  for (const key of ['head', 'shoulders', 'hips', 'knees']) {
    const point = value.seated?.[key];
    if (point && ['x', 'y'].every(axis => Number.isFinite(point[axis]) && point[axis] >= -.3 && point[axis] <= 1.3)) {
      seated[key] = {x: point.x, y: point.y};
    }
  }
  return {key: value.key, empty, seated: seated.shoulders && (seated.head || seated.hips) ? seated : null};
}

function normalizeDisplay(value) {
  const number=(key,min,max)=>Number.isFinite(value?.[key])?clamp(value[key],min,max):displayDefaults[key];
  return {fit:value?.fit==='cover'?'cover':'contain',mirror:value?.mirror===true,
    brightness:number('brightness',40,160),zoom:number('zoom',70,130),x:number('x',-20,20),y:number('y',-20,20)};
}

function normalizeActor(value) {
  return Object.fromEntries(Object.entries({x:[-30,30],y:[-30,30],scale:[50,150],brightness:[35,160]}).map(([key,[min,max]])=>
    [key,Number.isFinite(value?.[key])?clamp(value[key],min,max):actorDefaults[key]]));
}

export function normalizeSettings(input) {
  const result = {...defaults};
  for (const [key, [low, high]] of Object.entries(limits)) {
    if (Number.isFinite(input?.[key])) result[key] = clamp(input[key], low, high);
  }
  result.dmax = Math.max(result.dmin, result.dmax);
  for (const key of ['mirror', 'sepia', 'debug', 'bgComp', 'keepChair','swapActors']) {
    if (typeof input?.[key] === 'boolean') result[key] = input[key];
  }
  for (const key of ['zone', 'personZone', 'chair']) result[key] = normalizeRect(input?.[key], defaults[key]);
  if (['front', 'high', 'low', 'custom'].includes(input?.angle)) result.angle = input.angle;
  if (typeof input?.cam === 'string') result.cam = input.cam;
  if (['auto','balanced','low'].includes(input?.cameraQuality)) result.cameraQuality=input.cameraQuality;
  if (input?.outputMode==='pair') result.outputMode='pair';
  if (typeof input?.stageFormat==='string' && Object.hasOwn(formats,input.stageFormat)) result.stageFormat=input.stageFormat;
  if (['low','hd','full'].includes(input?.stageQuality)) result.stageQuality=input.stageQuality;
  result.displays=Object.fromEntries(outputViews.map(view=>[view,normalizeDisplay(input?.displays?.[view])]));
  result.actorLayout=Object.fromEntries(actors.map(actor=>[actor,normalizeActor(input?.actorLayout?.[actor])]));
  result.calibration = normalizeCalibration(input?.calibration);
  return result;
}

export function storeSettings(storage, settings) {
  try { storage.setItem(settingsKey, JSON.stringify(normalizeSettings(settings))); return true; }
  catch { return false; }
}

export function loadSettings(storage) {
  try {
    const previous = JSON.parse(storage.getItem(settingsKey));
    const settings = normalizeSettings(previous);
    if (previous && (previous.version !== defaults.version || Object.hasOwn(previous, 'autosave'))) storeSettings(storage, settings);
    return settings;
  } catch { return normalizeSettings(null); }
}

export function loadTurn(storage) {
  try {
    const saved = JSON.parse(storage.getItem(turnKey));
    if(!saved || typeof saved !== 'object') return null;
    const calibration = normalizeCalibration(saved);
    const owner = saved.owner && ['x','y'].every(key=>Number.isFinite(saved.owner[key]) && Math.abs(saved.owner[key])<2) ?
      {x:saved.owner.x,y:saved.owner.y} : null;
    return {key:calibration?.key ?? null, empty:calibration?.empty ?? null, owner, evidence:saved.evidence===true};
  } catch { return null; }
}
