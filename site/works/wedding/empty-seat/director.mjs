import {actorForView,actors,clamp,defaults,easySeatedDetection,figureGeometry,normalizeSettings,settingsKey} from './core.mjs';
import {motionTiming,phaseLabels,rehearsalFrame,rehearsalTimeline,timingDefaults,timingFields} from './timeline.mjs';

const names={mongdal:'몽달귀신',songaksi:'손각시'};
const profileKey=`${settingsKey}:profiles`;
const profileNames=['기존 설정','암실 · 의자 스포트라이트','저화질 웹캠','수동 리허설','Easy Seated Detection'];
const profiles=[{}, {enter:.60,exit:.29,enterMs:1200,exitMs:1500,lowLight:.72,poseMin:.50},
  {quality:'sd',enterMs:1500,exitMs:1700,lowLight:.69,poseMin:.48}, {}, easySeatedDetection].map((value,i)=>({name:profileNames[i],
  settings:i===4?value:normalizeSettings({...defaults,...value}),detectionOnly:i===4,operation:i===3?'manual':'auto'}));
const layoutFields=[['x','가로 위치',3,97,.5,'%'],['y','세로 위치',4,96,.5,'%'],
  ['scale','크기',10,100,1,'%'],['brightness','밝기',15,100,1,'%'],['opacity','불투명도',0,100,1,'%']];
const seconds=ms=>`${(ms/1000).toFixed(1)}초`;

function controls(container,definitions,apply) {
  const widgets={};
  for(const [key,title,min,max,step,unit] of definitions){
    const divisor=unit?1:1000;
    const row=document.createElement('div'), label=document.createElement('label');
    const slider=document.createElement('input'), number=document.createElement('input');
    row.className='slider-field';label.textContent=`${title} (${unit??'초'})`;
    number.type='number';number.min=min/divisor;number.max=max/divisor;number.step='any';
    slider.type='range';slider.min=min/divisor;slider.max=max/divisor;slider.step=step/divisor;
    for(const field of [slider,number]){field.dataset.field=key;field.setAttribute('aria-label',label.textContent);}
    slider.addEventListener('input',()=>apply(key,slider.valueAsNumber*divisor));
    number.addEventListener('change',()=>apply(key,number.valueAsNumber*divisor));
    row.append(label,slider,number);container.append(row);
    widgets[key]={slider,number,divisor};
  }
  return value=>Object.entries(widgets).forEach(([key,{slider,number,divisor}])=>{slider.value=number.value=String(Math.round(value[key]*1000/divisor)/1000);});
}

