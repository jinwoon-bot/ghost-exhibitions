import {clamp} from './core.mjs';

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

  sample(luma, width, height, at, pose = null) {
    const shape = `${width}x${height}`;
    if (this.shape && this.shape !== shape) this.invalidate();
    this.shape = shape;
    if (this.lastAt !== null && at <= this.lastAt) return null;
    if (this.lastAt !== null && at - this.lastAt > 500) {
      this.pendingAt = null;
      this.pendingExitAt = null;
    }
    const dt = this.lastAt === null ? 120 : Math.min(200, at - this.lastAt);
    this.lastAt = at;
    const {x, y, w, h} = this.settings.roi;
    const left = Math.floor(x * width), top = Math.floor(y * height);
    const right = Math.ceil((x + w) * width), bottom = Math.ceil((y + h) * height);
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
    const info = {occupied: this.occupied, candidate: false, score: this.confidence, brightness, light, at};
    if (this.calibration) return {...info, ...this.learn(luma, at, brightness, light)};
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
        (light < referenceLight * .19 && brightness < this.background.brightness * .31) ||
        (frameMotion > .55 && Math.abs(shift) > 11)) return this.defer(info, 'exposure');
    this.invalidAt = null;

    const mask = new Uint8Array(luma.length);
    const floor = 15 - 8 * this.settings.lowLight;
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const i = row * width + col;
        const correction = clamp(shift, -9, 9) * Math.min(1, mean[i] / 18);
        if (Math.abs(luma[i] - mean[i] - correction) > Math.max(floor, noise[i] * 3 + 5)) mask[i] = 1;
      }
    }
    const evidence = this.spatial(mask, width, left, top, right, bottom);
    const raw = clamp((evidence.coverage * 1.65 + evidence.torso * .75 + evidence.seat * .55) *
      clamp(evidence.rows * 1.45, .24, 1), 0, 1);
    const smoothing = 1 - Math.exp(-dt / (this.occupied ? 230 : 170));
    this.confidence += (raw - this.confidence) * smoothing;

    const hasPose = pose && at - pose.at < 900;
    const poseFallback = this.settings.poseFilter && !hasPose && Math.min(brightness, this.background.brightness) < 19;
    const validPose = !this.settings.poseFilter || (hasPose && pose.seated) || poseFallback;
    const entryThreshold = Math.min(.95, this.settings.enter + (poseFallback ? .12 : 0));
    const entryHold = this.settings.enterMs + (poseFallback ? 350 : 0);
    const candidate = !this.occupied && validPose && this.confidence >= entryThreshold && evidence.torso > .15 && evidence.seat > .16;
    this.pendingAt = candidate ? (this.pendingAt ?? at) : null;
    if (this.pendingAt !== null && at - this.pendingAt >= entryHold) {
      this.occupied = true;
      this.pendingAt = null;
    }
    const exiting = this.occupied && this.confidence <= this.settings.exit;
    this.pendingExitAt = exiting ? (this.pendingExitAt ?? at) : null;
    if (this.pendingExitAt !== null && at - this.pendingExitAt >= this.settings.exitMs) {
      this.occupied = false;
      this.pendingExitAt = null;
    }

    const confidentlyEmpty = !this.occupied && this.confidence < .07 && raw < .055 &&
      frameMotion < .04 && !pose?.seated && Math.abs(shift) <= 4;
    this.emptySince = confidentlyEmpty ? (this.emptySince ?? at) : null;
    if (this.emptySince !== null && at - this.emptySince > 6000) {
      for (let i = 0; i < mean.length; i++) mean[i] += .007 * (luma[i] - mean[i]);
    }
    return {...info, candidate: candidate && !this.occupied, occupied: this.occupied, score: this.confidence,
      status: poseFallback ? 'dim-fallback' : this.settings.poseFilter && !hasPose ? 'pose-wait' : 'tracking',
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

  spatial(mask, width, left, top, right, bottom) {
    const columns = right - left, rows = bottom - top;
    let foreground = 0, torso = 0, seat = 0, torsoSize = 0, seatSize = 0, activeRows = 0;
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
        rowCount++;
        if (inTorso) torso++;
        if (atSeat) seat++;
      }
      if (rowCount > columns * .17) activeRows++;
    }
    return {coverage: foreground / (rows * columns), torso: torso / Math.max(1, torsoSize),
      seat: seat / Math.max(1, seatSize), rows: activeRows / rows};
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
    if (info.at - this.invalidAt >= 1900) {
      this.occupied = false;
      this.confidence = 0;
    }
    return {...info, status, suspended: true, occupied: this.occupied, score: this.confidence};
  }
}

const mean = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});

export function poseVote(poses, roi, mirror) {
  for (const pose of poses) {
    const valid = i => pose[i] && pose[i].visibility >= .37;
    if (![11, 12, 23, 24].every(valid)) continue;
    const hip = mean(pose[23], pose[24]), shoulder = mean(pose[11], pose[12]);
    const x = mirror ? 1 - hip.x : hip.x;
    const torso = hip.y - shoulder.y;
    if (x < roi.x || x > roi.x + roi.w || hip.y < roi.y + roi.h * .32 || hip.y > roi.y + roi.h * .96 || torso < .055) continue;
    for (const [h, k, a] of [[23, 25, 27], [24, 26, 28]]) {
      if (![h, k, a].every(valid) || pose[k].y < hip.y - .065) continue;
      const tx = pose[h].x - pose[k].x, ty = pose[h].y - pose[k].y, tz = ((pose[h].z ?? 0) - (pose[k].z ?? 0)) * .5;
      const sx = pose[a].x - pose[k].x, sy = pose[a].y - pose[k].y, sz = ((pose[a].z ?? 0) - (pose[k].z ?? 0)) * .5;
      const scale = Math.hypot(tx, ty, tz) * Math.hypot(sx, sy, sz);
      if (scale > .0004 && (tx * sx + ty * sy + tz * sz) / scale > -.90) return true;
    }
  }
  return false;
}
