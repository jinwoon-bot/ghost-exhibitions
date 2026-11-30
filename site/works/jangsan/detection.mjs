export const liftModes = {auto:'자동', roi:'전화기 영역', gesture:'팔 들기', both:'두 조건 결합'};
export const defaultArmHold = 1000;
export const frameLimit = 700;
const cap = (value, min=0, max=1) => Math.min(max, Math.max(min, value));
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const percentile = (sorted, fraction) => sorted[Math.floor((sorted.length - 1) * fraction)];
const median = values => percentile([...values].sort((a,b)=>a-b), .5);
const columns = 18, rows = 14, surroundCount = 48;
const SAMPLE_COUNT = columns * rows;

export function normalizeRoi(roi) {
  const source = roi ?? {x:.4,y:.4,w:.2,h:.2};
  const valid = (value, fallback) => Number.isFinite(value) ? value : fallback;
  const x = cap(valid(source.x,.4),0,.96), y = cap(valid(source.y,.4),0,.96);
  return {x,y,w:cap(valid(source.w,.2),.04,1-x),h:cap(valid(source.h,.2),.04,1-y)};
}

export function lightMetrics(pixels) {
  const ordered = [...pixels].sort((a,b)=>a-b);
  const low = percentile(ordered,.1), high = percentile(ordered,.9);
  const brightness = average(ordered);
  const contrast = high - low;
  const clipped = ordered.filter(value=>value<5||value>249).length / ordered.length;
  const confidence = cap((contrast-2)/20) * cap((brightness-4)/17) * cap((253-brightness)/24) * cap((1-clipped)*2.5);
  return {brightness,contrast,confidence,median:percentile(ordered,.5),high};
}

export function phoneSample(frame, roi) {
  const {width,height,pixels} = frame;
  const read = (x,y) => pixels[Math.round(cap(y)*(height-1))*width + Math.round(cap(x)*(width-1))];
  const patch = Array.from({length:SAMPLE_COUNT},(_,i)=>read(
    roi.x+roi.w*((i%columns+.5)/columns), roi.y+roi.h*((Math.floor(i/columns)+.5)/rows)
  ));
  const ring = Array.from({length:surroundCount},(_,i)=>{
    const t = ((i%12)+.5)/12, side=Math.floor(i/12);
    if(side<2)return read(roi.x+roi.w*t,roi.y+roi.h*(side===0?-.17:1.17));
    return read(roi.x+roi.w*(side===2?-.17:1.17),roi.y+roi.h*t);
  });
  const light=lightMetrics(patch);
  const resolution=cap(Math.min(roi.w*(frame.sourceWidth??width)/32,roi.h*(frame.sourceHeight??height)/25));
  return {patch,ring,light,quality:light.confidence*resolution};
}

function compare(sample, reference) {
  const surround=sample.ring.map((value,i)=>value-reference.ring[i]);
  const global=median(surround);
  const raw=sample.patch.map((value,i)=>value-reference.patch[i]-global);
  const local=median(raw);
  const delta=raw.map(value=>Math.abs(value-local));
  let edges=0, edgeCount=0;
  for(let i=0;i<raw.length;i++){
    if(i%columns){edges+=Math.min(48,Math.abs(raw[i]-raw[i-1]));edgeCount++;}
    if(i>=columns){edges+=Math.min(48,Math.abs(raw[i]-raw[i-columns]));edgeCount++;}
  }
  return {error:.53*average(delta.map(value=>Math.min(64,value)))+.47*edges/edgeCount,
    coverage:100*delta.filter(value=>value>12).length/delta.length,global,local,
    surroundError:average(surround.map(value=>Math.min(64,Math.abs(value-global))))};
}

export function makeReference(samples) {
  if(samples.length<6)return {reason:'카메라 프레임이 부족합니다'};
  if(samples.some(sample=>sample.quality<.30))return {reason:'거치대 밝기, 대비 또는 영역 크기를 확인하세요'};
  const first=samples[0];
  if(samples.some(sample=>{
    const score=compare(sample,first);
    return score.error>4.2||Math.abs(score.global)>12||Math.abs(score.local)>10;
  }))return {reason:'촬영 중 변화가 있었습니다. 수화기와 조명을 고정하고 다시 저장하세요'};
  const stable = key => first[key].map((_,i)=>Math.round(median(samples.map(sample=>sample[key][i]))));
  return {reference:{patch:stable('patch'),ring:stable('ring')}};
}

export function referenceSeparation(down,up) {
  return down&&up ? compare(up,down).error : 0;
}

