import {actorForView,actorFrame,actors,clamp,figureGeometry,heartbeatMs,normalizeSettings,now,snapshotKey,validSnapshot,visiblePhase} from './core.mjs';
import {normalizeTiming} from './timeline.mjs';
import {mediaError} from './media-check.mjs';

function videoElement(clip, report) {
  const video = document.createElement('video');
  video.className = 'projected-media';
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.addEventListener('error', () => report(`${clip.url.split('/').at(-1)} · ${mediaError(video)}`));
  video.src = clip.url;
  return video;
}

class Figure {
  constructor(actor, media, report) {
    this.actor = actor;
    this.report = report;
    this.root = document.createElement('div');
    this.root.className = 'figure';
    this.root.dataset.actor=actor;
    this.stills = new Map();
    this.anchors = new Map();
    const addImage = src => {
      const element = new Image();
      element.className = 'projected-media';
      element.src=src;
      this.root.append(element);
      return element;
    };
    if(media.finalMotion){
      for(const [pose,src] of Object.entries(media.anchors[actor])){
        const image=addImage(src);
        this.anchors.set(pose,image);
        this.stills.set(pose,image);
      }
    }else{
      for(const pose of ['covered',actor==='mongdal'?'scroll_lowered':'gaze',actor==='mongdal'?'lean_with_scroll':'lean']){
        const name=`${actor}_${pose}`;
        this.stills.set(name,addImage(`assets/stills/${name}.png`));
      }
      for(const pose of ['covered','gaze','lean'])this.anchors.set(pose,addImage(`assets/anchors/${actor}_${pose}.png`));
    }
    this.clips=media.clips[actor];
    this.videos = new Map();
    this.playErrors = new Set();
    for (const [kind, clip] of Object.entries(media.clips[actor])) {
      const video = videoElement(clip, report);
      this.videos.set(kind, video);
      this.root.append(video);
    }
  }

  position(layout, view, width, height) {
    const {x,y,size}=figureGeometry(layout,view,width,height);
    this.maxOpacity=layout.opacity/100;
    Object.assign(this.root.style, {left: `${x}px`, top: `${y}px`, width: `${size}px`, height: `${size}px`,
      filter: `brightness(${layout.brightness}%)`});
  }

  hide() {
    this.root.style.opacity = '0';
    this.active?.pause?.();
    this.active?.classList.remove('shown');
    this.active=null;
    this.underlay?.classList.remove('shown');
    this.underlay=null;
    this.progress = null;
    this.kind='black';
  }

  show(frame, useStills, session, wallTime) {
    if (frame.alpha <= 0) { this.hide(); return; }
    if (this.session !== session) {
      this.active?.pause?.();
      this.active?.classList.remove('shown');
      this.active=null;
      this.progress=null;
      this.session=session;
    }
    const video=useStills||frame.breathLevel===0?null:this.videos.get(frame.kind);
    const still = this.stills.get(useStills && frame.elapsed >= 0 ? frame.end ?? frame.still : frame.still);
    const anchor = this.anchors.get(frame.anchor);
    const fallback = !useStills && anchor?.complete && anchor.naturalWidth ? anchor : still;
    let surface = fallback;
    let progressing = false;
    const requested=Boolean(frame.kind&&frame.elapsed>=0&&!useStills&&frame.breathLevel!==0);
    this.kind=useStills?'still':requested?'fallback':'hold';
    if (video && !video.error && !this.playErrors.has(video) && frame.elapsed >= 0) {
      const duration = video.duration;
      const start=()=>{
        if(!this.starting&&video.paused){
          const play=video.play().catch(error=>{
            if(error.name!=='AbortError'){
              this.playErrors.add(video);
              this.report(`${this.actor} · ${frame.kind} 재생 시작 실패 · ${error.message}`);
            }
          }).finally(()=>{if(this.starting===play)this.starting=null;});
          this.starting=play;
        }
      };
      if (Number.isFinite(duration) && duration > 0) {
        const rate = frame.rate ?? 1;
        const t = frame.elapsed * rate / 1000;
        const last = Math.max(0,duration-1/(2*this.clips[frame.kind].frameRate));
        const desired = frame.loop ? t % duration : Math.min(t, last);
        const holding = frame.hold || frame.frozen || (!frame.loop && t >= last);
        const delta = Math.abs(video.currentTime - desired);
        const drift = frame.loop ? Math.min(delta, Math.abs(duration - delta)) : delta;
        video.loop = Boolean(frame.loop);
        video.playbackRate = rate;
        const tolerance = holding ? .025 : this.active===video ? .30 : .12;
        if (!video.seeking && drift > tolerance) video.currentTime = desired;
        if (holding&&video.readyState>=2)video.pause();
        else if(!holding||video.readyState<2)start();
        if (video.readyState>=2&&!video.seeking&&drift<=tolerance) {
          surface=video;
          this.kind=holding?'video-held':'video';
        } else if(this.active===video&&video.readyState>=2)surface=video;
        progressing = !holding;
      }else {start();progressing=true;}
    }
    if (video && surface !== video && this.active?.tagName==='VIDEO') {
      this.active.pause();
      surface=this.active.error?fallback:this.active;
    }
    if (progressing && !document.hidden) {
      if (this.progress?.video!==video || Math.abs(video.currentTime-this.progress.time)>.014) {
        this.progress={video,time:video.currentTime,changed:wallTime};
      } else if (wallTime-this.progress.changed>2400) {
        this.report(`${this.actor} · ${frame.kind} 영상 프레임 정지`);
        this.kind='fallback';
      }
    } else this.progress=null;
    if (surface !== this.active) {
      if (this.active) {
        this.active.classList.remove('shown');
        if (this.active !== video) this.active.pause?.();
      }
      this.active = surface;
      this.active?.classList.add('shown');
    }
    const mixing=video&&surface===video&&frame.breathLevel<1&&anchor?.naturalWidth;
    const underlay=mixing?anchor:null;
    if(this.underlay!==underlay){
      if(this.underlay!==this.active)this.underlay?.classList.remove('shown');
      this.underlay=underlay;
    }
    this.underlay?.classList.add('shown');
    if(surface)surface.style.opacity=mixing?String(frame.breathLevel):'1';
    this.root.style.opacity=String(clamp(frame.alpha*(this.maxOpacity??1),0,1));
  }

