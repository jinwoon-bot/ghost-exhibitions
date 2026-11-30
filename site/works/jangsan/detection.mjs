export const liftModes = {auto:'자동', roi:'전화기 영역', gesture:'손과 귀 자세', both:'두 조건 결합'};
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
  if(!head||(!shoulders.length&&!hips.length))return null;
  const shoulder=shoulders.length===2?middle(...shoulders):shoulders[0];
  const eyeSpan=usable(landmarks[2])&&usable(landmarks[5])?distance(landmarks[2],landmarks[5],aspect):0;
  const scale=Math.max(.035, shoulders.length===2?distance(...shoulders,aspect):0, ears.length===2?distance(...ears,aspect)*1.75:0,eyeSpan*3);
  const visible=[head,...shoulders,...hips,...[landmarks[25],landmarks[26],landmarks[27],landmarks[28]].filter(usable)];
  const span=Math.max(...visible.map(point=>point.y))-Math.min(...visible.map(point=>point.y));
  const size=Math.max(span,scale*2.15);
  const confidence=average([visibility(head),...shoulders.map(visibility),...hips.map(visibility)])*(shoulders.length===2?1:.85);
  if(size<minSize||confidence<.44)return null;
  const position=shoulder?middle(head,shoulder):head;
  const proximity=zone?Math.abs(position.x-zone.x):0;
  return {landmarks,head,position,scale,size,confidence,rank:confidence*.38+Math.min(size,1)*.45-proximity*.62};
}

const hands = [[7,13,15,17,19],[8,14,16,18,20]];
function gestureGeometry(person,aspect,sensitivity) {
  return hands.map(([earIndex,elbowIndex,wristIndex,pinkyIndex,indexIndex])=>{
    const lm=person.landmarks,ear=lm[earIndex],elbow=lm[elbowIndex],wrist=lm[wristIndex];
    if(!usable(ear)||!usable(wrist)||!usable(elbow))return null;
    const head=person.head,scale=person.scale;
    const hand=[wrist,lm[pinkyIndex],lm[indexIndex]].filter(usable);
    const wristGap=distance(wrist,ear,aspect)/scale;
    const gap=Math.min(...hand.map(point=>distance(point,ear,aspect)))/scale;
    const side=Math.sign(ear.x-head.x);
    const atSide=Math.abs(ear.x-head.x)*aspect<scale*.05||((wrist.x-head.x)*aspect*side)>-scale*.04;
    const handHeight=(wrist.y-ear.y)/scale;
    const close=cap(sensitivity,.3,1.5)*.53;
    const near=gap<close&&wristGap<close+.20&&atSide&&handHeight>-.27&&handHeight<.45&&elbow.y-wrist.y>scale*.19;
    const lower=wrist.y>ear.y+scale*.66&&wristGap>Math.max(.72,close+.26);
    return {near,lower,wrist,confidence:Math.min(visibility(ear),visibility(wrist),visibility(elbow)),
      gap:wristGap};
  });
}

export class PersonTracker {
  constructor(){this.reset();this.generation=0;}
  reset(){this.person=null;this.lastSeen=-Infinity;this.handHistory=hands.map(()=>({}));}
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
      if(selected){this.handHistory=hands.map(()=>({}));this.generation++;}
    }
    if(!selected){
      if(at-this.lastSeen>frameLimit)this.handHistory=hands.map(()=>({}));
      return {detected:false,count:candidates.length,landmarks:null,size:0,confidence:0,
        gesture:{available:false,confidence:0,since:null,id:this.generation,reason:'선택한 관객의 관절을 볼 수 없음'}};
    }
    if(at-this.lastSeen>frameLimit)this.handHistory=hands.map(()=>({}));
    this.person=selected;this.lastSeen=at;
    const geometry=gestureGeometry(selected,aspect,sensitivity);
    const scores=geometry.map((hand,index)=>this.updateHand(hand,index,at,aspect,selected.scale,quality));
    const held=scores.filter(score=>score.since!==null).sort((a,b)=>a.since-b.since)[0];
    const best=held??scores.reduce((a,b)=>b.confidence>a.confidence?b:a);
    const partial=best.since===null&&scores.some(score=>!score.available);
    return {detected:true,count:candidates.length,landmarks:selected.landmarks,size:selected.size,
      confidence:selected.confidence*(.75+.25*quality),gesture:{...best,id:this.generation,
        available:!partial&&best.available,reason:partial?'한쪽 손 또는 귀가 가려져 자세 판정 보류':best.reason}};
  }
  updateHand(hand,index,at,aspect,scale,quality) {
    const memory=this.handHistory[index];
    const confidence=(hand?.confidence??0)*(.64+.36*quality);
    if(!hand||quality<.13||confidence<.38){
      this.handHistory[index]={};
      return {available:false,confidence:0,since:null,reason:'손목·귀·팔꿈치 가시성 부족'};
    }
    if(hand.lower){memory.lowerAt=at;memory.startGap=hand.gap;}
    if(!hand.near){
      memory.since=null;memory.previous=null;memory.motion=0;
      return {available:true,confidence,since:null,reason:'손이 귀에 닿는 통화 자세 대기'};
    }
    if(memory.since==null&&at-(memory.lowerAt??-Infinity)<3100&&memory.startGap-hand.gap>.30)memory.since=at;
    if(memory.previous)memory.motion=.65*memory.motion+.35*distance(hand.wrist,memory.previous,aspect)/scale;
    memory.previous=hand.wrist;
    if(memory.motion>.13){memory.since=null;memory.lowerAt=null;}
    return {available:true,confidence,since:memory.since??null,
      reason:memory.since!=null?'귀 옆 통화 자세 유지 중':'손을 내린 위치에서 귀까지 들어오는 동작 대기'};
  }
}

