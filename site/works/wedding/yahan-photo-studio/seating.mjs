import {clamp} from './settings.mjs';

export const SAMPLE_W = 24, SAMPLE_H = 18;
const groups = {head: [0], shoulders: [11,12], hips: [23,24], knees: [25,26], ankles: [27,28]};
const weights = {front: [1,1,1], high: [1.4,1.05,.65], low: [.8,1.15,1.25]};
const inside = (p, r, pad = 0) => p && p.x >= r.x - pad*r.w && p.x <= r.x + (1+pad)*r.w &&
  p.y >= r.y - pad*r.h && p.y <= r.y + (1+pad)*r.h;
const mean = points => points.length ? {
  x: points.reduce((n, p) => n+p.x, 0)/points.length,
  y: points.reduce((n, p) => n+p.y, 0)/points.length,
  quality: points.reduce((n, p) => n+p.visibility, 0)/points.length,
} : null;
const distance = (a, b, r) => Math.hypot((a.x-b.x)/r.w, (a.y-b.y)/r.h);
const median = list => list.sort((a,b) => a-b)[Math.floor(list.length/2)];
const unit = n => clamp(n, 0, 1);

export function measurePeople(landmarks, map, cfg, maskCoverage, aspect = 1) {
  const minimum = .56 - cfg.sensitivity*.34;
  const z = cfg.zone;
  return landmarks.flatMap((raw, index) => {
    const points = raw.map(p => ({...p, ...map(p), visibility: p.visibility ?? p.presence ?? 0}));
    const usable = i => points[i]?.visibility >= minimum && Number.isFinite(points[i].x) && Number.isFinite(points[i].y);
    const f = Object.fromEntries(Object.entries(groups).map(([key, indices]) => [key, mean(indices.filter(usable).map(i => points[i]))]));
    if (!f.shoulders || !f.head && !f.hips || [0,11,12,23,24].filter(usable).length < 3) return [];
    const {head, shoulders, hips} = f;
    const center = hips ? mean([{...hips, visibility: hips.quality}, {...shoulders, visibility: shoulders.quality}]) : shoulders;
    const anchor = hips ?? shoulders;
    const torso = hips ? Math.max(.045, Math.hypot((hips.x-shoulders.x)*aspect, hips.y-shoulders.y)) : null;
    const occupancy = maskCoverage(index);
    const inPerson = [center, shoulders, hips].some(p => inside(p, cfg.personZone));
    const nearChair = inPerson && [anchor,center,shoulders].some(p => inside(p, z, .06));
    const inChair = nearChair && inside(center, z, .015) && (inside(anchor,z,.06) || inside(shoulders,z));
    let compactLegs = 0, measuredLegs = 0, extended = false;
    for (const [hip,knee,ankle] of [[23,25,27],[24,26,28]]) {
      if (!usable(hip) || !usable(knee) || !torso) continue;
      const h = points[hip], k = points[knee], a = points[ankle];
      const step = (k.y-h.y)/torso, lowFoot = usable(ankle) ? (a.y-h.y)/torso : null;
      const side = Math.abs(k.x-h.x)*aspect/torso;
      measuredLegs++;
      if (step >= -.26 && step <= .48 && (lowFoot === null || lowFoot >= .24) ||
          step >= -.22 && step <= .68 && side >= .45 && lowFoot !== null && lowFoot >= .30 && lowFoot <= 1.42) compactLegs++;
      extended ||= step >= .65 && (lowFoot === null ? step >= .88 && side <= .36 : lowFoot >= 1.24);
    }
    const shoulderSpan = usable(11) && usable(12) ? Math.hypot((points[11].x-points[12].x)*aspect,points[11].y-points[12].y) : null;
    return [{index, points, f, center, anchor, inPerson, nearChair, inChair, torso, occupancy,
      compact:compactLegs>=2, oneCompact:measuredLegs===1 && compactLegs===1, standing:extended,
      shoulderSpan, quality: (shoulders.quality + (hips?.quality ?? head?.quality ?? 0))/2}];
  });
}

function referenceFit(f, reference, z, weighting) {
  if (!reference) return 0;
  let error = 0, total = 0, count = 0;
  for (const [key, weight] of Object.entries({head: .75*weighting[0], shoulders: 1.3*weighting[0], hips: 1.5*weighting[1], knees: .65*weighting[2]})) {
    if (!f[key] || !reference[key]) continue;
    const w = weight*f[key].quality;
    error += distance(f[key], reference[key], z)*w;
    total += w;
    count++;
  }
  return count >= 2 && total > 0 ? unit(1 - error/total*2.9) : 0;
}

