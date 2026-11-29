import {clamp} from './core.mjs';
import {analyzePoses,poseFreshMs,standingHeightChange} from './pose.mjs';
import {referenceScore} from './seat-reference.mjs';

export const sensorGraceMs = 2800;

export class Occupancy {
  constructor(settings) {
    this.settings = settings;
    this.invalidate();
  }

  invalidate() {
    this.background = null;
    this.reference=null;
    this.geometryChangedAt=null;
    this.calibration = null;
    this.lastFrame = null;
    this.shape = '';
    this.lastAt = null;
    this.resetEvidence();
  }

  resetEvidence() {
    this.pendingAt = null;
    this.pendingAnchor=null;
    this.pendingExitAt = null;
    this.invalidAt = null;
    this.emptySince = null;
    this.occupied = false;
    this.confidence = 0;
    this.standing=null;
    this.occupiedSince=null;
  }

  useReference(value) {
    this.reference=value;
    this.resetEvidence();
  }

  calibrate() {
    this.invalidate();
    this.calibration={start:null,frames:0,sum:null,squares:null,minLight:Infinity,maxLight:-Infinity};
  }

  sample(luma,width,height,at,pose=null,poseFailed=false,occupancyOnly=false) {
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
    const poseEnabled=this.settings.poseFilter&&!occupancyOnly;
    const standing=poseFresh&&pose.inChair&&(pose.standing||pose.reason==='standing');
    if(standing&&pose.posture&&!this.occupied){this.standing={...pose.posture,at:pose.at};}
    const heightChange=poseFresh&&at-(this.standing?.at??-Infinity)<=12000?
      standingHeightChange(this.standing,pose,this.settings.roi):null;
    const heuristic=poseEnabled&&poseFresh&&!standing&&!this.reference&&(pose.seated||heightChange?.drop);
    const seatedShape=heuristic||(poseEnabled&&poseFresh&&(pose.partialSeat||pose.primary?.referenceMatch>=.76)&&pose.inChair);
    if (this.calibration) {
      if(poseFresh&&pose.inChair&&(pose.present||pose.seated)){this.calibration=null;return {...info,status:'calibration-occupied'};}
      return {...info,...this.learn(luma,at,brightness,light,{width,left,top,right,bottom,count})};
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
    const mixedViewChange=poseFresh&&!pose.present&&outside.length>60&&frameMotion<.035&&
      outside.filter(value=>value>22).length>outside.length*.23&&outside.filter(value=>value< -22).length>outside.length*.23;
    this.geometryChangedAt=mixedViewChange?this.geometryChangedAt??at:null;
    if(this.geometryChangedAt!==null&&at-this.geometryChangedAt>=2300){
      this.invalidate();return {...info,status:'calibration-stale',occupied:false,score:0};
    }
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

    const fit=poseEnabled&&poseFresh&&pose.inChair&&this.reference?
      referenceScore(pose.primary?.features,this.reference,evidence,this.settings.roi,this.settings.cameraAngle):null;
    const match=Boolean(fit&&fit.similarity>=.76&&fit.score>=.74&&evidence.coverage>=.035);
    const strongPose=match||!this.reference&&heuristic;
    const veto=standing&&!match;
    const partial=!this.reference&&poseEnabled&&poseFresh&&pose.partialSeat&&!veto;
    const upper=partial&&pose.upperSeat;
    const poseFallback = poseEnabled && !this.reference && this.settings.dimFallback && !veto && !strongPose &&
      Math.min(brightness, this.background.brightness) < 20;
    const failureFallback=poseEnabled&&poseFailed&&this.settings.aiFallback;
    const backgroundOnly=occupancyOnly||!poseEnabled||poseFallback||failureFallback;
    const method=match?'reference-hybrid':heightChange?.drop&&strongPose?'height-hybrid':strongPose?'hybrid':upper?'upper-hybrid':partial?'partial-hybrid':
      occupancyOnly?'occupancy-test':failureFallback?'ai-fallback':poseFallback?'dim-fallback':poseEnabled?'pose-wait':'background';
    const entryThreshold=Math.min(.95,this.settings.enter+(poseFallback||failureFallback ? .07 : 0));
    const entryHold=this.settings.enterMs+(upper?650:partial?380:backgroundOnly?600:0);
    const poseConfidence=match?fit.similarity:strongPose?Math.max(pose.seatedConfidence??0,(pose.confidence??.8)*(heightChange?.drop ? .90 : .82)):
      poseFresh?pose.seatedConfidence??0:0;
    const distribution=.42*evidence.torso+.38*evidence.seat+.20*evidence.rows;
    const center=evidence.evidenceBox?evidence.evidenceBox.x+evidence.evidenceBox.width/2:null;
    const centered=center!==null&&center>=x+w*.20&&center<=x+w*.80;
    const supported=match?true:strongPose?evidence.coverage>=.031&&distribution>=.047:
      upper?evidence.coverage>=.064&&evidence.torso>=.11:
      evidence.coverage>=.064&&evidence.rows>=.18&&evidence.torso>=.062&&evidence.seat>=.062&&(!backgroundOnly||centered);
    const spatialScore=.34+evidence.coverage*1.05+distribution*.88;
    const fused=match ? .62*fit.score+.28*Math.min(1,spatialScore)+.10*(pose.confidence??.6) :
      strongPose||partial?Math.max(this.confidence,.69*poseConfidence+.45*this.confidence+.22):
      Math.max(this.confidence,spatialScore);
    const score=clamp(fused,0,1);
    const uniformLightChange=!seatedShape && Math.max(darker,brighter)>count*.72&&Math.min(darker,brighter)<count*.035;
    const candidate=!this.occupied&&!veto&&!uniformLightChange&&supported&&score>=entryThreshold&&(strongPose||partial||backgroundOnly);
    const features=poseFresh&&pose.inChair?pose.primary?.features:null;
    const body=features?.hips??features?.shoulders??features?.head;
    const anchor=body?{x:x+w*body.x,hip:y+h*body.y}:poseFresh&&pose.inChair?pose.posture:null;
    if(candidate&&anchor&&this.pendingAnchor&&
       (Math.abs(anchor.x-this.pendingAnchor.x)>w*.20||Math.abs(anchor.hip-this.pendingAnchor.hip)>h*.15)){
      this.pendingAt=null;
      this.pendingAnchor=null;
    }
    if(candidate&&this.pendingAt===null){this.pendingAt=at;this.pendingAnchor=anchor;}
    if(!candidate){this.pendingAt=null;this.pendingAnchor=null;}
    const stableMs=this.pendingAt===null?0:at-this.pendingAt;
    if (this.pendingAt !== null && at - this.pendingAt >= entryHold) {
      this.occupied = true;
      this.occupiedSince=this.pendingAt;
      this.pendingAt = null;
      this.pendingAnchor=null;
    }
    const retained=supported&&!uniformLightChange&&(strongPose||partial||backgroundOnly)&&score>=Math.max(.32,entryThreshold-.12);
    const lostReference=this.reference&&poseEnabled&&poseFresh&&!pose.unusable&&!match&&!backgroundOnly;
    const exiting=this.occupied&&(veto||lostReference||!retained&&!strongPose&&this.confidence<=this.settings.exit);
    this.pendingExitAt = exiting ? (this.pendingExitAt ?? at) : null;
    const departed = this.pendingExitAt !== null && at - this.pendingExitAt >= this.settings.exitMs;
    if (departed) {
      this.occupied = false;
      this.occupiedSince=null;
      this.pendingExitAt = null;
    }

    const confidentlyEmpty = !this.occupied && this.confidence < .07 && raw < .055 &&
      frameMotion < .04 && !strongPose && !(poseFresh&&pose.inChair) && Math.abs(shift) <= 4;
    this.emptySince = confidentlyEmpty ? (this.emptySince ?? at) : null;
    if (this.emptySince !== null && at - this.emptySince > 6000) {
      for (let i = 0; i < mean.length; i++) mean[i] += .007 * (luma[i] - mean[i]);
    }
    return {...info, candidate: candidate && !this.occupied, occupied: this.occupied, score: this.confidence, raw,
      departed,person:poseFresh&&Boolean(pose.present),poseReason:poseFresh?pose.reason:null,method,
      rejection:veto?'standing':uniformLightChange?'uniform-light':poseFresh&&pose.present&&!pose.inChair&&!backgroundOnly?'outside':
        !supported?'insufficient':!(strongPose||partial||backgroundOnly)?this.reference?'reference':'posture':score<entryThreshold?'score':null,
      stableMs:this.occupiedSince===null?stableMs:at-this.occupiedSince,requiredMs:entryHold,
      fusionScore:score,threshold:entryThreshold,poseConfidence,heightChange,referenceScore:fit?.score??null,
      state:exiting&&!departed?'departing':this.occupied?'seated':candidate?'candidate':'empty',
      entryValid:this.occupied && !exiting, status:method,
      enterProgress: this.pendingAt === null ? 0 : Math.min(1, (at - this.pendingAt) / entryHold),
      exitProgress: this.pendingExitAt === null ? 0 : Math.min(1, (at - this.pendingExitAt) / this.settings.exitMs),
      ...evidence};
  }

  learn(luma,at,brightness,light,{width,left,top,right,bottom,count}) {
    const session = this.calibration;
    session.start ??= at;
    session.sum ??= new Float32Array(luma.length);
    session.squares ??= new Float32Array(luma.length);
    session.frames++;
    session.minLight=Math.min(brightness,session.minLight);
    session.maxLight=Math.max(brightness,session.maxLight);
    for (let i = 0; i < luma.length; i++) {
      session.sum[i] += luma[i];
      session.squares[i] += luma[i] ** 2;
    }
    const progress=Math.min(1,(at-session.start)/2300,session.frames/8);
    if (progress < 1) return {status: 'calibrating', progress};
    this.calibration = null;
    if(count<16)return {status:'calibration-roi'};
    if (brightness < 4 && light < .025) return {status: 'calibration-dark'};
    if(session.maxLight-session.minLight>16)return {status:'calibration-light'};
    const mean = session.sum.map(sum => sum / session.frames);
    const noise = session.squares.map((sum, i) => Math.sqrt(Math.max(0, sum / session.frames - mean[i] ** 2)));
    let noisy=0,noiseTotal=0;
    for(let row=top;row<bottom;row++)for(let col=left;col<right;col++){
      const jitter=noise[row*width+col];
      noisy+=jitter>15;noiseTotal+=jitter;
    }
    if(noisy>count*.12)return {status:'calibration-motion'};
    this.background={mean,noise,brightness,light};
    return {status:'calibrated',baselineNoise:noiseTotal/count};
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
      if(rowCount>=Math.max(2,Math.ceil(columns*.085)))activeRows++;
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
      this.occupiedSince=null;
      this.confidence = 0;
    }
    return {...info, status, suspended:true, persistent, occupied:this.occupied,score:this.confidence};
  }
}

export function poseVote(poses, roi, mirror) {
  return analyzePoses(poses,[],roi,mirror).seated;
}