const validPixels=(values,length)=>Array.isArray(values)&&values.length===length&&values.every(value=>Number.isInteger(value)&&value>=0&&value<=255);
const validReference=reference=>reference&&validPixels(reference.patch,SAMPLE_COUNT)&&validPixels(reference.ring,surroundCount);
export function normalizeProfile(profile) {
  if (!profile || profile.version!==1 || typeof profile.camera!=='string' || !profile.camera || profile.camera.length>1024 || !validReference(profile.down))return null;
  return {version:1,camera:profile.camera,roi:normalizeRoi(profile.roi),down:profile.down,
    up:validReference(profile.up)&&referenceSeparation(profile.down,profile.up)>=6 ? profile.up : null};
}
export function profileMatches(profile,camera,roi) {
  return Boolean(profile&&camera&&profile.camera===camera&&
    Object.keys(roi).every(key=>Math.abs(profile.roi[key]-roi[key])<.0001));
}

export class PhoneTracker {
  reset() { this.lastAt=0; this.lastLight=null; this.shockUntil=0; this.candidate=null; this.stable=null; this.since=null; }
  constructor(){this.reset();}
  update(sample,profile,at,threshold=12) {
    if(!sample||at-this.lastAt>frameLimit)this.reset();
    if(!sample)return {available:false,disconnected:true,state:'unknown',confidence:0,change:0,since:null,reason:'전화기 프레임 없음'};
    const ambient=median(sample.ring);
    if(this.lastLight!==null&&Math.abs(ambient-this.lastLight)>19)this.shockUntil=at+650;
    this.lastAt=at;this.lastLight=ambient;
    let reason='', confidence=0, change=0, next=null, viewValid=true;
    if(!profile?.up)reason='내려놓음·들어 올림 보정 필요';
    else if(sample.quality<.33)reason='전화기 영역 밝기·대비·크기 부족';
    else if(at<this.shockUntil)reason='조명 변화 안정 대기';
    else {
      const down=compare(sample,profile.down),up=compare(sample,profile.up);
      const separation=referenceSeparation(profile.down,profile.up);
      change=down.coverage;
      const matchLimit=Math.max(4.5,separation*.47);
      const margin=Math.max(2.1,separation*.24);
      const upEnough=down.coverage>=Math.min(threshold,compare(profile.up,profile.down).coverage*.75+2);
      viewValid=Math.min(down.surroundError,up.surroundError)<18||Math.min(down.error,up.error)<matchLimit*.6;
      if(viewValid&&down.error<=matchLimit&&up.error-down.error>=margin)next='down';
      if(viewValid&&up.error<=matchLimit&&down.error-up.error>=margin&&upEnough)next='up';
      const best=Math.min(down.error,up.error);
      confidence=sample.quality*cap(1-best/(matchLimit*1.6))*cap(Math.abs(down.error-up.error)/(separation*.74));
      if(!viewValid)reason='전화기 카메라 시야가 보정과 다릅니다 · 다시 보정하세요';
      else if(!next)reason='두 기준과 다른 모습 · 가림·그림자·위치를 확인하세요';
    }
    if(!next){this.candidate=null;this.stable=null;this.since=null;}
    else if(next!==this.candidate){this.candidate=next;this.candidateAt=at;}
    if(next&&at-this.candidateAt>=(next==='up'?210:300)&&this.stable!==next){
      this.stable=next;this.since=this.candidateAt;
    }
    const available=Boolean(profile?.up)&&sample.quality>=.33&&at>=this.shockUntil&&viewValid;
    return {available,state:this.stable===next?this.stable??'unknown':'unknown',since:this.since,confidence,change,
      reason:reason||(this.stable===next?(next==='up'?'들어 올림 기준 일치':'내려놓음 기준 일치'):'영역 상태 유지 확인 중')};
  }
}

const visibility = point => point ? Math.min(point.visibility??1,point.presence??1) : 0;
const usable = point => visibility(point)>=.40&&point.x>=-.03&&point.x<=1.03&&point.y>=-.03&&point.y<=1.03;
const middle = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const distance = (a,b,aspect) => Math.hypot((a.x-b.x)*aspect,a.y-b.y);
function describePose(landmarks,aspect,minSize,zone) {
  const nose=landmarks[0], ears=[landmarks[7],landmarks[8]].filter(usable);
  const shoulders=[landmarks[11],landmarks[12]].filter(usable);
  const hips=[landmarks[23],landmarks[24]].filter(usable);
  const head=usable(nose)?nose:ears.length===2?middle(...ears):null;
  if(!shoulders.length&&!hips.length)return null;
  if(!head&&(!shoulders.length||shoulders.length+hips.length<2))return null;
  const shoulder=shoulders.length===2?middle(...shoulders):shoulders[0];
  const hip=hips.length===2?middle(...hips):hips[0];
  const torsoSpan=shoulders.length<2&&shoulder&&hip?distance(shoulder,hip,aspect)*.66:0;
  const eyeSpan=usable(landmarks[2])&&usable(landmarks[5])?distance(landmarks[2],landmarks[5],aspect):0;
  const scale=Math.max(.035, shoulders.length===2?distance(...shoulders,aspect):0, ears.length===2?distance(...ears,aspect)*1.75:0,eyeSpan*3,torsoSpan);
  const core=[head,...shoulders,...hips].filter(Boolean);
  const visible=[...core,...[landmarks[25],landmarks[26],landmarks[27],landmarks[28]].filter(usable)];
  const span=Math.max(...visible.map(point=>point.y))-Math.min(...visible.map(point=>point.y));
  const size=Math.max(span,scale*2.15);
  const confidence=average(core.map(visibility))*(shoulders.length===2?1:.85);
  if(size<minSize||confidence<.44)return null;
  const position=shoulder&&head?middle(head,shoulder):shoulder??head;
  const proximity=zone?Math.abs(position.x-zone.x):0;
  return {landmarks,position,scale,size,confidence,rank:confidence*.38+Math.min(size,1)*.45-proximity*.62};
}