function frameStats(pixels) {
  const level = pixels.reduce((sum, n) => sum+n, 0)/pixels.length;
  const contrast = Math.sqrt(pixels.reduce((sum, n) => sum+(n-level)**2, 0)/pixels.length);
  return {level, contrast};
}

export function frameDifference(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  const offsets = Array.from(a,(n,i)=>n-b[i]).sort((m,n)=>m-n);
  const middle = offsets[Math.floor(offsets.length/2)];
  // A visitor can cover most of the chair pixels. A remaining strip of background still measures exposure.
  const edge = offsets[Math.floor(offsets.length*(middle>=0?.20:.80))];
  const shift = middle>=0 ? clamp(edge,0,middle) : clamp(edge,middle,0);
  const changed = a.reduce((count,n,i) => count+(Math.abs(n-b[i]-clamp(shift,-11,11))>16 ? 1 : 0), 0)/a.length;
  return {shift, changed};
}

export class SeatingMonitor {
  constructor(turn = null) {
    this.locked = Boolean(turn);
    this.resume = turn;
    this.resetCamera();
  }

  resetCamera() {
    this.key = null;
    this.empty = null;
    this.seated = null;
    this.learning = null;
    this.previous = null;
    this.latest = null;
    this.standing = null;
    this.standingAt = null;
    this.standingAnchor = null;
    this.owner = null;
    this.exitPath = null;
    this.departureEvidence = false;
    this.departed = false;
    this.resetWindows();
  }

  resetWindows() {
    this.candidateAt = this.emptyAt = this.missingAt = null;
    this.candidateAnchor = null;
    this.motion = null;
    this.confirmed = false;
  }

  suspend() {
    this.previous = null;
    this.learning = null;
    this.standing = null;
    this.standingAt = null;
    this.standingAnchor = null;
    this.exitPath = null;
    this.resetWindows();
  }

  lock() {
    this.locked = true;
    this.departed = false;
    this.emptyAt = null;
    this.owner = this.latest?.primary?.anchor ?? null;
    this.exitPath = null;
    this.departureEvidence = Boolean(this.latest && (!this.latest.inChair && this.empty || this.latest.foreground >= .13));
  }

  release() {
    if (!this.locked || !this.departed) return false;
    this.locked = false;
    this.departed = false;
    this.owner = null;
    this.exitPath = null;
    this.resetWindows();
    return true;
  }

  snapshot() {
    return this.locked ? this.resume ?? {key:this.key, empty:this.empty, owner:this.owner, evidence:this.departureEvidence} : null;
  }

