export const timingDefaults = Object.freeze({wait:2000, appear:2200, reveal:7917, revealOffset:350,
  gaze:2200, lean:7917, breathLevel:100, breathSpeed:100, exit:1400, cooldown:1000, previewHold:12000});
export const timingFields = [
  ['wait','착석 후 대기',0,12000,100],['appear','등장 페이드',400,9000,100],
  ['reveal','얼굴 공개',1000,16000,100],['revealOffset','두 얼굴 공개 간격',0,4000,50],
  ['gaze','응시',0,15000,100],['lean','기울임',1000,16000,100],
  ['breathLevel','호흡 강도',0,100,5,'%'],['breathSpeed','호흡 재생 속도',60,160,5,'%'],
  ['exit','퇴장 페이드',250,9000,50],['cooldown','다음 관객까지 간격',0,10000,100],
  ['previewHold','미리보기 호흡 길이',1000,120000,100],
];
export const clipRates = {min:.65,max:1.6};
export const phaseLabels = {idle:'대기',candidate:'착석 확인',seated_wait:'착석 후 대기',appearing:'등장',
  revealing:'얼굴 공개',gazing:'응시',leaning:'안쪽으로 기울임',holding:'호흡 · 착석 유지',exiting:'퇴장'};
export const phases = ['seated_wait','appearing','revealing','gazing','leaning','holding','exiting'];
const limit = (number,min,max)=>Math.min(max,Math.max(min,number));

export function normalizeTiming(input) {
  return Object.fromEntries(timingFields.map(([key,,min,max])=>[key,Number.isFinite(input?.[key])?limit(input[key],min,max):timingDefaults[key]]));
}

export function motionTiming(media,timing,kind) {
  const spans=Object.values(media.clips).map(actor=>actor[kind]?.duration).filter(Number.isFinite);
  const request=timing[kind];
  if(!spans.length)return {duration:request,limited:false};
  const min=Math.ceil(Math.max(...spans)/clipRates.max), max=Math.floor(Math.min(...spans)/clipRates.min);
  const duration=min<=max?limit(request,min,max):min;
  return {duration,min,max,limited:duration!==request};
}

export const actorOffset=(kind,actor,timing)=>kind==='reveal'?(actor==='songaksi'?timing.revealOffset:0):(actor==='mongdal'?280:0);

export function phaseLengths(media,timing,hold=Infinity) {
  return {seated_wait:timing.wait,appearing:timing.appear,revealing:motionTiming(media,timing,'reveal').duration+timing.revealOffset,
    gazing:timing.gaze,leaning:motionTiming(media,timing,'lean').duration+280,holding:hold,exiting:timing.exit};
}

export function rehearsalTimeline(media,timing) {
  const lengths=phaseLengths(media,timing,timing.previewHold);
  let end=0;
  const ranges=phases.map(phase=>{const start=end;end+=lengths[phase];return {phase,start,end};});
  return {ranges,total:end};
}

export function rehearsalFrame(timeline,position,session) {
  const time=limit(position,0,timeline.total);
  const range=timeline.ranges.find(item=>time<item.end)??timeline.ranges.at(-1);
  const state={phase:range.phase,since:range.start,session};
  if(range.phase==='exiting')state.from={phase:'holding',since:timeline.ranges.at(-2).start,session};
  return {time,state};
}
