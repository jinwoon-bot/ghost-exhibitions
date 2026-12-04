export const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
export function approach(current, target, seconds, timeConstant) {
  return current + (target - current) * (1 - Math.exp(-seconds / timeConstant));
}
export function smooth(lo, hi, n) {
  const x = clamp((n - lo) / (hi - lo));
  return x * x * (3 - 2 * x);
}

export const COPY = [
  { at: .04, span: .12, text: '접수 번호  04–017' },
  { at: .20, span: .12, text: '마지막 목격  방금 전' },
  { at: .36, span: .12, text: '실종 장소  현재 전시장' },
  { at: .51, span: .12, text: '확인 상태  소재 불명' },
  { at: .69, span: .23, text: '본인은 아직 실종 사실을 모릅니다.' },
];

export const timing = {
  lead: { value: 5, min: 2, max: 12 },
  ident: { value: 4, min: 3.7, max: 9 },
  notice: { value: 6, min: 4.5, max: 12 },
};
export const FINALE = { intrusion: 2, cooldown: 1.18 };
export const PHOTO_DELAY = 1;
export const NOTICE_READ_HOLD = 3;
export const POWER_OFF_SIGNAL = 1.95;

export class Proximity {
  constructor() {
    this.filtered = 0;
    this.raw = 0;
    this.lastSeen = -Infinity;
    this.lastAnalysis = -Infinity;
  }

  feed(now, sample) {
    this.lastAnalysis = now;
    if (sample) {
      this.raw = sample.score;
      this.lastSeen = now;
    }
  }

  present(now) {
    // Keep a larger margin when analysis pauses than when frames confirm an empty room.
    return now - this.lastSeen < (now - this.lastAnalysis > 420 ? 1500 : 640);
  }

  update(now, dt, far, near, override = null) {
    const target = override ?? (this.present(now) ? clamp((this.raw - far) / (near - far)) : 0);
    this.filtered = approach(this.filtered, target, dt, target > this.filtered ? .20 : .47);
    if (this.filtered < .002) this.filtered = 0;
    return this.filtered;
  }
}

export class Episode {
  constructor({ musicBox = false } = {}) { this.musicBox = musicBox; this.reset(); }

  reset(armed = true) {
    this.phase = 'normal';
    this.age = 0;
    this.leaveTime = 0;
    this.armTime = 0;
    this.armed = armed;
    this.durations = {};
  }

  update(dt, intensity, present, settings = {}, manual = false, observed = true, cameraPerson = null) {
    this.age += dt;
    const threshold = settings.sensitivity ?? .34;
    if (this.phase === 'normal') {
      const clear = observed && (cameraPerson === null ? !present || intensity < Math.min(.15, threshold * .5) : !present);
      this.leaveTime = clear ? this.leaveTime + dt : 0;
      if (this.leaveTime >= 1) this.armed = true;
      this.armTime = this.armed && observed && present && intensity >= threshold ? this.armTime + dt : 0;
      if (manual || (cameraPerson === null ? this.armTime >= .18 : this.armed && observed && cameraPerson)) {
        this.begin(settings, !manual && cameraPerson !== null);
      }
      return;
    }

    const next = {
      lead: 'intrusion', intrusion: 'ident', ident: 'notice',
      notice: this.musicBox ? 'poweroff' : 'cooldown', poweroff: 'cooldown',
    };
    if (this.age < this.durations[this.phase]) return;
    if (this.phase === 'cooldown') {
      this.reset(false);
      return 'cycle-complete';
    }
    this.age = Math.min(.04, this.age - this.durations[this.phase]);
    this.phase = next[this.phase];
  }

  begin(settings, camera = false) {
    this.armed = false;
    this.age = 0;
    this.phase = 'lead';
    const durations = Object.fromEntries(Object.entries(timing).map(([name, rule]) => [name, settings[name] ?? rule.value]));
    this.durations = {
      ...durations, lead: camera ? 3 - FINALE.intrusion : durations.lead, intrusion: FINALE.intrusion,
      ident: this.musicBox ? 3 : durations.ident,
      notice: durations.notice + (this.musicBox ? NOTICE_READ_HOLD : 0),
      cooldown: FINALE.cooldown, poweroff: POWER_OFF_SIGNAL + 1.25,
    };
  }
}