  sample({people, pixels, at, key, maskOccupied = false}, cfg) {
    if (this.key !== key) {
      this.resetCamera();
      this.key = key;
      if (cfg.calibration?.key === key) ({empty: this.empty, seated: this.seated} = cfg.calibration);
      if (this.resume?.key===key) {
        this.empty ??= this.resume.empty;
        this.owner = this.resume.owner;
        this.departureEvidence = this.resume.evidence;
      }
      this.resume = null;
    }
    const z = cfg.zone;
    if (this.previous && at-this.previous.at > 700) this.suspend();
    const prev = this.previous;
    const {level, contrast} = frameStats(pixels);
    const motion = frameDifference(pixels, prev?.pixels);
    const exposure = Boolean(motion && (Math.abs(motion.shift)>18 || motion.changed>.65));
    const dark = level < 11 && contrast < 6;
    const bg = frameDifference(pixels, this.empty);
    const clearImage = !exposure && !dark;
    const foreground = bg && Math.abs(bg.shift)<20 ? bg.changed : null;
    const weighting = weights[cfg.angle] ?? [cfg.upperWeight,cfg.hipWeight,cfg.kneeWeight];
    const active = people.filter(p => p.inPerson);
    const inChair = maskOccupied || people.some(p => p.nearChair || p.occupancy !== null && p.occupancy > .12);
    const byChair = active.filter(p => p.inChair).map(p => {
      const [upperWeight,hipWeight,kneeWeight] = weighting;
      const fit = referenceFit(p.f, this.seated, z, weighting);
      const upright = this.standing;
      const drop = upright && at-upright.at < 4500 && Math.abs(p.center.x-upright.center.x)<z.w*.30 &&
        p.f.shoulders.y-upright.shoulder > Math.max(.036,z.h*.09) &&
        (p.f.hips && upright.hip !== null ? p.f.hips.y-upright.hip > Math.max(.028,z.h*.07) :
          p.f.head && upright.head !== null && p.f.head.y-upright.head > Math.max(.042,z.h*.10));
      const occupied = unit(Math.max(p.occupancy ?? 0, foreground ?? 0)*3.6);
      const hasSupport = occupied > .19;
      const trainedHip = this.seated?.hips;
      const trainedSeat = fit >= .88 && occupied > .46 && trainedHip && p.f.hips &&
        distance(p.f.hips,trainedHip,z)<.11 && distance(p.f.shoulders,this.seated.shoulders,z)<.12;
      const standing = p.standing && !trainedSeat;
      const hint = trainedSeat && p.standing ? 'calibrated' : p.compact ? 'compact' : fit >= .73 && hasSupport ? 'calibrated' : drop && hasSupport ? 'height' :
        p.oneCompact && occupied > .45 ? 'partial' : null;
      const posture = p.compact ? .40 + .095*kneeWeight : hint==='calibrated' ? .29 + fit*.28 : hint==='height' ? .44 : hint==='partial' ? .37 : 0;
      const upper = unit((p.f.shoulders.y-z.y)/z.h+.25);
      const hip = p.f.hips ? unit((p.f.hips.y-z.y)/z.h+.18) : .36;
      const position = (upper*upperWeight + hip*hipWeight)/(upperWeight+hipWeight);
      const score = standing ? 0 : unit(posture+.14*position+.13*p.quality+.24*occupied);
      const prior = this.motion && distance(p.anchor,this.motion,z)<.30 ? .10 : 0;
      return {...p, standing, hint, fit, score, occupied, rank: score+prior+(!standing ? .04 : 0)};
    }).sort((a,b) => b.rank-a.rank);
    const nearby = byChair.length ? byChair : active.filter(p=>p.nearChair).sort((a,b)=>b.quality-a.quality);
    const primary = this.locked && this.owner ? nearby.find(p=>distance(p.anchor,this.owner,z)<.46) ?? null : nearby[0] ?? null;
    const standing = byChair.find(p=>p.standing);
    if (clearImage && !this.locked && standing && !primary?.hint) {
      if (!this.standingAnchor || distance(standing.center,this.standingAnchor,z)>.10) {
        this.standingAt=at;
        this.standingAnchor=standing.center;
        this.standing=null;
      }
      if (at-this.standingAt>=360) this.standing = {at, center:standing.center, shoulder:standing.f.shoulders.y,
        hip:standing.f.hips?.y ?? null, head:standing.f.head?.y ?? null};
    } else { this.standingAt=null; this.standingAnchor=null; }
    const minScore = .69 - cfg.sensitivity*.26;
    const usable = clearImage && primary?.hint && !primary.standing && primary.score >= minScore;
    const drift = primary && this.candidateAnchor ? distance(primary.anchor,this.candidateAnchor,z) : 0;
    const step = primary && this.motion ? distance(primary.anchor,this.motion,z) : 0;
    const scaleChanged = primary?.shoulderSpan && this.candidateAnchor?.span &&
      Math.abs(primary.shoulderSpan/this.candidateAnchor.span-1)>.32;
    if (usable && step < .18 && drift < .30 && !scaleChanged) {
      this.candidateAt ??= at;
      this.candidateAnchor ??= {...primary.anchor,span:primary.shoulderSpan};
      this.missingAt = null;
    } else {
      this.missingAt ??= at;
      const interrupted = !clearImage || primary?.standing || usable || step>=.18 || drift>=.30;
      if (interrupted || at-this.missingAt>360) {
        this.candidateAt = this.candidateAnchor = null;
        this.confirmed = false;
      } else if (this.candidateAt !== null && prev) this.candidateAt += at-prev.at;
    }
    const stableMs = this.candidateAt === null ? 0 : at-this.candidateAt;
    const seatRequired = cfg.seatHold*1000 + (primary?.hint === 'compact' ? 0 : primary?.hint === 'partial' ? 550 : 220);
    if (usable && stableMs >= seatRequired) this.confirmed = true;
    this.motion = primary?.anchor ?? (this.candidateAt===null ? null : this.motion);

    const calm = clearImage && motion && motion.changed < .055 && Math.abs(motion.shift) <= 9;
    if (!this.locked && !this.empty && !inChair && calm) {
      this.learning ??= {at, pixels};
      if (at-this.learning.at >= 2000) {
        const drift = frameDifference(pixels,this.learning.pixels);
        if (drift.changed < .08 && Math.abs(drift.shift) < 12) this.empty = Array.from(pixels);
        this.learning = null;
      }
    } else this.learning = null;
    // When the image cannot distinguish the sitter from the empty chair, require a visibly tracked exit.
    if (this.locked && clearImage && inChair && foreground >= .13) this.departureEvidence = true;
    if (this.locked && this.owner && !this.departed) {
      const prior = this.exitPath?.anchor ?? this.owner;
      const movingOut = people.find(p=>p.quality>.52 && distance(p.anchor,prior,z)<.32);
      if (movingOut && clearImage) {
        const outside = !movingOut.nearChair && movingOut.occupancy !== null && movingOut.occupancy<.06;
        this.exitPath = {anchor:movingOut.anchor, at, outside:outside || Boolean(this.exitPath?.outside && !inChair)};
      }
      if (inChair && this.exitPath?.outside) this.exitPath=null;
      if (this.exitPath && !this.exitPath.outside && at-this.exitPath.at>450) this.exitPath=null;
      if (!inChair && calm && this.exitPath?.outside) {
        this.departureEvidence=true;
        this.empty ??= Array.from(pixels);
      }
    }
    // A fast exit can outrun pose tracking. Require prior occupancy evidence,
    // no detected person, and a closer match to the empty reference in that case.
    const trackedExit = Boolean(this.exitPath?.outside);
    const relaxedExit = !active.length && foreground !== null && foreground >= .085 &&
      foreground < (trackedExit ? .24 : .12);
    const clearChair = this.departureEvidence && !inChair && calm && foreground !== null &&
      (foreground < .085 || relaxedExit);
    if (this.relaxedExit !== relaxedExit) this.emptyAt = null;
    this.relaxedExit = relaxedExit;
    this.emptyAt = this.locked && clearChair ? this.emptyAt ?? at : null;
    const emptyMs = this.emptyAt === null ? 0 : at-this.emptyAt;
    if (this.locked && emptyMs >= Math.max(cfg.exitHold, relaxedExit ? (trackedExit ? 4 : 5) : 0)*1000) this.departed = true;

    this.previous = {at,pixels};
    const status = this.locked ? 'locked' : this.confirmed ? 'confirmed' : this.candidateAt !== null ? 'candidate' : primary ? 'approach' : active.length ? 'person' : 'empty';
    const reason = dark ? 'dark' : exposure ? 'lighting' : this.locked ?
      (this.departed ? 'departed' : !this.empty ? 'empty-reference' : inChair ? 'still-present' : clearChair ? 'checking-exit' : 'exit-uncertain') :
      !active.length ? 'no-person' : !primary?.inChair ? 'outside' : primary.standing ? 'standing' :
      !primary.hint ? 'posture' : !usable ? 'weak' : step >= .18 || drift >= .30 || scaleChanged ? 'moving' : this.confirmed ? primary.hint : 'checking-seat';
    this.latest = {status, reason, active, primary, stableMs, seatRequired, emptyMs, inChair, usable,
      present:active.length>0, confirmed:this.confirmed, level, contrast, foreground, calm, dark, threshold:minScore, hasEmpty:Boolean(this.empty)};
    return this.latest;
  }
}

export class CalibrationCapture {
  constructor(kind, key, at) {
    this.kind = kind;
    this.key = key;
    this.at = at;
    this.frames = [];
  }

  sample(result, pixels, at, key, zone) {
    if (key!==this.key || at-this.at>6000) return {failed:true};
    const p = result.primary;
    const valid = result.calm && (this.kind==='empty' ? !result.inChair : p?.inChair && p.quality>=.48);
    const first = this.frames[0];
    if (!valid || first && p && first.person && distance(p.anchor,first.person.anchor,zone)>.17) {
      this.frames = [];
      return null;
    }
    this.frames.push({at,pixels,person:p});
    if (this.frames.length<6 || at-this.frames[0].at<1600) return null;
    if (this.kind==='empty') {
      return {empty:Array.from(pixels,(_,index)=>median(this.frames.map(frame=>frame.pixels[index])))};
    }
    const seated = {};
    for (const name of ['head','shoulders','hips','knees']) {
      const points = this.frames.map(frame=>frame.person.f[name]).filter(Boolean);
      if (points.length >= this.frames.length*.7) {
        seated[name] = {x:median(points.map(point=>point.x)),y:median(points.map(point=>point.y))};
      }
    }
    return {seated};
  }
}
