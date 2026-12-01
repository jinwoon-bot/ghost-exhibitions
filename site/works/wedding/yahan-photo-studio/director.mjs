import {actorDefaults,actors,PreviewClock,previewAudioCues,previewFrame,previewSchedule} from './studio-timeline.mjs';
import {normalizeSettings,settingsKey} from './settings.mjs';

const actorNames={groom:'몽달귀신',bride:'손각시'};
const fields={x:['가로 이동 (%)',-30,30],y:['세로 이동 (%)',-30,30],scale:['크기 (%)',50,150],brightness:['밝기 (%)',35,160]};
const profileKey=`${settingsKey}:profiles`;
const presets=[['표준 감지',{brightness:100,sensitivity:.55,seatHold:.8,angle:'front',cameraQuality:'auto'}],['암실 · 스포트라이트',{brightness:135,sensitivity:.64,seatHold:1.1}],
  ['저사양 웹캠',{cameraQuality:'low',stageQuality:'low',seatHold:1.2}],['측정이 어려운 높은 카메라',{angle:'high',seatHold:1.15}],
  ['측정이 어려운 낮은 카메라',{angle:'low',seatHold:1.15}]];

export function portableStudioSettings(settings){
  return normalizeSettings({...settings,cam:'',calibration:null});
}

export function createStudioDirector($,{settings,apply,changeActor,draw,stopMedia,canPlayAudio,prepareAudio,playCue,stopAudio}){
  const canvas=$('#rehearsalCanvas'), live=$('#c'), controls=$('#playerPhases'), seek=$('#playerSeek'), overlay=$('#actorOverlay');
  const stage=$('#stageWell'), clock=new PreviewClock(previewSchedule(settings()));
  const handles={}, inputs={};
  let editing=false, raf=0, audibleAt=null, lastSchedule='', lastUI=-Infinity, lastDraw=-Infinity;

  function sound(frame){
    if(!$('#playerSound').checked || !canPlayAudio() || clock.state!=='playing'){
      if(audibleAt!==null) resetSound();
      return;
    }
    if(audibleAt!==null && frame.position<audibleAt) resetSound();
    for(const cue of previewAudioCues(clock.schedule,audibleAt,frame.position)) playCue(cue);
    audibleAt=frame.position;
  }
  function resetSound(){ audibleAt=null; stopAudio(); }
  function prepareSound(){ if($('#playerSound').checked && canPlayAudio()) prepareAudio(); }
  const format=n=>`${n.toFixed(1)}초`;
  function playerUI(frame){
    const idle=clock.state==='idle', playing=clock.state==='playing';
    $('#playerState').textContent=idle?'대기':`${playing?'재생':clock.state==='finished'?'완료':'일시 정지'} · ${frame.phase.label}`;
    $('#playerTime').textContent=`${format(clock.position)} / ${format(clock.schedule.total)}`;
    seek.value=String(clock.position);
    $('#playerPause').disabled=!playing; $('#playerResume').disabled=idle||playing;
    $('#playerStop').disabled=idle;
    for(const button of controls.children) button.dataset.current=String(!idle && button.dataset.phase===frame.phase.key);
  }

  function show(at=performance.now()){
    lastDraw=at;
    clock.tick(at,$('#playerLoop').checked);
    const frame=previewFrame(clock.schedule,clock.position);
    const active=clock.state!=='idle', playing=clock.state==='playing';
    canvas.hidden=!active; live.hidden=active; overlay.hidden=!editing || !active;
    if(active){
      const geometry=draw(frame,clock.schedule,playing);
      if(editing) placeHandles(geometry);
    }else stopMedia();
    sound(frame);
    if(at-lastUI>90 || !playing){ lastUI=at; playerUI(frame); }
  }
  function next(at){ raf=0; if(clock.state==='playing' || at-lastDraw>110) show(at); if(clock.state!=='idle') scheduleFrame(); }
  function scheduleFrame(){ if(!raf) raf=requestAnimationFrame(next); }
  function jump(to){ clock.seek(to); lastUI=-Infinity; show(); scheduleFrame(); }
  function play(restart){
    setEditing(false);
    if(restart) resetSound();
    prepareSound();
    clock.play(performance.now(),restart); lastUI=-Infinity; show(); scheduleFrame();
  }
  function stop(){
    setEditing(false); clock.stop(); cancelAnimationFrame(raf); raf=0; show();
  }
  function setEditing(value){
    editing=value; $('#editActors').ariaPressed=String(editing);
    overlay.hidden=!editing;
  }
  $('#playerPlay').onclick=()=>play(true);
  $('#playerPause').onclick=()=>{clock.pause(performance.now()); show();};
  $('#playerResume').onclick=()=>play(false);
  $('#playerRestart').onclick=()=>play(true);
  $('#playerStop').onclick=stop;
  $('#playerSound').onchange=()=>{ if(!$('#playerSound').checked) resetSound(); else prepareSound(); show(); };
  $('#playerPrev').onclick=()=>{ clock.step(-1); jump(clock.position); };
  $('#playerNext').onclick=()=>{ clock.step(1); jump(clock.position); };
  seek.oninput=()=>{ setEditing(false); jump(seek.valueAsNumber); };
  $('#playerFullscreen').onclick=()=>{
    if(document.fullscreenElement) void document.exitFullscreen();
    else void stage.requestFullscreen().catch(()=>{});
  };
  $('#editActors').onclick=()=>{
    setEditing(!editing);
    if(!editing){ show(); return; }
    const at=clock.schedule.ranges.find(part=>part.key==='announce').start;
    jump(at); stage.scrollIntoView({block:'center'});
  };

  function placeHandles({actors:figures,width,height}){
    for(const {kind,x,top,h,width:figureWidth} of figures){
      const {move,resize}=handles[kind];
      Object.assign(move.style,{left:`${x/width*100}%`,top:`${top/height*100}%`,width:`${figureWidth/width*100}%`,height:`${h/height*100}%`});
      resize.style.left=`${Math.max(2,Math.min(98,(x+figureWidth/2)/width*100))}%`;
      resize.style.top=`${Math.max(4,Math.min(97,(top+h)/height*100))}%`;
    }
  }
  for(const actor of actors){
    const group=document.createElement('fieldset'), title=document.createElement('legend');
    const move=document.createElement('button'), resize=document.createElement('button');
    title.textContent=actorNames[actor]; group.append(title); inputs[actor]={};
    for(const [key,[label,min,max]] of Object.entries(fields)){
      const row=document.createElement('label'), input=document.createElement('input');
      row.className='actor-field'; row.textContent=label;
      Object.assign(input,{type:'number',min,max,step:1}); input.dataset.actor=actor; input.dataset.field=key;
      input.onchange=()=>changeActor(actor,{[key]:input.valueAsNumber}); row.append(input); group.append(row); inputs[actor][key]=input;
    }
    move.className='actor-handle'; move.textContent=actorNames[actor];
    resize.className='actor-resize'; resize.setAttribute('aria-label',`${actorNames[actor]} 크기 조절`);
    handles[actor]={move,resize}; overlay.append(move,resize);
    for(const handle of [move,resize]){
      handle.type='button'; handle.dataset.actor=actor;
      let drag;
      handle.onpointerdown=e=>{
        if(e.button!==0) return;
        handle.setPointerCapture(e.pointerId); drag={id:e.pointerId,...settings().actorLayout[actor],sx:e.clientX,sy:e.clientY};
      };
      handle.onpointermove=e=>{
        if(drag?.id!==e.pointerId) return;
        const x=(e.clientX-drag.sx)/stage.clientWidth*100, y=(e.clientY-drag.sy)/stage.clientHeight*100;
        changeActor(actor,handle===move?{x:drag.x+x,y:drag.y+y}:{scale:drag.scale+x+y});
      };
      handle.onlostpointercapture=()=>{drag=null;};
    }
    $('#actorFields').append(group);
  }
  $('#swapActors').onchange=e=>apply({...settings(),swapActors:e.target.checked});
  $('#restoreActors').onclick=()=>apply({...settings(),swapActors:false,actorLayout:Object.fromEntries(actors.map(actor=>[actor,actorDefaults]))});

  let saved=[];
  try{
    const items=JSON.parse(localStorage.getItem(profileKey));
    if(Array.isArray(items)) saved=items.filter(item=>typeof item?.name==='string' && item.name.length<=40 && item.config).slice(0,20);
  }catch{}
  const profileSelect=$('#profileSelect'), profileStatus=$('#profileStatus');
  function listProfiles(index=0){
    profileSelect.replaceChildren(...[...presets.map(([name])=>name),...saved.map(item=>item.name)].map((name,i)=>new Option(name,String(i))));
    profileSelect.value=String(index);
  }
  listProfiles();
  $('#profileLoad').onclick=()=>{
    const index=Number(profileSelect.value);
    if(index<presets.length){
      const [name,adjustment]=presets[index]; if(apply({...settings(),...adjustment})) profileStatus.textContent=`${name} 적용`;
    }else{
      const item=saved[index-presets.length];
      if(item && apply(item.config)) profileStatus.textContent=`${item.name} 적용`;
    }
  };
  $('#profileSave').onclick=()=>{
    const name=$('#profileName').value.trim();
    if(!name || presets.some(([title])=>title===name)){profileStatus.textContent='새 프로필 이름을 입력하세요.'; return;}
    const i=saved.findIndex(item=>item.name===name), copy=saved.slice();
    if(i<0 && copy.length===20){profileStatus.textContent='프로필은 최대 20개까지 저장할 수 있습니다.'; return;}
    copy[i<0?copy.length:i]={name,config:settings()};
    try{localStorage.setItem(profileKey,JSON.stringify(copy)); saved=copy; listProfiles(presets.length+(i<0?copy.length-1:i)); profileStatus.textContent=`${name} 저장` ;}
    catch {profileStatus.textContent='브라우저에 프로필을 저장할 수 없습니다.';}
  };
  $('#exportSettings').onclick=()=>{
    const file=new Blob([JSON.stringify({work:'yahan-photo-studio',settings:portableStudioSettings(settings())},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(file), link=document.createElement('a'); link.href=url; link.download='yahan-photo-studio-settings.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000); profileStatus.textContent='카메라 장치 ID와 빈 의자 기준을 제외한 설정 파일을 저장합니다.';
  };
  $('#importSettings').onclick=()=>$('#importFile').click();
  $('#importFile').onchange=async e=>{
    const file=e.target.files[0]; e.target.value=''; if(!file) return;
    try{
      if(file.size>100000) throw new Error();
      const input=JSON.parse(await file.text());
      if(input?.work!=='yahan-photo-studio' || !input.settings) throw new Error();
      if(apply({...portableStudioSettings(input.settings),cam:settings().cam})) profileStatus.textContent='설정을 불러왔습니다. 현재 카메라에서 의자를 다시 보정하세요.';
    }catch{profileStatus.textContent='사진관에서 내보낸 JSON 설정 파일을 선택하세요.';}
  };

  function record(message){
    const log=$('#eventLog'), li=document.createElement('li'); li.textContent=`${new Date().toLocaleTimeString('ko-KR')} · ${message}`;
    log.prepend(li); while(log.children.length>16) log.lastElementChild.remove();
  }
  function refresh(){
    const cfg=settings(); $('#swapActors').checked=cfg.swapActors;
    for(const actor of actors) for(const [key,input] of Object.entries(inputs[actor])) input.value=Number(cfg.actorLayout[actor][key].toFixed(1));
    const signature=JSON.stringify([cfg.dmin,cfg.dmax,cfg.lead,cfg.beat,cfg.show]);
    if(signature!==lastSchedule){
      resetSound();
      lastSchedule=signature; clock.schedule=previewSchedule(cfg);
      clock.position=Math.min(clock.position,clock.schedule.total); seek.max=String(clock.schedule.total);
      controls.replaceChildren(...clock.schedule.ranges.map(part=>{
        const button=document.createElement('button'); button.textContent=part.label; button.dataset.phase=part.key;
        button.onclick=()=>{setEditing(false); jump(part.start);}; return button;
      }));
      $('#timingTotal').textContent=`미리보기 약 ${format(clock.schedule.total)} · 실제 퇴장 대기는 빈 의자 확인까지 이어집니다.`;
    }
    lastUI=-Infinity; show();
  }
  refresh();
  return {record,refresh,stop,
    prepareSound,
    startDemo(){ if(clock.state==='idle' || clock.state==='finished') play(true); },
    frameForDemo(at){
      if(clock.state==='idle') return null;
      if(at-lastDraw>=(clock.state==='playing'?15:110)) show(at);
      return canvas;
    },
  };
}
