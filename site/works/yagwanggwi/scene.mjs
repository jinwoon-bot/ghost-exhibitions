import { STATES } from './score.mjs?v=count-down-v3';

const stage = { x:600, y:205, size:460 };
const sieve = { x:645, y:249, width:370, height:376 };
const clamp = (x, low=0, high=1) => Math.min(high,Math.max(low,x));
function ease(a,b,x) {
  const t = clamp((x-a)/(b-a));
  return t*t*(3-2*t);
}
const fraction = x => x-Math.floor(x);
const noise = x => fraction(Math.sin(x*67.531+.94)*43758.5453);
const url = name => new URL('./assets/'+name,import.meta.url);

async function image(name) {
  const photo = new Image();
  photo.src = url(name).href;
  await photo.decode();
  return photo;
}

function surface(width,height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function isolateSieve(photo) {
  const plate = surface(stage.size,stage.size);
  const ctx = plate.getContext('2d');
  ctx.translate(-stage.x,-stage.y);
  ctx.beginPath();
  ctx.moveTo(827,237);
  ctx.bezierCurveTo(937,236,1017,316,1022,414);
  ctx.bezierCurveTo(1030,531,955,625,851,633);
  ctx.bezierCurveTo(728,646,644,558,637,447);
  ctx.bezierCurveTo(627,338,715,246,827,237);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(photo,0,0);
  const light = ctx.createLinearGradient(682,282,982,613);
  light.addColorStop(0,'rgba(3,5,8,.07)');
  light.addColorStop(.42,'rgba(2,3,5,.16)');
  light.addColorStop(.77,'rgba(0,1,3,.43)');
  light.addColorStop(1,'rgba(0,0,0,.81)');
  ctx.fillStyle = light;
  ctx.fillRect(stage.x,stage.y,stage.size,stage.size);
  return plate;
}

function describe(box,index) {
  const [x,y,w,h] = box;
  const seed = index+1;
  const depth = .28+noise(seed+17)*.72;
  return {
    x:x+w/2-sieve.x, y:y+h/2-sieve.y, w, h, seed,
    tile:index ? Math.floor(noise(seed)*4) : 2,
    depth,
    angle:(noise(seed+8)-.5)*.36,
    light:index ? 'brightness('+(1.25+depth*.74)+')' : 'brightness(2.65)',
    delay:noise(seed+33),
    order:index ? Math.hypot((x+w/2-831)*.76,y+h/2-438)+noise(seed+57)*125 : -1,
  };
}

export class Scene {
  constructor(canvas, frame, onError) {
    this.canvas = canvas;
    this.frame = frame;
    this.ctx = canvas.getContext('2d');
    this.eyes = surface(sieve.width,sieve.height);
    this.eyeContext = this.eyes.getContext('2d');
    this.levels = [];
    this.visibleEyes = 0;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.last = 0;
    this.darkness = 0;
    this.ready = this.load().catch(error => { onError(error.message); return false; });
  }

  async load() {
    const [photo, eyeSheet, mask, response] = await Promise.all([
      image('gate-oremi.jpg'), image('eye-night.jpg'), image('weave-apertures.png'), fetch(url('weave-eyes.json')),
    ]);
    if (!response.ok) throw Error('체 구멍 마스크를 불러올 수 없습니다.');
    const boxes = await response.json();
    if (!boxes.length) throw Error('체 구멍 좌표가 비어 있습니다.');
    this.plate = isolateSieve(photo);
    this.eyeSheet = eyeSheet;
    this.mask = mask;
    this.holes = boxes.map(describe).sort((a,b)=>a.order-b.order);
    this.levels = this.holes.map(()=>0);
    return true;
  }

  resize(low) {
    const { clientWidth: w, clientHeight: h } = this.frame;
    if (!w || !h) return;
    const ratio = Math.min(window.devicePixelRatio || 1,1.5,(low ? 620 : 1050)/w);
    const width = Math.max(1,Math.round(w*ratio)), height = Math.max(1,Math.round(h*ratio));
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  draw(now, view, low, safe) {
    const dt = this.last ? Math.min(100, now-this.last) : 16;
    this.last = now;
    const ctx = this.ctx;
    const { width, height } = this.canvas;
    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,width,height);
    if (!this.holes) return;
    const scaleX = width/stage.size, scaleY = height/stage.size;
    ctx.setTransform(scaleX,0,0,scaleY,-stage.x*scaleX,-stage.y*scaleY);
    safe ||= this.reducedMotion.matches;
    const retiring = view.state === STATES.BANISHED || view.state === STATES.RECOVERING;
    const target = retiring ? .87 * ease(160, 2620, view.banishAge)
      : view.state === STATES.RESET && view.banishAge > 0 ? .87 * (1 - ease(0, view.phaseSpan, view.age))
      : view.state === STATES.RESET ? .52 * Math.sin(Math.PI * clamp(view.age / Math.max(1, view.phaseSpan))) : 0;
    this.darkness += (target - this.darkness) * (1 - Math.exp(-dt / 178));
    ctx.globalAlpha = 1 - this.darkness;
    ctx.drawImage(this.plate,stage.x,stage.y);
    ctx.globalAlpha = 1;
    this.drawEyes(ctx,view,dt,now,low,safe);
  }

  drawEyes(ctx, view, dt, now, low, safe) {
    const surf = this.eyeContext;
    surf.clearRect(0,0,sieve.width,sieve.height);
    const listening = (1 - ease(115, 460, view.hitAge)) * (safe ? .5 : 1);
    let visible = 0;
    for (const [i, hole] of this.holes.entries()) {
      const target = i < view.eyes ? 1 : 0;
      const response = target ? 150 + hole.delay * 125 : 88 + hole.delay * 38;
      this.levels[i] += (target - this.levels[i]) * (1 - Math.exp(-dt / response));
      const openness = this.levels[i];
      if (openness < .024) continue;
      visible++;
      this.eye(surf,hole,openness,now,listening,low,view.hitAge);
    }
    this.visibleEyes = visible;
    if (!visible) return;
    surf.globalCompositeOperation = 'destination-in';
    surf.drawImage(this.mask,sieve.x,sieve.y,sieve.width,sieve.height,0,0,sieve.width,sieve.height);
    surf.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1 - this.darkness;
    ctx.drawImage(this.eyes,sieve.x,sieve.y);
    ctx.globalAlpha = 1;
  }

  eye(ctx, hole, opacity, now, convergence, low, hitAge) {
    const {x,y,w,h,tile,seed,depth} = hole;
    const first = seed === 1;
    const clock = (now*.001 / (3.1+noise(seed+14)*5.4) + seed*.362) % 1;
    const blink = first && hitAge < 1450 ? 0 : (1-ease(.001,.043,Math.abs(clock-.52)))*(1-convergence);
    const opening = ease(.025,.84,opacity)*(1-blink*.92);
    const drift = 1-convergence;
    const gazeX = (first ? 9 : 0) +
      (Math.sin(now*.0011+seed*6.2)*.075 + (noise(seed+51)-.5)*.11)*w*drift;
    const gazeY = (first ? 7 : 0) + Math.sin(now*.00073+seed*3.7)*h*.073*drift;
    const sx = (tile%2)*500+48;
    const sy = (tile>1 ? 500 : 0)+130;
    const width = w*(first ? 1.55 : .94+depth*.34);
    const height = Math.min(h*(first ? 1.49 : 1.08),w*.96);
    ctx.save();
    ctx.translate(x+gazeX,y+gazeY);
    ctx.rotate(hole.angle*(1-convergence*.54));
    ctx.beginPath();
    ctx.ellipse(0, height * .11 * (1-opening), width * .52, height * .52 * opening, 0, 0, 2*Math.PI);
    ctx.clip();
    ctx.globalAlpha = ease(.023,.24,opacity)*(first ? 1 : .50+depth*.47);
    ctx.filter = low && !first ? 'brightness(1.60)' : hole.light;
    ctx.drawImage(this.eyeSheet,sx,sy,404,240,-width/2,-height/2,width,height);
    ctx.restore();
  }
}