export function createDirector(node,media,{getSettings,update,applyProfile,operation,refresh,record}){
  const stage=node('operator-preview'), overlay=node('layout-overlay'), viewField=node('layout-view');
  const seek=node('player-seek'), phaseList=node('player-phases');
  let editing=false, active=false, paused=true, position=0, started=0, playbackId=0, drag=null;
  let timeline=rehearsalTimeline(media,getSettings().timing), lastUi=-Infinity;
  let custom=[];
  try{
    const list=JSON.parse(localStorage.getItem(profileKey));
    if(Array.isArray(list))custom=list.filter(item=>typeof item?.name==='string'&&item.name.length>=1&&item.name.length<=40&&item.settings)
      .slice(0,20).map(item=>({...item,settings:normalizeSettings(item.settings)}));
  }catch{ /* Built-in profiles remain available. */ }
  const setLayout=(actor,change)=>{
    const settings=getSettings(),view=viewField.value;
    update({...settings,layout:{...settings.layout,[view]:{...settings.layout[view],[actor]:{...settings.layout[view][actor],...change}}}});
  };
  const graphics={};
  for(const actor of actors){
    const group=document.createElement('fieldset'), heading=document.createElement('legend');
    const control=document.createElement('div'), safety=document.createElement('label'), check=document.createElement('input');
    const reset=document.createElement('button'), frame=document.createElement('div');
    heading.textContent=names[actor];group.dataset.actor=actor;control.dataset.actor=actor;
    group.append(heading,control);
    check.type='checkbox';check.className='safe-toggle';safety.className='check-inline';safety.append(check,'화면 안에 맞추기');
    reset.textContent='이 인물 위치 초기화';reset.addEventListener('click',()=>setLayout(actor,{...defaults.layout[viewField.value][actor],opacity:100,safe:true}));
    check.addEventListener('change',()=>setLayout(actor,{safe:check.checked}));
    group.append(safety,reset);node('layout-fields').append(group);
    const sync=controls(control,layoutFields,(key,value)=>setLayout(actor,{[key]:value}));
    frame.className='layout-target';frame.dataset.actor=actor;
    const move=document.createElement('button'),resize=document.createElement('button');
    move.className='move-target';move.textContent=names[actor];move.setAttribute('aria-label',`${names[actor]} 위치 이동`);
    resize.className='resize-target';resize.dataset.actor=actor;resize.setAttribute('aria-label',`${names[actor]} 크기 조정`);
    frame.append(move);overlay.append(frame,resize);
    const begin=(event,kind)=>{
      if(event.button!==0)return;
      event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
      drag={id:event.pointerId,kind,actor,startX:event.clientX,startY:event.clientY,layout:getSettings().layout[viewField.value][actor]};
    };
    move.addEventListener('pointerdown',event=>begin(event,'move'));
    resize.addEventListener('pointerdown',event=>begin(event,'resize'));
    for(const button of [move,resize]){
      button.addEventListener('pointermove',event=>{
        if(!drag||drag.id!==event.pointerId)return;
        const dx=(event.clientX-drag.startX)/stage.clientWidth*100;
        const dy=(event.clientY-drag.startY)/stage.clientHeight*100;
        const mirror=viewField.value==='dual'&&getSettings().swap?-1:1;
        if(drag.kind==='move')setLayout(drag.actor,{x:drag.layout.x+dx*mirror,y:drag.layout.y+dy});
        else setLayout(drag.actor,{scale:drag.layout.scale+Math.max(-80,2*((event.clientX-drag.startX)+(event.clientY-drag.startY))/2/stage.clientHeight*100)});
      });
      for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,()=>{drag=null;});
    }
    graphics[actor]={group,check,frame,resize,sync};
  }

  function placeHandles(){
    const settings=getSettings(), view=viewField.value, targets=actorForView(view,settings.swap), warnings=[];
    for(const actor of actors){
      const {frame,resize}=graphics[actor],value=settings.layout[view][actor];
      const layout=view==='dual'&&settings.swap?{...value,x:100-value.x}:value;
      const geo=figureGeometry(layout,view,stage.clientWidth,stage.clientHeight);
      frame.hidden=!targets.includes(actor);
      resize.hidden=frame.hidden;
      if(frame.hidden)continue;
      Object.assign(frame.style,{left:`${geo.x}px`,top:`${geo.y}px`,width:`${geo.size}px`,height:`${geo.size}px`});
      resize.style.left=`${Math.min(stage.clientWidth-10,geo.x+geo.size/2)}px`;
      resize.style.top=`${Math.min(stage.clientHeight-10,geo.y+geo.size/2)}px`;
      frame.dataset.clipped=String(geo.clipping&&!layout.safe);
      if(geo.clipping) warnings.push(`${names[actor]} ${layout.safe?'안전 영역에 맞춰 축소':'화면 밖 잘림 위험'}`);
    }
    node('layout-warning').textContent=warnings.join(' · ');
  }
  new ResizeObserver(placeHandles).observe(stage);

  const syncTiming=controls(node('timing-fields'),[['enterMs','착석 확인',300,3500,50],['exitMs','이탈 확인',350,3500,50],...timingFields],(key,value)=>{
    const settings=getSettings();
    update(key==='enterMs'||key==='exitMs'?{...settings,[key]:value}:{...settings,timing:{...settings.timing,[key]:value}});
  });
  const phaseButtons=timeline.ranges.map((range,index)=>{
    const button=document.createElement('button');button.textContent=index===5?'호흡':phaseLabels[range.phase];
    button.addEventListener('click',()=>jump(timeline.ranges[index].start));phaseList.append(button);return button;
  });

  function updatePlayerClock(time=performance.now()){
    let finished=false;
    if(active&&!paused){
      position=time-started;
      if(position>=timeline.total){
        if(node('player-loop').checked){position%=timeline.total;started=time-position;playbackId++;}
        else {position=timeline.total;paused=true;finished=true;}
      }
    }
    if(finished||lastUi===-Infinity||active&&!paused&&time-lastUi>70){
      lastUi=time;seek.value=String(position);
      node('player-time').textContent=`${seconds(position)} / ${seconds(timeline.total)}`;
      const state=active?rehearsalFrame(timeline,position,playbackId).state:null;
      for(const [i,button] of phaseButtons.entries())button.dataset.active=String(state?.phase===timeline.ranges[i].phase);
      node('player-state').textContent=state?`${paused?'정지 · ':''}${phaseLabels[state.phase]}`:'대기';
      node('preview-phase').textContent=state?phaseLabels[state.phase]:node('phase').textContent;
      node('player-pause').disabled=!active||paused;
      node('player-resume').disabled=!active||!paused||position>=timeline.total;
      node('player-stop').disabled=!active;
      node('preview-tag').hidden=!active&&!editing;
      node('preview-tag').textContent=active?'시뮬레이션 · 운영 화면 전용':'배치 편집 · 운영 화면 전용 안내선';
    }
  }

  function sync(){
    const values=getSettings(),view=viewField.value;
    for(const actor of actors){
      const {group,check,sync}=graphics[actor],layout=values.layout[view][actor];
      group.hidden=!actorForView(view,values.swap).includes(actor);sync(layout);check.checked=layout.safe;
    }
    syncTiming({...values.timing,enterMs:values.enterMs,exitMs:values.exitMs});
    const names={reveal:'얼굴 공개',gaze:'중앙을 향한 시선',lean:'기울임',inspect:'중앙 다시 보기'};
    const limits=media.kinds.filter(key=>key in names).map(key=>[key,motionTiming(media,values.timing,key)]).filter(([,r])=>r.limited);
    node('timing-warning').textContent=limits.map(([key,r])=>`${names[key]}은 0.65–1.60배 범위에서 ${seconds(r.duration)}로 재생`).join(' · ');
    timeline=rehearsalTimeline(media,values.timing);
    node('timing-total').textContent=`미리보기 전체 ${seconds(timeline.total)} · 관객 모드의 호흡은 이탈까지 계속`;
    position=Math.min(position,timeline.total);seek.max=String(timeline.total);
    placeHandles();lastUi=-Infinity;updatePlayerClock();refresh();
  }

  function jump(next,startPlaying=false){
    position=clamp(next,0,timeline.total);active=true;paused=!startPlaying;started=performance.now()-position;
    playbackId++;lastUi=-Infinity;updatePlayerClock();refresh();
  }
  function stop(){active=false;paused=true;position=0;lastUi=-Infinity;updatePlayerClock();refresh();}
  const bind=(id,fn,event='click')=>node(id).addEventListener(event,fn);
  bind('layout-view',sync,'change');
  bind('layout-toggle',()=>{editing=!editing;overlay.hidden=!editing;node('layout-toggle').setAttribute('aria-pressed',String(editing));
    if(editing){stage.scrollIntoView({block:'nearest',behavior:'smooth'});placeHandles();}lastUi=-Infinity;updatePlayerClock();refresh();});
  bind('timing-reset',()=>{update({...getSettings(),enterMs:defaults.enterMs,exitMs:defaults.exitMs,timing:{...timingDefaults}});record('기본 타이밍 복원');});
  bind('player-play',()=>jump(0,true));bind('player-restart',()=>jump(0,true));bind('player-stop',stop);
  bind('player-pause',()=>{updatePlayerClock();paused=true;lastUi=-Infinity;updatePlayerClock();refresh();});
  bind('player-resume',()=>{started=performance.now()-position;paused=false;lastUi=-Infinity;updatePlayerClock();refresh();});
  bind('player-seek',event=>jump(event.target.valueAsNumber),'input');
  const step=delta=>{const phase=rehearsalFrame(timeline,position,playbackId).state.phase;
    const index=clamp(timeline.ranges.findIndex(r=>r.phase===phase)+delta,0,timeline.ranges.length-1);jump(timeline.ranges[index].start);};
  bind('player-next',()=>step(1));bind('player-prev',()=>step(-1));
  bind('player-fullscreen',()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
    else stage.requestFullscreen().catch(()=>{node('preview-error').hidden=false;node('preview-error').textContent='미리보기 전체 화면을 열 수 없습니다.';});});

  function listProfiles(selected=0){
    node('profiles').replaceChildren(...[...profiles,...custom].map((preset,i)=>new Option(preset.name,String(i))));
    node('profiles').value=String(selected);
  }
  bind('profile-load',()=>{const selected=[...profiles,...custom][+node('profiles').value];
    if(!selected)return;
    if(selected.detectionOnly)update({...getSettings(),...selected.settings});
    else applyProfile(selected.settings,selected.operation);
    node('profile-status').textContent=`${selected.name} 불러옴`;});
  function saveProfile(name,value=getSettings()){
    if(!name||name.length>40||profileNames.includes(name)){node('profile-status').textContent='기본 프로필과 다른 이름을 입력하세요.';return false;}
    const profile={name,settings:normalizeSettings(value),operation:operation()};
    const index=custom.findIndex(item=>item.name===name);
    if(index<0&&custom.length>=20){node('profile-status').textContent='사용자 프로필은 최대 20개입니다.';return false;}
    const next=[...custom];if(index<0)next.push(profile);else next[index]=profile;
    try{localStorage.setItem(profileKey,JSON.stringify(next));}
    catch{node('profile-status').textContent='이 브라우저에서 프로필을 저장할 수 없습니다.';return false;}
    custom=next;listProfiles(profiles.length+(index<0?custom.length-1:index));node('profile-status').textContent=`${name} 저장됨`;
    return true;
  }
  bind('profile-save',()=>saveProfile(node('profile-name').value.trim()));
  listProfiles();
  return {sync,stop,saveProfile,simulating:()=>active,presentation(){updatePlayerClock();const settings=getSettings();
    return {view:viewField.value,guide:editing,timing:settings.timing,playback:active?{...rehearsalFrame(timeline,position,`preview-${playbackId}`),paused}:null};}};
}
