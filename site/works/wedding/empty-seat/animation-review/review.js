(() => {
  'use strict';
  const {actors, fps, defaults, bounds, labels, clamp, normalize, frameAt, endOfMotion, exitOpacity} = WeddingReview;
  const get = id => document.getElementById(id);
  const stage = get('stage');
  const drawing = stage.getContext('2d', {alpha:false});
  const stageWidth=stage.width, stageHeight=stage.height;
  const names={mongdal:'몽달귀신',songaksi:'손각시'};
  const settingsLabels={wait:'착석 후 대기',appear:'등장 페이드',reveal:'얼굴 공개',front:'정면 유지',gaze:'시선 이동',
    lean:'기울임',inspect:'관객 다시 보기',breath:'호흡 강도',exit:'이탈 페이드',offset:'손각시 시차'};
  const layoutsDefault={mongdal:{x:21,y:53,scale:48},songaksi:{x:79,y:53,scale:48}};
  const stills={appear:'covered',front:'front',reveal:'covered',gaze:'front',lean:'gaze',inspect:'lean',hold:'inspect'};
  const tracks=['reveal','gaze','lean','inspect','hold'];
  const mediaCount=actors.length*tracks.length;
  const status=get('media-status');
  const failures=new Set();
  let ready=0;
  let timing=normalize(defaults), layout=structuredClone(layoutsDefault);
  let phase='idle', elapsed=0, exitTime=0, paused=false, previous=performance.now();
  const sources={};

  function tally() {
    status.textContent=failures.size?'영상 로드 오류 · '+[...failures].join(', '):
      ready===mediaCount?`영상 ${mediaCount}개 준비 완료`:`영상 불러오는 중 · ${ready}/${mediaCount}`;
  }
  for(const who of actors) {
    const pictures={};
    for(const name of new Set(Object.values(stills))) {
      const img=new Image();
      img.addEventListener('error',()=>{failures.add(`${who} ${name} 이미지`);tally();});
      img.src=`motion/${who}_${name}.png`;
      pictures[name]=img;
    }
    const footage={};
    for(const name of tracks) {
      const film=document.createElement('video');
      film.className='review-video';
      film.setAttribute('aria-hidden','true');
      film.preload='auto';
      film.muted=true; film.playsInline=true; film.loop=name==='hold';
      film.addEventListener('loadeddata',()=>{ready++;tally();},{once:true});
      film.addEventListener('error',()=>{failures.add(`${who} ${name}`);tally();});
      film.src=`motion/${who}_${name}.mp4`;
      document.body.append(film);
      footage[name]=film;
    }
    const plate=document.createElement('canvas');
    plate.width=plate.height=540;
    sources[who]={pictures,footage,plate,paint:plate.getContext('2d',{alpha:false}),alpha:0,lastPhase:'idle'};
  }

  function numberField(container,text,[min,max],step,key,value,onChange) {
    const label=document.createElement('label');
    const span=document.createElement('span');
    span.textContent=text;
    const input=Object.assign(document.createElement('input'),{type:'number',min,max,step,value});
    input.dataset.field=key;
    input.addEventListener('change',()=>{
      if(Number.isFinite(input.valueAsNumber))onChange(clamp(input.valueAsNumber,min,max));
      sync();
    });
    label.append(span,input);
    container.append(label);
    return input;
  }

  const timingFields={};
  for(const [key,label] of Object.entries(settingsLabels)) {
    timingFields[key]=numberField(get('timing'),label+(key==='breath'?'':' (초)'),bounds[key],.05,key,timing[key],
      value=>{timing=normalize({...timing,[key]:value});});
  }
  const layoutFields={};
  for(const who of actors) {
    const group=document.createElement('fieldset');
    group.className=who;
    const legend=document.createElement('legend');
    legend.textContent=names[who];
    group.append(legend); get('layout').append(group);
    layoutFields[who]={};
    const definitions={x:['가로 (%)',[7,93]],y:['세로 (%)',[16,84]],scale:['크기 (%)',[15,94]]};
    for(const [key,[label,range]] of Object.entries(definitions)) {
      layoutFields[who][key]=numberField(group,label,range,.5,key,layout[who][key],value=>{layout[who][key]=value;});
    }
  }
  function sync() {
    for(const [key,field] of Object.entries(timingFields))field.value=timing[key];
    for(const who of actors)for(const [key,field] of Object.entries(layoutFields[who]))field.value=layout[who][key];
    get('timeline').max=String(endOfMotion(timing)+8);
  }
  sync();

  function start() {
    stopVideos();
    for(const source of Object.values(sources)) {
      source.alpha=0;
      source.lastPhase='idle';
    }
    elapsed=exitTime=0;
    paused=false; phase='running';
    previous=performance.now();
  }
  function stopVideos() {
    for(const {footage} of Object.values(sources)) for(const film of Object.values(footage))film.pause();
  }
  function seek(value) {
    phase='running'; paused=true;
    elapsed=clamp(value,0,Number(get('timeline').max));
    stopVideos();
  }
  function depart() {
    if(phase!=='running')return;
    phase='exiting'; exitTime=0; paused=false;
    stopVideos();
    previous=performance.now();
  }
  get('arrive').onclick=start;
  get('restart').onclick=start;
  get('play').onclick=()=>{if(phase==='idle')start();else{paused=false;previous=performance.now();}};
  get('pause').onclick=()=>{paused=true;stopVideos();};
  get('depart').onclick=depart;
  get('prev').onclick=()=>seek(elapsed-1/fps);
  get('next').onclick=()=>seek(elapsed+1/fps);
  get('timeline').oninput=event=>seek(event.target.valueAsNumber);
  get('defaults').onclick=()=>{timing=normalize(defaults);layout=structuredClone(layoutsDefault);sync();};
  get('fullscreen').onclick=async()=>{
    try { await stage.requestFullscreen(); }
    catch { status.textContent='이 브라우저에서 전체 화면을 시작할 수 없습니다.'; }
  };

  function imageReady(image) { return image?.complete&&image.naturalWidth>0; }

  function updatePlate(who, frame, speed) {
    const source=sources[who];
    const {pictures,footage,paint,plate}=source;
    source.alpha=frame.opacity;
    const film=footage[frame.phase];
    for(const other of Object.values(footage)) if(other!==film&&!other.paused)other.pause();
    const image=pictures[stills[frame.phase]];
    if(!image||frame.opacity<=0)return;
    const changed=source.lastPhase!==frame.phase;
    source.lastPhase=frame.phase;
    if(!film||!Number.isFinite(film.duration)) {
      if(imageReady(image))paint.drawImage(image,0,0,plate.width,plate.height);
      return;
    }
    const holding=frame.phase==='hold';
    const expected=holding?frame.seconds%film.duration:
      Math.min(film.duration-1/fps, frame.progress*film.duration);
    const playing=!paused&&(!holding||timing.breath>0);
    const drift=Math.abs(film.currentTime-expected);
    if(playing) {
      film.playbackRate=clamp((holding?1:film.duration/frame.length)*speed,.25,4);
      if((changed||drift>.25)&&!film.seeking)film.currentTime=expected;
      if(film.paused)film.play().catch(()=>{});
    } else {
      if(!film.paused)film.pause();
      if(!film.seeking&&drift>1/(fps*3))film.currentTime=expected;
    }
    if(holding&&imageReady(image))paint.drawImage(image,0,0,plate.width,plate.height);
    if(!film.seeking&&film.readyState>=2&&Math.abs(film.currentTime-expected)<(playing?.28:.027)) {
      if(holding)paint.globalAlpha=timing.breath;
      paint.drawImage(film,0,0,plate.width,plate.height);
      paint.globalAlpha=1;
    } else if(imageReady(image)&&(changed||expected<.085))paint.drawImage(image,0,0,plate.width,plate.height);
  }

  function project(who,view,alpha) {
    if(alpha<=0)return;
    const {x,y,scale}=view==='combined'?layout[who]:{x:50,y:50,scale:82};
    const size=stageHeight*scale/100;
    drawing.globalAlpha=alpha;
    drawing.globalCompositeOperation='screen';
    drawing.drawImage(sources[who].plate,stageWidth*x/100-size/2,stageHeight*y/100-size/2,size,size);
    drawing.globalCompositeOperation='source-over';
    drawing.globalAlpha=1;
  }

  function tick(now) {
    const speed=Number(get('speed').value);
    const dt=Math.min(.20,(now-previous)/1000)*speed;
    previous=now;
    if(!paused&&phase==='running')elapsed+=dt;
    if(!paused&&phase==='exiting') {
      exitTime+=dt;
      if(exitTime>=timing.exit)phase='idle';
    }
    drawing.fillStyle='#000';
    drawing.fillRect(0,0,stageWidth,stageHeight);
    const view=get('view').value;
    for(const who of actors) {
      if(phase==='running') {
        const frame=frameAt(elapsed,timing,who);
        updatePlate(who,frame,speed);
        if(view==='combined'||view===who)project(who,view,frame.opacity);
        get(`phase-${who}`).textContent=labels[frame.phase];
      } else {
        const exiting=phase==='exiting';
        if(exiting&&(view==='combined'||view===who))project(who,view,exitOpacity(exitTime,timing.exit,sources[who].alpha));
        get(`phase-${who}`).textContent=labels[exiting?'exit':'idle'];
      }
    }
    get('time').value=`${elapsed.toFixed(2)}초`;
    get('timeline').value=String(Math.min(elapsed,Number(get('timeline').max)));
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
