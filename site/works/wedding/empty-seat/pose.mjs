import {clamp} from './core.mjs';
import {featureSimilarity,insideChair,seatFeatures} from './seat-reference.mjs';

const body = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const links = [[0,11],[0,12],[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[24,26],[25,27],[26,28]];
const legs = [[23,25,27],[24,26,28]];
const midpoint = (a,b) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2});
const valid = (point, min = .32) => point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.visibility >= min;
export const poseFreshMs=1400;

export function standingHeightChange(reference, pose, roi) {
  const current=pose?.posture;
  if(!reference||!current||!pose.inChair||pose.standing||
     Math.abs(current.x-reference.x)>roi.w*.42||current.torso/reference.torso<.70||current.torso/reference.torso>1.30)return null;
  const hipDrop=current.hip-reference.hip;
  const topDrop=current.top-reference.top;
  const reduction=reference.height&&current.height?1-current.height/reference.height:null;
  const drop=hipDrop>=Math.max(.04,reference.torso*.24)&&topDrop>=Math.max(.035,reference.torso*.20)&&
    (reduction===null?topDrop>=reference.torso*.35:reduction>=.12);
  return {drop,hipDrop,topDrop,reduction};
}

function matchesSeat(signature,trained,roi){
  if(!trained||(trained.basis??'hip')!==signature.basis)return false;
  const upper=signature.basis==='upper';
  return Math.abs(signature.x-trained.x)<=roi.w*(upper ? .22 : .30) &&
    Math.abs(signature.y-trained.y)<=roi.h*(upper ? .095 : .14) &&
    Math.abs(signature.torso-trained.torso)<=Math.max(upper ? .024 : .043,trained.torso*.30);
}

function bend(a, b, c) {
  if (!a || !b || !c) return null;
  const u = [a.x-b.x,a.y-b.y,(a.z??0)-(b.z??0)];
  const v = [c.x-b.x,c.y-b.y,(c.z??0)-(b.z??0)];
  const length = Math.hypot(...u)*Math.hypot(...v);
  return length > .0004 ? Math.acos(clamp(u.reduce((sum,x,i) => sum+x*v[i], 0)/length,-1,1))*180/Math.PI : null;
}

