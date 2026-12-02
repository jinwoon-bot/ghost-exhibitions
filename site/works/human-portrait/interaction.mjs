const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const mix = (a, b, f) => a + (b - a) * f;
const smooth = v => { const t = clamp(v); return t*t*(3-2*t); };

export const defaults = {
  confirm: 600, loss: 3000, frontal: 1100, magnifyAfter: 450, gazeAfter: 650,
  dwell: 5000, memoryDelay: 2000, history: 5500, exitRepeats: 1, restore: 1300,
  far: .06, near: .28, maxZoom: 1.35, zoomSmooth: 480, baseSize: 1, offsetX: 0, offsetY: 0,
  scanWidth: .78, scanSpeed: 1, scanHold: 1200,
  verticalGain: 1, gazeLag: 100, leftX: 0, leftY: 0, rightX: 0, rightY: 0,
  rollGain: 1, maxRoll: 8,
};

function read(history, at) {
  const index = history.findIndex(sample => sample.at >= at);
  if (index === 0) return history[0];
  if (index < 0) return history.at(-1);
  const a = history[index - 1], b = history[index];
  const f = clamp((at - a.at) / Math.max(1, b.at - a.at));
  return {x:mix(a.x,b.x,f), y:mix(a.y,b.y,f),
    roll:Number.isFinite(a.roll) && Number.isFinite(b.roll) ? mix(a.roll,b.roll,f) : null,
    yaw:Number.isFinite(a.yaw) && Number.isFinite(b.yaw) ? mix(a.yaw,b.yaw,f) : null};
}

export class Interaction {
  constructor() { this.reset(); }
  reset() {
    this.state = 'S0';
    this.idleAt = null;
    this.exitAt = null;
    this.candidateAt = null;
    this.appeared = null;
    this.lastSeen = -Infinity;
    this.lastRecord = -Infinity;
    this.history = [];
    this.angles = [];
    this.zoom = 1; this.x = 0; this.y = 0; this.roll = 0; this.yaw = 0;
  }

  step(now, elapsed, input, settings) {
    const cfg = settings;
    const dt = clamp(elapsed, 0, .1);
    const active = input && now - input.at < 720;
    if (active) {
      if (now - this.lastSeen > 720) this.candidateAt = now;
      this.lastSeen = Math.max(this.lastSeen, input.at);
      this.observation = input;
      if (this.appeared === null && now - this.candidateAt >= cfg.confirm) {
        this.appeared = now;
        this.history = []; this.angles = [];
      }
    }

    let zoom = 1, x = 0, y = 0, yaw = 0, roll = 0, memory = '대기';
    let proximity = 0;
    if (this.appeared !== null && now - this.lastSeen > cfg.loss) {
      const end = this.angles.at(-1)?.at;
      this.exit = end === undefined ? [] : this.angles.filter(point => end - point.at <= Math.min(2100, cfg.history));
      const motion = this.exit.some(point => Math.abs(point.roll ?? 0) > 1.3 || Math.abs(point.yaw ?? 0) > .09);
      if (!motion || !cfg.memory || this.exit.length < 2) this.exit = [];
      this.exitAt = now;
      this.exitZoom = this.zoom;
      this.appeared = null;
      this.idleAt = null;
    }
    if (this.appeared !== null) {
      const age = now - this.appeared;
      const sample = this.observation;
      proximity = clamp((sample.size - cfg.far) / Math.max(.015, cfg.near - cfg.far));
      if (active && now - this.lastRecord >= 40) {
        this.history.push({...sample,at:now});
        const cutoff = now - Math.max(cfg.history, cfg.gazeLag + 500, cfg.memoryDelay + 500);
        while (this.history.length > 1 && this.history[1].at < cutoff) this.history.shift();
        if (cfg.memory && age >= cfg.dwell) {
          // Keep confidence gaps in the trace so unsupported poses are not replayed.
          this.angles.push({...sample,at:now});
          while (this.angles.length > 1 && this.angles[1].at < now - cfg.history) this.angles.shift();
        }
        this.lastRecord = now;
      }
      const facing = smooth(age / cfg.frontal);
      this.state = 'S1';
      if (age >= cfg.magnifyAfter) {
        this.state = 'S2';
        zoom = 1 + (cfg.maxZoom - 1) * smooth(proximity) * facing;
      }
      if (age >= cfg.gazeAfter && cfg.trackEyes) {
        this.state = 'S3';
        const gaze = read(this.history, now - cfg.gazeLag) ?? sample;
        x = clamp((gaze.x - .5) * 2 * cfg.gazeGain, -1, 1) * facing;
        y = clamp((gaze.y - cfg.centerY) * 2 * cfg.verticalGain, -1, 1) * facing;
      }
      if (cfg.memory && age >= cfg.dwell) {
        this.state = 'S4';
        const point = this.angles.length && now - this.angles[0].at >= cfg.memoryDelay
          ? read(this.angles, now - cfg.memoryDelay) : null;
        const hasPose = active && (Number.isFinite(sample.roll) || Number.isFinite(sample.yaw));
        if (hasPose && point) {
          roll = clamp((point.roll ?? 0) * cfg.rollGain, -cfg.maxRoll, cfg.maxRoll);
          yaw = (point.yaw ?? 0) * cfg.scanWidth * .45;
        }
        memory = hasPose ? point ? '기록 · 지연 복제' : '기록 중' : '고개 각도 미확인';
      }
    } else if (this.exitAt != null) {
      const age = now - this.exitAt;
      const time = this.exit.length ? this.exit.at(-1).at - this.exit[0].at : 0;
      const replay = time * cfg.exitRepeats;
      if (time > 0 && age < replay) {
        this.state = 'S5'; zoom = this.exitZoom; memory = '퇴장 동작 재생';
        const point = read(this.exit, this.exit[0].at + age % time);
        roll = clamp((point.roll ?? 0) * cfg.rollGain, -cfg.maxRoll, cfg.maxRoll);
        yaw = (point.yaw ?? 0) * cfg.scanWidth * .45;
      } else if (age < replay + cfg.restore) {
        this.state = 'S6';
      } else {
        this.exitAt = null;
      }
    }
    if (this.appeared === null && this.exitAt == null) {
      this.state = 'S0';
      this.idleAt ??= now;
      const t = (now - this.idleAt) * cfg.scanSpeed;
      const cycle = 2000 + 4300 + cfg.scanHold;
      const part = t % cycle;
      const turn = (Math.floor(t / cycle) % 2 ? 1 : -1);
      yaw = turn * cfg.scanWidth * smooth((part - 2000) / 2050) * (1 - smooth((part - 4050 - cfg.scanHold) / 2150));
    }
    const soften = (a,b,ms) => mix(a,b,1-Math.exp(-dt*1000/Math.max(1,ms)));
    this.zoom = soften(this.zoom, zoom, this.state === 'S6' ? cfg.restore / 3.6 : cfg.zoomSmooth);
    this.x = soften(this.x, x, cfg.gazeSmooth / 3);
    this.y = soften(this.y, y, cfg.gazeSmooth / 3);
    this.roll = soften(this.roll, roll, 250);
    this.yaw = soften(this.yaw, yaw, this.state === 'S1' ? cfg.frontal / 4 : 130);
    return {state:this.state,zoom:this.zoom,x:this.x,y:this.y,roll:this.roll,yaw:this.yaw,proximity,memory,present:active};
  }
}
