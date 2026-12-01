export const HOLD_T=.12, REVEAL_FROM=.35, REVEAL_RATE=2.4, PHOTO_FRAME_T=2.5;

export function studioTiming({lead,beat}) {
  const c3=lead+2.5, c1=c3+2*beat;
  return {appear:1,appearEnd:Math.min(5.4,lead-.2),announce:lead,c3,c2:c3+beat,c1,shot:c1+1,beat};
}

const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
const smooth=(a,b,t)=>{ const k=clamp((t-a)/(b-a),0,1); return k*k*(3-2*k); };
export const actors=['groom','bride'];
export const actorDefaults={x:0,y:0,scale:100,brightness:100};
export const actorAspect=400/720;
export const protectedStageInsets={x:.022,top:.022,bottom:.035};

export function actorFrames(timing,width,height,anchor,t,ghostTime,layout,swap,splitOutput=false) {
  const guard=height*.028;
  const edge=(splitOutput?width/2:width)*protectedStageInsets.x+guard;
  const highest=height*protectedStageInsets.top+guard;
  const floor=height*(1-protectedStageInsets.bottom)-guard;
  const restingFeet=floor-height*.022;
  const size=clamp(restingFeet-(anchor.top-anchor.sw*.5),height*.42,floor-highest);
  const gap=anchor.sw*.75+size*actorAspect*.35;
  // Each actor gets a complete frame on their side of the visitor or on their own projector.
  const seam=splitOutput?Math.floor(width/2):clamp(anchor.cx,width*.29,width*.71);
  const innerGap=Math.min(edge,width*.065);
  const alpha=smooth(timing.appear,timing.appearEnd,t);
  let xLeft=anchor.cx-gap, xRight=anchor.cx+gap;
  if(ghostTime!==null){
    const lean=smooth(0,.6,ghostTime)*.14;
    xLeft+=(anchor.cx-xLeft)*lean; xRight+=(anchor.cx-xRight)*lean;
  }
  return actors.map((kind,index)=>{
    const adjusted=layout?.[kind]??actorDefaults;
    const left=Boolean(index)===Boolean(swap);
    const low=left?edge:seam+innerGap, high=left?seam-innerGap:width-edge;
    const h=Math.min(size*adjusted.scale/100,floor-highest,(high-low)/actorAspect);
    const half=h*actorAspect/2;
    return {kind,alpha,x:clamp((left?xLeft:xRight)+adjusted.x*width/100,low+half,high-half),
      top:clamp(restingFeet-h+adjusted.y*height/100,highest,floor-h),h,width:h*actorAspect,brightness:adjusted.brightness};
  });
}

export function previewSchedule(cfg) {
  const timing=studioTiming(cfg), wait=(cfg.dmin+cfg.dmax)/2, shot=wait+timing.shot, result=shot+.35;
  const ranges=[['seat','착석 후 대기',0],['music','혼례 음악',wait],['appear','양옆에서 서서히 등장',wait+timing.appear],
    ['settled','등장 완료',wait+timing.appearEnd],['announce','촬영 안내',wait+timing.announce],['c3','셋',wait+timing.c3],
    ['c2','둘',wait+timing.c2],['c1','하나 · 얼굴 공개',wait+timing.c1],['shot','셔터',shot],['result','폐허 사진',result],
    ['leave','퇴장 대기',result+cfg.show]].filter(([key,,at])=>key!=='seat'||at!==wait);
  return {timing,wait,result,show:cfg.show,total:result+cfg.show+2,ranges:ranges.map(([key,label,start])=>({key,label,start}))};
}

export function previewFrame(schedule,position) {
  const phase=schedule.ranges.findLast(part=>part.start<=position)??schedule.ranges[0];
  const t=position-schedule.wait, {timing}=schedule;
  const ghost=t>=timing.c1 && phase.key!=='leave';
  const ghostTime=ghost?t-timing.c1:null;
  const count=phase.key==='c3'?3:phase.key==='c2'?2:phase.key==='c1'?1:0;
  return {phase,t,ghostTime,count,position,mediaTime:ghost ? REVEAL_FROM+ghostTime*REVEAL_RATE : HOLD_T};
}

export function previewAudioCues(schedule,previous,position){
  const {wait,timing,ranges}=schedule;
  const events=ranges.filter(({key})=>['music','announce','c3','c2','c1','shot'].includes(key));
  if(previous===null || position<previous){
    const crossed=events.filter(({key,start})=>key!=='music' && position>=start && position-start<.06).map(({key})=>({key}));
    if(position>=wait && position<wait+timing.c1 && !crossed.some(({key})=>key==='c1')) crossed.unshift({key:'music',offset:position-wait});
    return crossed;
  }
  return events.filter(({start})=>previous<start && start<=position).map(({key})=>({key,offset:key==='music'?position-wait:0}));
}

export class PreviewClock {
  constructor(schedule){ this.schedule=schedule; this.stop(); }
  stop(){ this.state='idle'; this.position=0; this.at=null; }
  play(at,restart=false){
    if(restart || this.position>=this.schedule.total) this.position=0;
    this.state='playing'; this.at=at;
  }
  tick(at,repeat){
    if(this.state!=='playing') return;
    this.position+=Math.max(0,at-this.at)/1000;
    this.at=at;
    if(this.position<this.schedule.total) return;
    if(repeat) this.position%=this.schedule.total;
    else { this.position=this.schedule.total; this.state='finished'; }
  }
  pause(at){ this.tick(at,false); this.state='paused'; }
  seek(position){ this.position=clamp(position,0,this.schedule.total); this.state='paused'; }
  step(direction){
    const {ranges}=this.schedule;
    const index=ranges.findLastIndex(part=>part.start<=this.position);
    const next=direction<0 && this.position-ranges[index].start>.25?index:index+direction;
    this.seek(ranges[clamp(next,0,ranges.length-1)].start);
  }
}
