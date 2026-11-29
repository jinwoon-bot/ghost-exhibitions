import {actorForView, actorFrame, actors, clipKinds, clamp, heartbeatMs, normalizeSettings, now, snapshotKey, validSnapshot} from './core.mjs';

function videoElement(clip, report) {
  const video = document.createElement('video');
  video.className = 'projected-media';
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.addEventListener('error', () => report(`${clip.url.split('/').at(-1)} · ${video.error?.message || '재생 오류'}`));
  video.src = clip.url;
  return video;
}

class Figure {
  constructor(actor, media, report) {
    this.actor = actor;
    this.report = report;
    this.root = document.createElement('div');
    this.root.className = 'figure';
    this.stills = new Map();
    for (const still of ['covered', actor === 'mongdal' ? 'scroll_lowered' : 'gaze', actor === 'mongdal' ? 'lean_with_scroll' : 'lean']) {
      const element = new Image();
      element.className = 'projected-media';
      element.src = `assets/stills/${actor}_${still}.png`;
      this.stills.set(`${actor}_${still}`, element);
      this.root.append(element);
    }
    this.anchors = new Map();
    for (const pose of ['covered','gaze','lean']) {
      const element = new Image();
      element.className='projected-media';
      element.src=`assets/anchors/${actor}_${pose}.png`;
      this.anchors.set(pose,element);
      this.root.append(element);
    }
    this.videos = new Map();
    for (const [kind, clip] of Object.entries(media.clips[actor])) {
      const video = videoElement(clip, report);
      this.videos.set(kind, video);
      this.root.append(video);
    }
  }

  position(layout, view, width, height) {
    const x = width * layout.x / 100;
    const y = height * layout.y / 100;
    const size = Math.min(height * layout.scale / 100, width * (view === 'dual' ? .56 : 1),
      2 * Math.min(x, width - x, y, height - y));
    Object.assign(this.root.style, {left: `${x}px`, top: `${y}px`, width: `${size}px`, height: `${size}px`,
      filter: `brightness(${layout.brightness}%)`});
  }

  hide() {
    this.root.style.opacity = '0';
    this.active?.pause?.();
    this.active?.classList.remove('shown');
    this.active=null;
    this.progress = null;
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
    const video = useStills ? null : this.videos.get(frame.kind);
    const still = this.stills.get(useStills && frame.elapsed >= 0 ? frame.end ?? frame.still : frame.still);
    const anchor = this.anchors.get(frame.anchor);
    const fallback = !useStills && anchor?.complete && anchor.naturalWidth ? anchor : still;
    let surface = fallback;
    let progressing = false;
    if (video && !video.error && frame.elapsed >= 0) {
      const duration = video.duration;
      if (Number.isFinite(duration) && duration > 0) {
        const rate = frame.rate ?? 1;
        const t = frame.elapsed * rate / 1000;
        const last = Math.max(0, duration - 1/48);
        const desired = frame.loop ? t % duration : Math.min(t, last);
        const holding = frame.hold || (!frame.loop && t >= last);
        const delta = Math.abs(video.currentTime - desired);
        const drift = frame.loop ? Math.min(delta, Math.abs(duration - delta)) : delta;
        video.loop = Boolean(frame.loop);
        video.playbackRate = rate;
        const tolerance = holding ? .025 : this.active===video ? .30 : .12;
        if (!video.seeking && drift > tolerance) video.currentTime = desired;
        if (holding) video.pause();
        else if (video.paused && !this.starting) {
          this.starting = video.play().catch(error => {
            if (error.name !== 'AbortError') this.report(`${this.actor} · ${error.message}`);
          }).finally(() => { this.starting = null; });
        }
        if (video.readyState >= 2 && !video.seeking && drift <= tolerance) surface = video;
        else if (this.active===video) surface = video;
        progressing = !holding;
      }
    }
    if (video?.error && !useStills) {
      this.hide();
      return;
    }
    if (video && surface !== video && this.active?.tagName==='VIDEO') {
      this.active.pause();
      surface = this.active;
    }
    if (progressing && !document.hidden) {
      if (this.progress?.video!==video || Math.abs(video.currentTime-this.progress.time)>.014) {
        this.progress={video,time:video.currentTime,changed:wallTime};
      } else if (wallTime-this.progress.changed>1900) this.report(`${this.actor} · ${frame.kind} 영상 정지`);
    } else this.progress=null;
    if (surface !== this.active) {
      if (this.active) {
        this.active.classList.remove('shown');
        if (this.active !== video) this.active.pause?.();
      }
      this.active = surface;
      this.active?.classList.add('shown');
    }
    this.root.style.opacity = String(clamp(frame.alpha, 0, 1));
  }

