import {actorOffset,clipRates,motionTiming,normalizeTiming,phaseLengths,timingDefaults} from './timeline.mjs';
import {cameraAngles,normalizeSeatReference} from './seat-reference.mjs';

export const actors = ['mongdal', 'songaksi'];
export const clipKinds = ['reveal', 'lean', 'breath_loop'];
export const viewNames = ['control', 'dual', 'left', 'right'];
export const snapshotKey = 'empty-wedding-seat:snapshot:v1';
export const settingsKey = 'empty-wedding-seat:settings:v1';
export const heartbeatMs = 250;
export const staleMs = 2500;
export const seatedWaitMs = 2000;
export const now = () => performance.timeOrigin + performance.now();
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export const easySeatedDetection = Object.freeze({enter:.48,exit:.25,enterMs:900,poseMin:.45});

export const defaults = Object.freeze({
  roi: {x: .33, y: .19, w: .34, h: .66}, mirror: false,
  enter: .58, exit: .31, enterMs: 1000, exitMs: 1400, lowLight: .55,
  quality: 'auto', poseFilter: true, poseMin: .52, dimFallback: true, swap: false,
  layout: {
    dual: {mongdal: {x: 25, y: 50, scale: 92, brightness: 100}, songaksi: {x: 75, y: 50, scale: 92, brightness: 100}},
    left: {mongdal: {x: 50, y: 50, scale: 94, brightness: 100}, songaksi: {x: 50, y: 50, scale: 94, brightness: 100}},
    right: {mongdal: {x: 50, y: 50, scale: 94, brightness: 100}, songaksi: {x: 50, y: 50, scale: 94, brightness: 100}},
  },
});

export function normalizeSettings(input) {
  const data = input ?? {};
  const bounded = (value, fallback, min, max) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
  const x = bounded(data.roi?.x, defaults.roi.x, 0, .85);
  const y = bounded(data.roi?.y, defaults.roi.y, 0, .85);
  const enter = bounded(data.enter, defaults.enter, .30, .90);
  const layout = {};
  for (const [view, figures] of Object.entries(defaults.layout)) {
    layout[view] = {};
    for (const [actor, fallback] of Object.entries(figures)) {
      const value = data.layout?.[view]?.[actor];
      layout[view][actor] = {
        x: bounded(value?.x, fallback.x, 3, 97), y: bounded(value?.y, fallback.y, 4, 96),
        scale: bounded(value?.scale, fallback.scale, 10, 100),
        brightness: bounded(value?.brightness, fallback.brightness, 15, 100),
        opacity:bounded(value?.opacity,100,0,100),safe:value?.safe!==false,
      };
    }
  }
  const roi = {x,y,w:bounded(data.roi?.w,Math.min(defaults.roi.w,1-x),.15,1-x),h:bounded(data.roi?.h,Math.min(defaults.roi.h,1-y),.15,1-y)};
  const signature=data.seatSignature;
  const seatSignature=signature && ['x','y','torso','aspect'].every(k=>Number.isFinite(signature[k])) &&
    signature.x>=0 && signature.x<=1 && signature.y>=0 && signature.y<=1 && signature.torso>=.04 && signature.torso<=1 &&
    signature.aspect>=.35 && signature.aspect<=4 && signature.roi===calibrationKey(roi,data.mirror===true) ?
    {x:signature.x,y:signature.y,torso:signature.torso,aspect:signature.aspect,roi:signature.roi,basis:signature.basis==='upper'?'upper':'hip'} : null;
  return {
    roi,seatSignature,seatReference:normalizeSeatReference(data.seatReference,calibrationKey(roi,data.mirror===true)),
    cameraAngle:cameraAngles.includes(data.cameraAngle)?data.cameraAngle:'auto',timing:normalizeTiming(data.timing),
    mirror: data.mirror === true, enter, exit: Math.min(enter - .08, bounded(data.exit, defaults.exit, .10, .72)),
    enterMs: bounded(data.enterMs, defaults.enterMs, 300, 3500),
    exitMs: bounded(data.exitMs, defaults.exitMs, 350, 3500),
    lowLight: bounded(data.lowLight, defaults.lowLight, 0, 1),
    quality: ['auto', 'hd', 'sd', 'native'].includes(data.quality) ? data.quality : defaults.quality,
    poseFilter: data.poseFilter !== false, poseMin:bounded(data.poseMin, defaults.poseMin,.4,.86),
    dimFallback:data.dimFallback!==false,aiFallback:data.aiFallback===true,swap:data.swap===true,layout,
  };
}

export function calibrationKey(roi,mirror) {
  return JSON.stringify([roi.x,roi.y,roi.w,roi.h,mirror]);
}

export function figureGeometry(layout,view,width,height) {
  const x=width*layout.x/100,y=height*layout.y/100;
  const requested=Math.min(height*layout.scale/100,width*(view==='dual'?.56:1));
  const available=2*Math.min(x,width-x,y,height-y);
  return {x,y,size:layout.safe===false?requested:Math.min(requested,available),clipping:requested-available>1};
}

export function readMedia(raw) {
  const clips = {};
  for (const actor of actors) {
    clips[actor] = {};
    for (const kind of clipKinds) {
      const key = `${actor}_${kind}`;
      const duration = raw?.clips?.[key]?.durationMs;
      if (Number.isFinite(duration) && duration >= 1000 && duration <= 30000) {
        clips[actor][kind] = {url: `assets/video_final/${key}.mp4`, duration};
      }
    }
  }
  return {clips, complete: actors.every(actor => clipKinds.every(kind => clips[actor][kind]))};
}

