import {clamp} from './core.mjs';
import {analyzePoses,poseFreshMs} from './pose.mjs';

export const sensorGraceMs = 2800;

export class Occupancy {
  constructor(settings) {
    this.settings = settings;
    this.invalidate();
  }

  invalidate() {
    this.background = null;
    this.calibration = null;
    this.lastFrame = null;
    this.shape = '';
    this.lastAt = null;
    this.resetEvidence();
  }

  resetEvidence() {
    this.pendingAt = null;
    this.pendingExitAt = null;
    this.invalidAt = null;
    this.emptySince = null;
    this.occupied = false;
    this.confidence = 0;
  }

  calibrate() {
    this.invalidate();
    this.calibration = {start: null, frames: 0, sum: null, squares: null};
  }

  sample(luma,width,height,at,pose=null,poseFailed=false) {
    const shape = `${width}x${height}`;
    if (this.shape && this.shape !== shape) this.invalidate();
    this.shape = shape;
    if (this.lastAt !== null && at <= this.lastAt) return null;
    if (this.lastAt !== null && at - this.lastAt > 800) {
      this.pendingAt = null;
      this.pendingExitAt = null;
    }
    const dt = this.lastAt === null ? 120 : Math.min(200, at - this.lastAt);
    this.lastAt = at;
    const {x, y, w, h} = this.settings.roi;
    const left = Math.floor(x * width), top = Math.floor(y * height);
    const right=Math.min(width,Math.ceil((x+w)*width)),bottom=Math.min(height,Math.ceil((y+h)*height));
    const count = (right - left) * (bottom - top);
    let total = 0, lit = 0;
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const value = luma[row * width + col];
        total += value;
        if (value >= 18) lit++;
      }
    }
    const brightness = total / count;
    const light = lit / count;
    const info = {occupied: this.occupied, candidate: false, score: this.confidence, brightness, light, at, entryValid:false};
    const poseFresh=Boolean(pose&&at-pose.at<=poseFreshMs&&at>=pose.at);
    const strongPose=this.settings.poseFilter&&poseFresh&&pose.seated&&pose.reliable!==false;
    const seatedShape=strongPose||(this.settings.poseFilter&&poseFresh&&pose.partialSeat&&pose.inChair);
    if (this.calibration) {
      if (poseFresh && pose.seated) { this.calibration=null;return {...info,status:'calibration-occupied'}; }
      return {...info, ...this.learn(luma, at, brightness, light)};
    }
    if (!this.background) return {...info, status: 'uncalibrated'};
    if (brightness < 3.5 && light < .018) return this.defer(info, 'dark');

    const {mean, noise, light: referenceLight} = this.background;
    const outside = [];
    for (let row = 1; row < height - 1; row += 3) {
      for (let col = 1; col < width - 1; col += 3) {
        if (row >= top && row < bottom && col >= left && col < right) continue;
        const i = row * width + col;
        if (mean[i] > 9 || luma[i] > 9) outside.push(luma[i] - mean[i]);
      }
    }
    outside.sort((a, b) => a - b);
    const shift = outside[Math.floor(outside.length / 2)] ?? 0;
    const changedOutside = outside.filter(value => Math.abs(value) > 22).length / Math.max(1, outside.length);
    const frameMotion = this.lastFrame ? this.measureMotion(luma) : 0;
    this.lastFrame = new Uint8Array(luma);
    if ((outside.length > 32 && Math.abs(shift) > 19 && changedOutside > .55) ||
        (!seatedShape && light < referenceLight * .19 && brightness < this.background.brightness * .31) ||
        (frameMotion > .55 && Math.abs(shift) > 11)) return this.defer(info, 'exposure');
    this.invalidAt = null;

    const mask = new Uint8Array(luma.length);
    let darker=0,brighter=0;
    const floor = 15 - 8 * this.settings.lowLight;
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const i = row * width + col;
        const correction = clamp(shift, -9, 9) * Math.min(1, mean[i] / 18);
        const difference=luma[i]-mean[i]-correction;
        if(Math.abs(difference)>Math.max(floor,noise[i]*3+5)){
          mask[i]=1;
          if(difference>0)brighter++;else darker++;
        }
      }
    }
    const evidence = this.spatial(mask,width,height,left,top,right,bottom);
    const raw = clamp((evidence.coverage * 1.65 + evidence.torso * .75 + evidence.seat * .55) *
      clamp(evidence.rows * 1.45, .24, 1), 0, 1);
    const smoothing = 1 - Math.exp(-dt / (this.occupied ? 230 : 170));
    this.confidence += (raw - this.confidence) * smoothing;

    const veto=this.settings.poseFilter&&poseFresh&&pose.reliable&&!pose.seated&&pose.inChair;
    const partial=this.settings.poseFilter&&poseFresh&&pose.partialSeat&&!veto;
    const upper=partial&&pose.upperSeat;
    const poseFallback = this.settings.poseFilter && this.settings.dimFallback && !veto && !strongPose &&
      Math.min(brightness, this.background.brightness) < 20;
    const failureFallback=this.settings.poseFilter&&poseFailed&&this.settings.aiFallback;
    const backgroundOnly=poseFallback||failureFallback;
    const method=strongPose?'hybrid':upper?'upper-hybrid':partial?'partial-hybrid':failureFallback?'ai-fallback':poseFallback?'dim-fallback':this.settings.poseFilter?'pose-wait':'background';
    const entryThreshold=Math.min(.95,this.settings.enter+(backgroundOnly&&!partial ? .12 : 0));
    const entryHold=this.settings.enterMs+(upper?650:partial?380:backgroundOnly?800:0);
    const fused=strongPose||upper?Math.max(this.confidence,(upper ? .52 : .60)*(pose.confidence??.8)+.40*this.confidence+.15):this.confidence;
    const shaped=evidence.torso>.15&&evidence.seat>.16&&evidence.rows>(backgroundOnly ? .52 : .32);
    const supported=strongPose?evidence.coverage>=.055&&this.confidence>=.13:upper?evidence.torso>=.22&&evidence.coverage>=.11:shaped;
    const uniformLightChange=!seatedShape && Math.max(darker,brighter)>count*.72&&Math.min(darker,brighter)<count*.035;
    const candidate = !this.occupied && !uniformLightChange && supported && fused >= entryThreshold &&
      (strongPose||partial||backgroundOnly||!this.settings.poseFilter);
    this.pendingAt = candidate ? (this.pendingAt ?? at) : null;
    if (this.pendingAt !== null && at - this.pendingAt >= entryHold) {
      this.occupied = true;
      this.pendingAt = null;
    }
    const exiting = this.occupied && !strongPose && this.confidence <= this.settings.exit;
    this.pendingExitAt = exiting ? (this.pendingExitAt ?? at) : null;
    const departed = this.pendingExitAt !== null && at - this.pendingExitAt >= this.settings.exitMs;
    if (departed) {
      this.occupied = false;
      this.pendingExitAt = null;
    }

    const confidentlyEmpty = !this.occupied && this.confidence < .07 && raw < .055 &&
      frameMotion < .04 && !strongPose && Math.abs(shift) <= 4;
    this.emptySince = confidentlyEmpty ? (this.emptySince ?? at) : null;
    if (this.emptySince !== null && at - this.emptySince > 6000) {
      for (let i = 0; i < mean.length; i++) mean[i] += .007 * (luma[i] - mean[i]);
    }
    return {...info, candidate: candidate && !this.occupied, occupied: this.occupied, score: this.confidence, raw,
      departed,person:poseFresh&&Boolean(pose.present),poseReason:poseFresh?pose.reason:null,method,
      rejection:uniformLightChange?'uniform-light':veto?'standing':!supported?'insufficient':null,
      entryValid:this.occupied && !exiting, status:method,
      enterProgress: this.pendingAt === null ? 0 : Math.min(1, (at - this.pendingAt) / entryHold),
      exitProgress: this.pendingExitAt === null ? 0 : Math.min(1, (at - this.pendingExitAt) / this.settings.exitMs),
      ...evidence};
  }

  learn(luma, at, brightness, light) {
    const session = this.calibration;
    session.start ??= at;
    session.sum ??= new Float32Array(luma.length);
    session.squares ??= new Float32Array(luma.length);
    session.frames++;
    for (let i = 0; i < luma.length; i++) {
      session.sum[i] += luma[i];
      session.squares[i] += luma[i] ** 2;
    }
    const progress = Math.min(1, (at - session.start) / 1700, session.frames / 8);
    if (progress < 1) return {status: 'calibrating', progress};
    this.calibration = null;
    if (brightness < 4 && light < .025) return {status: 'calibration-dark'};
    const mean = session.sum.map(sum => sum / session.frames);
    const noise = session.squares.map((sum, i) => Math.sqrt(Math.max(0, sum / session.frames - mean[i] ** 2)));
    if (noise.reduce((sum, value) => sum + (value > 15), 0) > noise.length * .10) {
      return {status: 'calibration-motion'};
    }
    this.background = {mean, noise, brightness, light};
    return {status: 'calibrated'};
  }

  spatial(mask,width,height,left,top,right,bottom) {
    const columns = right - left, rows = bottom - top;
    let foreground = 0, torso = 0, seat = 0, torsoSize = 0, seatSize = 0, activeRows = 0;
    let x0=right,y0=bottom,x1=left,y1=top;
    for (let y = top; y < bottom; y++) {
      const band = (y - top + .5) / rows;
      let rowCount = 0;
      for (let x = left; x < right; x++) {
        const central = x - left >= columns * .15 && x - left < columns * .85;
        const inTorso = central && band > .05 && band < .60;
        const atSeat = central && band >= .53 && band < .88;
        if (inTorso) torsoSize++;
        if (atSeat) seatSize++;
        const i = y * width + x;
        const neighbors = (x > left ? mask[i - 1] : 0) + (x + 1 < right ? mask[i + 1] : 0) +
          (y > top ? mask[i - width] : 0) + (y + 1 < bottom ? mask[i + width] : 0);
        if (!mask[i] || neighbors < 2) continue;
        foreground++;
        x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x+1);y1=Math.max(y1,y+1);
        rowCount++;
        if (inTorso) torso++;
        if (atSeat) seat++;
      }
      if (rowCount > columns * .17) activeRows++;
    }
    return {coverage: foreground / (rows * columns), torso: torso / Math.max(1, torsoSize),
      seat:seat/Math.max(1,seatSize),rows:activeRows/rows,
      evidenceBox:foreground>=rows*columns*.035?{x:x0/width,y:y0/height,width:(x1-x0)/width,height:(y1-y0)/height}:null};
  }

  measureMotion(luma) {
    let changed = 0;
    for (let i = 0; i < luma.length; i += 3) if (Math.abs(luma[i] - this.lastFrame[i]) > 14) changed++;
    return changed / Math.ceil(luma.length / 3);
  }

  defer(info, status) {
    this.pendingAt = null;
    this.pendingExitAt = null;
    this.emptySince = null;
    this.invalidAt ??= info.at;
    const persistent = info.at-this.invalidAt>=sensorGraceMs;
    if (persistent) {
      this.occupied = false;
      this.confidence = 0;
    }
    return {...info, status, suspended:true, persistent, occupied:this.occupied,score:this.confidence};
  }
}

export function poseVote(poses, roi, mirror) {
  return analyzePoses(poses,[],roi,mirror).seated;
}