const arms = [[11,12,13,15],[12,11,14,16]];
function armGeometry(person,sensitivity) {
  const allowance=cap(sensitivity,.3,1.5);
  return arms.map(([shoulderIndex,oppositeIndex,elbowIndex,wristIndex])=>{
    const lm=person.landmarks,own=lm[shoulderIndex],other=lm[oppositeIndex];
    const shoulder=usable(own)?own:usable(other)?other:null;
    const elbow=usable(lm[elbowIndex])?lm[elbowIndex]:null;
    const wrist=usable(lm[wristIndex])?lm[wristIndex]:null;
    if(!shoulder||(!wrist&&!elbow))return null;
    const describe=(marker,source,limit)=>{
      if(!marker)return null;
      const point={x:marker.x-shoulder.x,y:marker.y-shoulder.y};
      const depth=point.y/person.scale;
      return {raised:depth<=limit,nearLimit:depth<=limit+.09,depth,point,source,
        confidence:Math.min(visibility(shoulder),visibility(marker))};
    };
    const atWrist=describe(wrist,'wrist',.22+.21*allowance);
    const atElbow=describe(elbow,'elbow',.09+.10*allowance);
    return atWrist?.raised?atWrist:atElbow?.raised?atElbow:atWrist??atElbow;
  });
}

export class PersonTracker {
  constructor(){this.reset();this.generation=0;}
  reset(){this.person=null;this.lastSeen=-Infinity;this.armHistory=arms.map(()=>({}));}
  update(landmarks,{at,aspect=1,minSize=.25,sensitivity=1,zone,quality=1,locked=false}) {
    const candidates=landmarks.map(points=>describePose(points,aspect,minSize,zone)).filter(Boolean);
    candidates.sort((a,b)=>b.rank-a.rank);
    let selected=null;
    if(this.person&&at-this.lastSeen<2400){
      const nearby=candidates.map(person=>({person,delta:distance(person.position,this.person.position,aspect)}))
        .filter(({person,delta})=>delta<Math.max(.09,this.person.scale*.59)&&
          person.scale/this.person.scale>.55&&person.scale/this.person.scale<1.8);
      nearby.sort((a,b)=>a.delta-b.delta);
      selected=nearby[0]?.person??null;
    }
    if(!selected&&(!this.person||(!locked&&at-this.lastSeen>570))){
      selected=candidates[0]??null;
      if(selected){this.armHistory=arms.map(()=>({}));this.generation++;}
    }
    if(!selected){
      if(at-this.lastSeen>frameLimit)this.armHistory=arms.map(()=>({}));
      return {detected:false,count:candidates.length,landmarks:null,size:0,confidence:0,
        gesture:{available:false,confidence:0,since:null,id:this.generation,reason:'선택한 관객의 관절을 볼 수 없음'}};
    }
    if(at-this.lastSeen>frameLimit)this.armHistory=arms.map(()=>({}));
    this.person=selected;this.lastSeen=at;
    const geometry=armGeometry(selected,sensitivity);
    const scores=geometry.map((arm,index)=>this.updateArm(arm,index,at,aspect,selected.scale,quality));
    const held=scores.filter(score=>score.since!==null).sort((a,b)=>a.since-b.since)[0];
    const best=held??scores.reduce((a,b)=>b.confidence>a.confidence?b:a);
    const partial=best.since===null&&scores.some(score=>!score.available);
    return {detected:true,count:candidates.length,landmarks:selected.landmarks,size:selected.size,
      confidence:selected.confidence*(.75+.25*quality),gesture:{...best,id:this.generation,
        available:!partial&&best.available,reason:partial?'한쪽 팔이 가려져 들어 올린 상태 확인 대기':best.reason}};
  }
  updateArm(arm,index,at,aspect,scale,quality) {
    let memory=this.armHistory[index];
    const confidence=(arm?.confidence??0)*(.64+.36*quality);
    if(!arm||quality<.13||confidence<.38){
      if(at-(memory.lastSeen??-Infinity)>240)this.armHistory[index]={};
      return {available:false,confidence:0,since:null,reason:'어깨와 팔 관절 가시성 부족'};
    }
    if(memory.source!==arm.source||at-(memory.lastSeen??-Infinity)>420){
      memory={source:arm.source};
      this.armHistory[index]=memory;
    }
    memory.lastSeen=at;
    const rise=memory.lower?memory.lower.depth-arm.depth:0;
    const liftLimit=arm.source==='wrist' ? .88 : .69;
    const fromLower=arm.depth<=liftLimit&&rise>=.27&&at-(memory.lower?.at??-Infinity)<3500;
    const remainsLifted=memory.fromLower&&rise>=.18&&arm.depth<=liftLimit+.09;
    if(!(arm.raised||fromLower||remainsLifted||(memory.since!=null&&arm.nearLimit))){
      memory.since=null;memory.anchor=null;memory.previous=null;memory.fromLower=false;
      if(!memory.lower||arm.depth>=memory.lower.depth-.025||at-memory.lower.at>3500)memory.lower={depth:arm.depth,at};
      return {available:true,confidence,since:null,reason:'팔을 들어 올리는 동작 대기'};
    }
    memory.fromLower=fromLower||remainsLifted;
    if(memory.since==null||distance(arm.point,memory.previous,aspect)>scale*.23||
      distance(arm.point,memory.anchor,aspect)>scale*.34){
      memory.since=at;memory.anchor=arm.point;
    }
    memory.previous=arm.point;
    return {available:true,confidence,since:memory.since,reason:'팔을 들어 올린 상태 유지 중'};
  }
}