const nextPhase = {seated_wait: 'appearing', appearing: 'revealing', revealing: 'gazing', gazing: 'leaning', leaning: 'holding'};
export const visiblePhase = phase => ['appearing', 'revealing', 'gazing', 'leaning', 'holding'].includes(phase);

export class Sequence {
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.state = {phase: 'idle', since: 0, session: 0};
    this.mode = 'auto';
    this.blackout = false;
    this.cooldownUntil = 0;
    this.timing=timingDefaults;
  }

  phase(phase, at, extra = {}) {
    if (phase === this.state.phase) return;
    this.waitInterrupted = false;
    this.state = {phase, since: at, session: this.state.session, ...extra};
    this.onChange(this.state);
  }

  candidate(active, at) {
    if (this.mode !== 'auto' || this.blackout || at < this.cooldownUntil) return;
    if (active && this.state.phase === 'idle') this.phase('candidate', at);
    if (!active && this.state.phase === 'candidate') this.phase('idle', at);
  }

  seat(at, mode = 'auto', timing=timingDefaults) {
    if (this.blackout || !['idle', 'candidate'].includes(this.state.phase) || at < this.cooldownUntil) return false;
    this.mode = mode;
    this.timing=timing;
    this.phase('seated_wait', at, {session: this.state.session + 1});
    return true;
  }

  leave(at) {
    if (visiblePhase(this.state.phase)) this.phase('exiting', at, {from: this.state});
    else if (['candidate', 'seated_wait'].includes(this.state.phase)) this.finish(at);
  }

  finish(at) {
    this.mode = 'auto';
    this.cooldownUntil = at + this.timing.cooldown;
    this.phase('idle', at);
  }

  reset(at, blackout = false) {
    this.blackout = blackout;
    this.mode = 'auto';
    this.cooldownUntil = 0;
    this.phase('idle', at);
  }

  tick(at, media, seatValid = true) {
    if (this.state.phase === 'seated_wait') {
      if (!seatValid) { this.waitInterrupted=true; return; }
      if (this.waitInterrupted) { this.state = {...this.state,since:at}; this.waitInterrupted=false; }
    }
    const lengths=phaseLengths(media,this.timing,this.mode==='once'?this.timing.previewHold:Infinity);
    while (this.state.phase!=='exiting' && at >= this.state.since + (lengths[this.state.phase] ?? Infinity)) {
      const end = this.state.since + lengths[this.state.phase];
      if (this.state.phase === 'holding') this.leave(end);
      else this.phase(nextPhase[this.state.phase], end);
    }
    if (this.state.phase === 'exiting' && at - this.state.since >= this.timing.exit) this.finish(at);
  }
}

export function actorFrame(actor, state, at, media, timing=timingDefaults) {
  const phase = state.phase;
  if (phase === 'exiting') {
    const frozen = actorFrame(actor, state.from, state.since, media,timing);
    return {...frozen, hold: true, alpha: frozen.alpha * (1 - clamp((at - state.since) / timing.exit, 0, 1))};
  }
  const covered = `${actor}_covered`;
  const gaze = actor === 'mongdal' ? 'mongdal_scroll_lowered' : 'songaksi_gaze';
  const lean = actor === 'mongdal' ? 'mongdal_lean_with_scroll' : 'songaksi_lean';
  const elapsed = Math.max(0, at - state.since);
  if (!visiblePhase(phase)) return {still: covered, anchor:'covered', alpha: 0};
  if (phase === 'appearing') {
    const fraction = clamp((elapsed / timing.appear-(actor === 'songaksi' ? .073 : 0)) / .864, 0, 1);
    return {still: covered, anchor:'covered', alpha: fraction * fraction * (3 - 2 * fraction)};
  }
  if (phase === 'gazing') {
    const clip = media.clips[actor].reveal;
    return {still: gaze, anchor:'gaze', kind: 'reveal', alpha: 1, end: gaze, hold: true, elapsed: clip?.duration ?? 0};
  }
  if (phase === 'revealing' || phase === 'leaning') {
    const kind = phase === 'revealing' ? 'reveal' : 'lean';
    const t=elapsed-actorOffset(kind,actor,timing);
    if (kind === 'lean' && t < 0) return actorFrame(actor, {...state, phase: 'gazing'}, at, media,timing);
    const clip=media.clips[actor][kind], length=motionTiming(media,timing,kind).duration;
    const rate=clip?clamp(clip.duration/length,clipRates.min,clipRates.max):1;
    return {still: kind === 'reveal' ? covered : gaze, end: kind === 'reveal' ? gaze : lean,
      anchor:kind==='reveal'?'covered':'gaze', alpha: 1, kind, elapsed:t, rate, hold:t<0};
  }
  return {still: lean, anchor:'lean', end: lean, alpha: 1, kind: 'breath_loop', loop: true,
    elapsed,rate:timing.breathSpeed/100*(actor==='mongdal'?.93:1),breathLevel:timing.breathLevel/100};
}

export function actorForView(view, swap) {
  if (view === 'dual') return actors;
  return [((view === 'left') !== swap) ? 'mongdal' : 'songaksi'];
}

export function validSnapshot(snapshot, at) {
  return snapshot?.type === 'snapshot' && Number.isFinite(snapshot.at) && snapshot.at <= at + 100 && at - snapshot.at < staleMs;
}