export class LiftDecision {
  constructor(){this.reset();}
  reset(){this.active=false;this.sawDown=false;this.pickup=null;this.confirmed=false;this.path='';this.checking='';}
  update({at,active,phone,gesture,mode='auto',hold=650,present=true}) {
    if(!active){this.reset();return {confirmed:false,path:'',reason:'전화벨 단계에서 자동 판정'};}
    if(!this.active){this.active=true;this.started=at;}
    if(this.confirmed)return {confirmed:true,path:this.path,reason:'수화기 확인 · 이번 통화 1회'};
    if(phone.disconnected){this.sawDown=false;this.pickup=null;}
    if(phone.available&&phone.state==='down'){this.sawDown=true;this.pickup=null;}
    if(this.sawDown&&phone.available&&phone.state==='up'&&this.pickup===null){
      this.pickup=phone.since;this.sawDown=false;
    }
    const phoneHeld=phone.available&&phone.state==='up'&&this.pickup!==null;
    const handAt=gesture.available&&gesture.since!==null&&gesture.since>=this.started-200?gesture.since:null;
    const combine=phoneHeld&&handAt!==null&&handAt>=this.pickup-400&&handAt<=this.pickup+4800;
    const wait=reason=>{
      this.checking='';
      return {confirmed:false,path:'',reason};
    };
    const finish=(path,since,time,fallback=false)=> {
      if(this.checking!==path){this.checking=path;this.checkingAt=at;}
      if(since===null||at-since<time||(fallback&&at-this.checkingAt<420))return {confirmed:false,path,reason:'동작 유지 시간 확인 중'};
      this.confirmed=true;this.path=path;return {confirmed:true,path,reason:'수화기 확인 · 이번 통화 1회'};
    };
    if(!present)return wait('관객 확인 대기');
    if(mode==='both'||(mode==='auto'&&phone.available&&gesture.available)){
      if(combine)return finish('거치대 + 손과 귀',Math.max(this.pickup,handAt),hold);
      const reason=!phone.available?phone.reason:!gesture.available?gesture.reason:!phoneHeld?
        '거치대에서 수화기를 드는 변화 대기':handAt===null?'수화기를 귀로 가져오는 동작 대기':'거치대 변화 뒤 손과 귀 동작 시간 초과';
      return wait(reason);
    }
    if(mode==='roi'||(mode==='auto'&&phone.available)){
      if(!phoneHeld)return wait(phone.available?'내려놓음 확인 뒤 수화기 들기 대기':phone.reason);
      return finish('거치대',this.pickup,mode==='auto'?Math.max(1300,hold*1.8):Math.max(850,hold),mode==='auto');
    }
    if(mode==='gesture'||(mode==='auto'&&gesture.available)){
      if(handAt===null)return wait(gesture.reason);
      return finish('손과 귀',handAt,mode==='auto'?Math.max(1450,hold*2):Math.max(1000,hold*1.45),mode==='auto');
    }
    return wait('카메라 증거 부족 · 거치대 보정과 자세 표시 확인');
  }
}