export class LiftDecision {
  constructor(){this.reset();}
  reset(){this.active=false;this.sawDown=false;this.pickup=null;this.confirmed=false;this.path='';this.checking='';}
  update({at,active,phone,gesture,mode='auto',hold=defaultArmHold,present=true}) {
    if(!active){this.reset();return {confirmed:false,path:'',reason:'전화벨 단계에서 자동 판정'};}
    if(!this.active){this.active=true;this.started=at;}
    if(this.confirmed)return {confirmed:true,path:this.path,reason:'수화기 확인 · 이번 통화 1회'};
    if(phone.disconnected){this.sawDown=false;this.pickup=null;}
    if(phone.available&&phone.state==='down'){this.sawDown=true;this.pickup=null;}
    if(this.sawDown&&phone.available&&phone.state==='up'&&this.pickup===null){
      this.pickup=phone.since;this.sawDown=false;
    }
    const phoneHeld=phone.available&&phone.state==='up'&&this.pickup!==null;
    const armAt=gesture.available&&gesture.since!==null?Math.max(gesture.since,this.started):null;
    const combine=phoneHeld&&armAt!==null&&armAt>=this.pickup-750&&armAt<=this.pickup+4800;
    const wait=reason=>{
      this.checking='';
      return {confirmed:false,path:'',reason};
    };
    const finish=(path,since,time,fallback=false)=> {
      if(this.checking!==path){this.checking=path;this.checkingAt=at;}
      const held=Math.max(0,Math.min(time,Math.round(at-since)));
      if(at-since<time||(fallback&&at-this.checkingAt<420))return {confirmed:false,path,reason:`동작 유지 ${held} / ${time} ms`};
      this.confirmed=true;this.path=path;return {confirmed:true,path,reason:'수화기 확인 · 이번 통화 1회'};
    };
    if(!present)return wait('관객 확인 대기');
    if(mode==='both'){
      if(combine)return finish('거치대 + 팔 들기',Math.max(this.pickup,armAt),hold);
      const reason=!phone.available?phone.reason:!gesture.available?gesture.reason:!phoneHeld?
        '거치대에서 수화기를 드는 변화 대기':armAt===null?'팔을 들어 올리는 동작 대기':'거치대 변화와 팔 들기 시간 차가 큼';
      return wait(reason);
    }
    if(mode==='gesture'||(mode==='auto'&&gesture.available)){
      if(armAt===null)return wait(gesture.reason);
      return finish(combine&&mode==='auto'?'팔 들기 + 거치대':'팔 들기',armAt,hold);
    }
    if(mode==='roi'||(mode==='auto'&&phone.available)){
      if(!phoneHeld)return wait(phone.available?'내려놓음 확인 뒤 수화기 들기 대기':phone.reason);
      return finish('거치대',this.pickup,mode==='auto'?Math.max(1300,hold+300):Math.max(850,hold),mode==='auto');
    }
    return wait('카메라 증거 부족 · 거치대 보정과 자세 표시 확인');
  }
}