  asset() {
    if (this.root.style.opacity==='0') return '–';
    return (this.active?.currentSrc||this.active?.src)?.split('/').at(-1) || '–';
  }
}

export function runProjection(view, media, channel, {root=document.querySelector('#projection'), monitor=false, onStatus}={}) {
  const id = crypto.randomUUID();
  let snapshot, settings = normalizeSettings(), viewKey;
  const errors = new Set();
  const report = message => errors.add(message);
  const figures = Object.fromEntries(actors.map(actor => [actor, new Figure(actor, media, report)]));
  root.append(...Object.values(figures).map(figure => figure.root));
  const presence = () => {
    if (!monitor) channel.postMessage({type: 'projector', id, view, at: now(), errors: [...errors]});
    onStatus?.({assets:actors.map(actor=>figures[actor].asset()),errors:[...errors]});
  };
  const update = message => {
    if (!validSnapshot(message, now()) || (snapshot && message.at < snapshot.at)) return;
    snapshot = message;
    if (message.revision !== viewKey) {
      viewKey = message.revision;
      settings = normalizeSettings(message.settings);
      place();
    }
    renderFrame();
  };
  function place() {
    for (const actor of actors) {
      const layout = settings.layout[view][actor];
      const position = view === 'dual' && settings.swap ? {...layout, x: 100 - layout.x} : layout;
      figures[actor].position(position, view, root.clientWidth, root.clientHeight);
    }
  }
  const readStored = () => {
    try { update(JSON.parse(localStorage.getItem(snapshotKey))); } catch { /* Keep black until a live controller responds. */ }
  };
  channel.addEventListener('message', ({data}) => {
    if (data?.type === 'clear-projector-errors') {
      errors.clear();
      for (const figure of Object.values(figures)) {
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
    const visible = validSnapshot(snapshot, time) && !snapshot.blackout && (snapshot.preview || media.complete);
    const targets = actorForView(view, settings.swap);
    for (const actor of actors) {
      const figure = figures[actor];
      if (visible && targets.includes(actor)) figure.show(actorFrame(actor, snapshot.state, time, media), snapshot.preview,snapshot.state.session,time);
      else figure.hide();
    }
  }
  const render = () => {
    renderFrame();
    requestAnimationFrame(render);
  };
  const watchdog = () => {
    if (!validSnapshot(snapshot, now())) for (const figure of Object.values(figures)) figure.hide();
  };
  readStored();
  place();
  presence();
  setInterval(presence, 1000);
  setInterval(watchdog, heartbeatMs);
  requestAnimationFrame(render);
  return update;
}

export async function verifyMedia(media) {
  const entries = actors.flatMap(actor => clipKinds.map(kind => [`${actor}_${kind}`, media.clips[actor][kind]]));
  return Promise.all(entries.map(async ([name, clip]) => {
    if (!clip) return {name, status: 'missing'};
    const video = videoElement(clip, () => {});
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('로딩 시간 초과')), 12000);
        const done = result => { clearTimeout(timeout); result(); };
        video.addEventListener('loadeddata', () => done(resolve), {once: true});
        video.addEventListener('error', () => done(() => reject(Error(video.error?.message || '디코딩 실패'))), {once: true});
      });
      if (video.videoWidth !== video.videoHeight || Math.abs(video.duration * 1000 - clip.duration) > 150) throw Error('규격 또는 길이 불일치');
      return {name, status: 'ready', info: `${video.videoWidth}×${video.videoHeight} · ${video.duration.toFixed(2)}초`};
    } catch (error) {
      return {name, status: 'error', info: error.message};
    } finally {
      video.removeAttribute('src');
      video.load();
    }
  }));
}
