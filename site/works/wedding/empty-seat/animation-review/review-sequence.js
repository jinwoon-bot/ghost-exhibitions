(function expose(root) {
  'use strict';
  const actors = ['mongdal', 'songaksi'];
  const fps = 24;
  const defaults = Object.freeze({wait:2,appear:1.65,reveal:3.65,front:.58,gaze:1.1,lean:2.35,inspect:1.35,breath:1,exit:1.45,offset:.52});
  const bounds = {
    wait:[0,6],appear:[.25,8],reveal:[1,8],front:[.25,5],gaze:[.3,4],lean:[1,8],inspect:[.6,3],breath:[0,1],exit:[.25,6],offset:[0,1.5],
  };
  const labels={idle:'대기',wait:'착석 후 대기',appear:'가린 얼굴로 등장',reveal:'얼굴 공개',front:'정면 유지',
    gaze:'관객을 향한 시선',lean:'관객 쪽으로 기울임',inspect:'가운데 관객 다시 살피기',hold:'호흡 유지',exit:'이탈 페이드'};
  function clamp(value,min,max) { return Math.max(min, Math.min(max, value)); }
  function smooth(value) { const t=clamp(value,0,1); return t*t*(3-2*t); }
  function normalize(input = {}) {
    return Object.fromEntries(Object.entries(bounds).map(([key,[min,max]]) => [
      key,Number.isFinite(input[key])?clamp(input[key],min,max):defaults[key],
    ]));
  }
  function stages(timing, actor) {
    const lag=actor==='songaksi'?timing.offset:0;
    let begin=0;
    const durations={wait:timing.wait+lag*.54,appear:timing.appear,reveal:timing.reveal,front:timing.front+lag*.46,
      gaze:timing.gaze,lean:timing.lean,inspect:timing.inspect,hold:Infinity};
    return Object.entries(durations).map(([phase,length])=>{
      const current={phase,begin,length,end:begin+length};
      begin=current.end;
      return current;
    });
  }
  function frameAt(elapsed,timing,actor) {
    const stage=stages(timing,actor).find(item=>elapsed<item.end);
    if(!stage)return {phase:'idle',opacity:0,seconds:0,progress:0};
    const seconds=Math.max(0,elapsed-stage.begin);
    const progress=clamp(seconds/stage.length,0,1);
    const opacity=stage.phase==='wait'?0:stage.phase==='appear'?smooth(progress):1;
    return {phase:stage.phase,opacity,seconds,progress,length:stage.length};
  }
  function endOfMotion(timing) {
    return stages(timing,'songaksi').at(-1).begin;
  }
  function exitOpacity(elapsed,length,initial=1) {
    return initial*(1-smooth(elapsed/length));
  }
  const api={actors,fps,defaults,bounds,labels,clamp,normalize,stages,frameAt,endOfMotion,exitOpacity};
  if(typeof module==='object') module.exports=api;
  else root.WeddingReview=api;
})(globalThis);