export function analyzePoses(landmarks,worlds,roi,mirror,minimum=.52,trained=null,reference=null,angle='auto') {
  const people = [];
  for (const [index, detected] of landmarks.entries()) {
    const points = detected.map(point => ({x: mirror ? 1-point.x : point.x, y:point.y, z:point.z, visibility:point.visibility??0}));
    const visible = body.map(i => points[i]).filter(point => valid(point));
    if (visible.length < 3) continue;
    const core = [11,12,23,24].map(i => points[i]);
    const confidence = core.reduce((sum,p) => sum+(p?.visibility??0),0)/4;
    const person = {points, confidence, seated:false, inChair:false, reliable:false, reason:'partial'};
    person.features=seatFeatures(points,roi);
    if (visible.length >= 6 && confidence >= minimum) {
      person.bounds = {x1:Math.min(...visible.map(p=>p.x)),x2:Math.max(...visible.map(p=>p.x)),
        y1:Math.min(...visible.map(p=>p.y)),y2:Math.max(...visible.map(p=>p.y))};
    }
    if (core.every(point => valid(point))) {
      const shoulder = midpoint(core[0],core[1]), hip = midpoint(core[2],core[3]);
      const torso = hip.y-shoulder.y;
      person.signature={x:hip.x,y:hip.y,torso,basis:'hip'};
      const axis=(hip.x+shoulder.x)/2;
      const overlap=Math.min(hip.y,roi.y+roi.h)-Math.max(shoulder.y,roi.y);
      person.inChair=axis>=roi.x&&axis<=roi.x+roi.w&&hip.x>=roi.x-roi.w*.10&&hip.x<=roi.x+roi.w*1.10&&
        hip.y<=roi.y+roi.h*1.14&&overlap>=Math.max(.015,torso*.19);
      const angleSource = worlds[index]?.length ? worlds[index] : detected.map(p => ({...p,z:(p.z??0)*.5}));
      const floor=Math.max(.36,minimum-.08);
      const observed=legs.filter(ids=>ids.every(i=>valid(points[i],floor))).map(([h,k,a])=>({
        knee:(points[k].y-points[h].y)/Math.max(.05,torso),foot:(points[a].y-points[h].y)/Math.max(.05,torso),
        angle:bend(angleSource[h],angleSource[k],angleSource[a]),
      }));
      const compact=observed.some(leg=>leg.knee>=-.24&&leg.knee<=.44&&leg.foot>=.30&&leg.foot<=1.28);
      const bent=observed.some(leg=>leg.knee>=-.24&&leg.knee<=.84&&leg.foot<1.55&&leg.angle!==null&&leg.angle<149);
      const extended=observed.some(leg=>leg.knee>=.44&&leg.foot>=.88&&
        (leg.knee>=.68||leg.foot>=1.28||leg.angle!==null&&leg.angle>=156));
      const top=valid(points[0],floor)?points[0].y:shoulder.y;
      const feet=[27,28].map(i=>points[i]).filter(point=>valid(point,floor));
      person.posture={x:axis,top,hip:hip.y,torso,height:feet.length?Math.max(...feet.map(p=>p.y))-top:null};
      const trainedMatch=matchesSeat(person.signature,trained,roi);
      const partialKnee=!observed.length&&[25,26].some(i=>valid(points[i],minimum-.10)&&points[i].y>=hip.y-.05&&points[i].y<=hip.y+Math.max(.045,torso*.40));
      const usable=confidence>=minimum&&torso>=.05;
      person.standing=usable&&extended&&!compact&&!bent;
      person.seated=usable&&person.inChair&&(compact||bent)&&!person.standing;
      person.partialSeat=usable&&person.inChair&&!person.standing&&!person.seated&&(trainedMatch||partialKnee);
      person.reliable=person.standing||person.seated;
      person.seatedConfidence=person.seated?confidence*(compact ? .94 : .85):person.partialSeat?confidence*.70:0;
      person.reason=!person.inChair?'outside':torso<.05?'torso':confidence<minimum?'visibility':person.seated?(compact?'compact-seat':'seated'):
        person.standing?'standing':person.partialSeat?'partial-seat':'posture-uncertain';
    }
    if(!person.reliable&&[0,11,12].every(i=>valid(points[i],minimum))){
      const shoulder=midpoint(points[11],points[12]);
      const span=shoulder.y-points[0].y;
      const upper={x:shoulder.x,y:shoulder.y,torso:span,basis:'upper'};
      const onChair=shoulder.x>=roi.x+roi.w*.12&&shoulder.x<=roi.x+roi.w*.88&&
        shoulder.y>=roi.y+roi.h*.14&&shoulder.y<=roi.y+roi.h*.64&&span>=.04;
      if(onChair&&(!person.signature||trained?.basis==='upper')){
        person.inChair=true;
        person.signature=upper;
        person.confidence=Math.min(...[0,11,12].map(i=>points[i].visibility));
        person.upperSeat=matchesSeat(upper,trained,roi);
        person.partialSeat||=person.upperSeat;
        person.seatedConfidence=person.upperSeat?person.confidence*.68:0;
        person.reason=person.upperSeat?'upper-seat':'upper-unregistered';
      }
    }
    if(!person.inChair&&insideChair(person.features))person.inChair=true;
    person.referenceMatch=person.inChair?featureSimilarity(person.features,reference?.features,angle):null;
    people.push(person);
  }
  const matched=people.filter(person=>(person.referenceMatch??0)>=.74).sort((a,b)=>b.referenceMatch-a.referenceMatch)[0];
  const seated = people.filter(person=>person.seated).sort((a,b)=>b.confidence-a.confidence)[0];
  const partial=people.filter(person=>person.partialSeat).sort((a,b)=>b.confidence-a.confidence)[0];
  const inChair = people.filter(person=>person.inChair).sort((a,b)=>b.confidence-a.confidence)[0];
  const primary=matched??seated??partial??inChair??people.reduce((best,p)=>!best||p.confidence>best.confidence?p:best,null);
  return {people,primary,present:people.length>0,seated:Boolean(primary?.seated),reliable:Boolean(primary?.reliable),
    inChair:Boolean(primary?.inChair),partialSeat:Boolean(primary?.partialSeat),upperSeat:Boolean(primary?.upperSeat),standing:Boolean(primary?.standing),
    posture:primary?.posture,seatedConfidence:primary?.seatedConfidence??0,
    reason:primary?.reason??'none',confidence:primary?.confidence??null};
}

export function drawPose(canvas, analysis, color, evidence) {
  const {width,height} = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio,2);
  const w = Math.round(width*scale), h = Math.round(height*scale);
  if (canvas.width!==w || canvas.height!==h) { canvas.width=w;canvas.height=h; }
  const context=canvas.getContext('2d');
  context.clearRect(0,0,w,h);
  if(evidence){
    const {x,y,width,height}=evidence;
    context.fillStyle='#f2b25928';context.strokeStyle='#f2b259';
    context.fillRect(x*w,y*h,width*w,height*h);
    context.strokeRect(x*w,y*h,width*w,height*h);
  }
  context.lineWidth=1.5*scale;
  for (const person of analysis?.people??[]) {
    context.strokeStyle=context.fillStyle=person===analysis.primary?color:'#a3b2c6';
    context.globalAlpha=person===analysis.primary?1:.62;
    const p=person.points;
    for (const [a,b] of links) {
      if (!valid(p[a])||!valid(p[b])) continue;
      context.beginPath();context.moveTo(p[a].x*w,p[a].y*h);context.lineTo(p[b].x*w,p[b].y*h);context.stroke();
    }
    for (const i of body) {
      if (!valid(p[i])) continue;
      context.beginPath();context.arc(p[i].x*w,p[i].y*h,2.6*scale,0,Math.PI*2);context.fill();
    }
    if (person.bounds) {
      const {x1,x2,y1,y2}=person.bounds;
      context.setLineDash([5*scale,4*scale]);context.strokeRect(x1*w,y1*h,(x2-x1)*w,(y2-y1)*h);context.setLineDash([]);
    }
  }
  context.globalAlpha=1;
}