  asset() {
    if(this.root.style.opacity==='0')return {name:'–',kind:'black'};
    return {name:(this.active?.currentSrc||this.active?.src)?.split('/').at(-1)||'–',kind:this.kind};
  }
}

export function runProjection(view,media,channel,{root=document.querySelector('#projection'),monitor=false,onStatus,readPresentation}={}) {
  const id = crypto.randomUUID();
  let snapshot,settings=normalizeSettings(),timing=normalizeTiming(),viewKey,currentView=view,status;
  const errors = new Set();
  const report = message => errors.add(message);
  const figures = Object.fromEntries(actors.map(actor => [actor, new Figure(actor, media, report)]));
  root.append(...Object.values(figures).map(figure => figure.root));
  const presence = () => {
    if (!monitor) channel.postMessage({type:'projector',id,view,at:now(),errors:[...errors],aspect:root.clientWidth/root.clientHeight,
      fallback:actors.some(actor=>['fallback','still'].includes(figures[actor].asset().kind))});
  };
  let previous='';
  function notifyStatus(wallTime,time,state,simulation){
    if(!onStatus||wallTime-(status??0)<100)return;
    status=wallTime;
    const value={assets:actors.map(actor=>figures[actor].asset()),errors:[...errors],simulation,
      elapsed:state&&state.phase!=='idle'?Math.max(0,time-state.since):null};
    const key=JSON.stringify({...value,elapsed:value.elapsed===null?null:Math.floor(value.elapsed/100)});
    if(key!==previous){previous=key;onStatus(value);}
  }
  const update = message => {
    if (!validSnapshot(message, now()) || (snapshot && message.at < snapshot.at)) return;
    snapshot = message;
    timing=normalizeTiming(message.timing??message.settings?.timing);
    if (message.revision !== viewKey) {
      viewKey = message.revision;
      settings = normalizeSettings(message.settings);
      place();
    }
    renderFrame();
  };
  function place() {
    for (const actor of actors) {
      const layout=settings.layout[currentView][actor];
      const position=currentView==='dual'&&settings.swap?{...layout,x:100-layout.x}:layout;
      figures[actor].position(position,currentView,root.clientWidth,root.clientHeight);
    }
  }
  const readStored = () => {
    try { update(JSON.parse(localStorage.getItem(snapshotKey))); } catch { /* Keep black until a live controller responds. */ }
  };
  channel.addEventListener('message', ({data}) => {
    if (data?.type === 'clear-projector-errors') {
      errors.clear();
      for (const figure of Object.values(figures)) {
        figure.playErrors.clear();
        for (const video of figure.videos.values()) if (video.error) video.load();
      }
      presence();
    } else update(data);
  });
  addEventListener('storage', event => { if (event.key === snapshotKey) readStored(); });
  const resize = new ResizeObserver(place);
  resize.observe(root);
  if (!monitor) addEventListener('pagehide', () => channel.postMessage({type: 'projector-close', id}));
  if (!monitor) addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.key.toLowerCase() === 'b') {
      snapshot = null;
      for (const figure of Object.values(figures)) figure.hide();
      channel.postMessage({type: 'blackout'});
    }
    if (event.key.toLowerCase() === 'f' && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
  });
  function renderFrame() {
    const time = now();
    const presentation=readPresentation?.();
    const wantedView=presentation?.view??view;
    if(wantedView!==currentView){currentView=wantedView;place();}
    const live=validSnapshot(snapshot,time)&&!snapshot.blackout&&(snapshot.preview||media.complete);
    const simulated=presentation?.playback;
    const state=simulated?.state??snapshot?.state;
    const guide=presentation?.guide&&!simulated&&(!live||!visiblePhase(state?.phase)&&state?.phase!=='exiting');
    const targets=actorForView(currentView,settings.swap);
    for (const actor of actors) {
      const figure = figures[actor];
      if(guide&&targets.includes(actor)){
        const pose=media.finalMotion?{still:'front',anchor:'front'}:
          {still:actor==='mongdal'?'mongdal_scroll_lowered':'songaksi_gaze',anchor:'gaze'};
        figure.show({...pose,alpha:1},false,'layout',time);
      }else if((live||simulated)&&state&&targets.includes(actor)){
        const frame=actorFrame(actor,state,simulated?.time??time,media,simulated?presentation.timing:timing);
        figure.show({...frame,frozen:simulated?.paused},!simulated&&snapshot.preview,state.session,time);
      }
      else figure.hide();
    }
    notifyStatus(time,simulated?.time??time,state,Boolean(simulated));
  }
  const render = () => {
    renderFrame();
    requestAnimationFrame(render);
  };
  const watchdog = () => {
    if (!monitor&&!validSnapshot(snapshot, now())) for (const figure of Object.values(figures)) figure.hide();
  };
  readStored();
  place();
  presence();
  setInterval(presence, 1000);
  setInterval(watchdog, heartbeatMs);
  requestAnimationFrame(render);
  return {update,refresh:renderFrame};
}
