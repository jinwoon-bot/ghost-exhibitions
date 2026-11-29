import {clamp} from './core.mjs';

const body = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const links = [[0,11],[0,12],[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[24,26],[25,27],[26,28]];
const legs = [[23,25,27],[24,26,28]];
const midpoint = (a,b) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2});
const valid = (point, min = .32) => point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.visibility >= min;
export const poseFreshMs=1400;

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

export function analyzePoses(landmarks, worlds, roi, mirror, minimum = .52, trained = null) {
  const people = [];
  for (const [index, detected] of landmarks.entries()) {
    const points = detected.map(point => ({x: mirror ? 1-point.x : point.x, y:point.y, z:point.z, visibility:point.visibility??0}));
    const visible = body.map(i => points[i]).filter(point => valid(point));
    if (visible.length < 3) continue;
    const core = [11,12,23,24].map(i => points[i]);
    const confidence = core.reduce((sum,p) => sum+(p?.visibility??0),0)/4;
    const person = {points, confidence, seated:false, inChair:false, reliable:false, reason:'partial'};
    if (visible.length >= 6 && confidence >= minimum) {
      person.bounds = {x1:Math.min(...visible.map(p=>p.x)),x2:Math.max(...visible.map(p=>p.x)),
        y1:Math.min(...visible.map(p=>p.y)),y2:Math.max(...visible.map(p=>p.y))};
    }
    if (core.every(point => valid(point))) {
      const shoulder = midpoint(core[0],core[1]), hip = midpoint(core[2],core[3]);
      const torso = hip.y-shoulder.y;
      person.signature={x:hip.x,y:hip.y,torso,basis:'hip'};
      person.inChair = hip.x >= roi.x+roi.w*.06 && hip.x <= roi.x+roi.w*.94 &&
        hip.y >= roi.y+roi.h*.36 && hip.y <= roi.y+roi.h*.95;
      const angleSource = worlds[index]?.length ? worlds[index] : detected.map(p => ({...p,z:(p.z??0)*.5}));
      const angles = legs.filter(ids => ids.every(i => valid(points[i])) && points[ids[1]].y >= hip.y-.065)
        .map(ids => ({degrees:bend(...ids.map(i=>angleSource[i])), confidence:Math.min(...ids.map(i=>points[i].visibility))}))
        .filter(angle => angle.degrees !== null && angle.confidence >= Math.max(.36,minimum-.08));
      const bent=angles.some(angle=>angle.degrees<149);
      const trainedMatch=matchesSeat(person.signature,trained,roi);
      const partialKnee=[25,26].some(i=>valid(points[i],minimum-.10)&&points[i].y>=hip.y-.05&&points[i].y<=hip.y+Math.max(.045,torso*.40));
      person.reliable=confidence>=minimum&&(angles.length>0||!person.inChair||torso<.05);
      person.seated=person.reliable&&person.inChair&&torso>=.05&&bent;
      person.partialSeat=person.inChair&&torso>=.06&&confidence>=minimum&&!person.reliable&&(trainedMatch||partialKnee);
      person.reason=!person.inChair?'outside':torso<.05?'torso':person.seated?'seated':angles.length?'standing':person.partialSeat?'partial-seat':'legs';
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
        person.reason=person.upperSeat?'upper-seat':'upper-unregistered';
      }
    }
    people.push(person);
  }
  const seated = people.filter(person=>person.seated).sort((a,b)=>b.confidence-a.confidence)[0];
  const partial=people.filter(person=>person.partialSeat).sort((a,b)=>b.confidence-a.confidence)[0];
  const inChair = people.filter(person=>person.inChair).sort((a,b)=>b.confidence-a.confidence)[0];
  const primary = seated ?? partial ?? inChair ?? people.reduce((best,p)=>!best||p.confidence>best.confidence?p:best,null);
  return {people, primary, present:people.length>0, seated:Boolean(seated), reliable:Boolean(primary?.reliable),
    inChair:Boolean(primary?.inChair),partialSeat:Boolean(partial),upperSeat:Boolean(primary?.upperSeat),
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
