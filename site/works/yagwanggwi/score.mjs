import { DEFAULT_CLAP_INTERVAL } from './clap.mjs?v=count-down-v3';

export const STATES = Object.freeze({
  COUNTING: 'COUNTING', INTERRUPTED: 'INTERRUPTED', ANNOYED: 'ANNOYED',
  RESUMING: 'RESUMING', BANISHED: 'BANISHED', RECOVERING: 'RECOVERING', RESET: 'RESET',
});
export const NUMBERS = Object.freeze(['하나', '둘', '셋', '넷', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열하나', '열둘']);
export const REACTIONS = Object.freeze([
  ['startled', '히이익!'], ['stop', '그만……'], ['again', '아, 또……'], ['counting', '세고 있잖아……'],
]);
export const MUTTER = '어디까지 셌더라……';
export const FAREWELL = '……다음에 다시 오마.';
export const COUNT_GRACE_MS = 86;

export const rules = Object.freeze({
  countMs: [2000, 3000, 2500],
  maxEyes: [3, NUMBERS.length, 8],
  resumeMs: [1500, 5000, 2200],
  closeEyes: [1, 4, 1],
  minClaps: [2, 12, 3],
  minAppearances: [2, 36, 3],
  recoveryMs: [8000, 12000, 10000],
  idleResetMs: [20000, 180000, 60000],
});

export function thresholds(values = {}) {
  return Object.fromEntries(Object.entries(rules).map(([key, [min, max, fallback]]) => {
    const value = values[key] === '' ? NaN : Number(values[key]);
    return [key, Number.isFinite(value) ? Math.round(Math.max(min, Math.min(max, value))) : fallback];
  }));
}

export class Score {
  constructor(emit) {
    this.emit = emit;
    this.settings = thresholds();
    this.total = 0;
    this.validTotal = 0;
    this.lastClap = -Infinity;
    this.reset(0);
  }

  configure(values) {
    this.settings = thresholds(values);
    this.eyes = Math.min(this.eyes, this.settings.maxEyes);
  }

  enter(state, now, delay) {
    this.state = state;
    this.entered = now;
    this.next = now + delay;
  }

  reset(now) {
    this.count = this.eyes = this.appearances = this.peak = this.valid = this.claps = 0;
    this.lastAction = -Infinity;
    this.muttered = false;
    this.farewell = false;
    this.banishedAt = null;
    this.wakeAt = null;
    this.enter(STATES.COUNTING, now, this.settings.countMs);
    this.emit('reset');
  }

  busyEnding() {
    return this.state === STATES.BANISHED || this.state === STATES.RECOVERING || this.state === STATES.RESET;
  }

  interrupt(now, interval = DEFAULT_CLAP_INTERVAL) {
    if (now - this.lastClap < interval || this.busyEnding()) return false;
    this.lastClap = this.lastAction = now;
    this.total++;
    this.claps++;
    this.muttered = false;
    if (this.eyes > 0) {
      this.eyes = Math.max(0, this.eyes - this.settings.closeEyes);
      this.valid++;
      this.validTotal++;
    }
    const requiredPeak = Math.min(3, this.settings.minAppearances);
    if (!this.eyes && this.peak >= requiredPeak &&
        this.appearances >= this.settings.minAppearances && this.valid >= this.settings.minClaps) {
      this.banish(now);
    } else {
      this.enter(STATES.INTERRUPTED, now, 120);
      this.emit('interruption', REACTIONS[(this.claps - 1) % REACTIONS.length][0]);
    }
    return true;
  }

  banish(now) {
    if (this.busyEnding()) return false;
    this.eyes = 0;
    this.banishedAt = now;
    this.wakeAt = now + this.settings.recoveryMs;
    this.farewell = false;
    this.enter(STATES.BANISHED, now, 2700);
    this.emit('banished');
    return true;
  }

  countOnce(now) {
    if (this.busyEnding()) return false;
    const { maxEyes, countMs } = this.settings;
    if (this.eyes < maxEyes) {
      this.eyes++;
      this.appearances++;
      this.peak = Math.max(this.peak, this.eyes);
      this.count = this.eyes;
    } else {
      // At capacity the ghost quietly recounts the same holes.
      this.count = this.count % maxEyes + 1;
    }
    this.enter(STATES.COUNTING, now, countMs);
    this.emit('count', this.count, this.eyes);
    return true;
  }

  step(now) {
    if (this.state === STATES.COUNTING && this.valid && now - this.lastAction >= this.settings.idleResetMs) {
      this.eyes = 0;
      this.enter(STATES.RESET, now, 1100);
      this.emit('settle');
      return;
    }
    if (this.state === STATES.ANNOYED && this.claps === 1 && !this.muttered &&
        now - this.lastClap >= 760 && now < this.next) {
      this.muttered = true;
      this.emit('mutter');
    }
    if (this.state === STATES.BANISHED && !this.farewell && now - this.banishedAt >= 630 && now < this.next) {
      this.farewell = true;
      this.emit('farewell');
    }

    // The microphone validates a short transient before posting it. Give that input
    // priority at the count boundary so it cannot briefly open a new eye.
    const countDue = this.state === STATES.COUNTING || this.state === STATES.RESUMING;
    if (now < this.next + (countDue ? COUNT_GRACE_MS : 0)) return;
    switch (this.state) {
      case STATES.COUNTING:
      case STATES.RESUMING:
        this.countOnce(now);
        break;
      case STATES.INTERRUPTED:
        this.enter(STATES.ANNOYED, now, Math.max(0, this.lastClap + this.settings.resumeMs - 175 - now));
        break;
      case STATES.ANNOYED:
        this.enter(STATES.RESUMING, now, Math.max(0, this.lastClap + this.settings.resumeMs - COUNT_GRACE_MS - now));
        break;
      case STATES.BANISHED:
        this.enter(STATES.RECOVERING, now, Math.max(0, this.wakeAt - 950 - now));
        break;
      case STATES.RECOVERING:
        this.enter(STATES.RESET, now, Math.max(0, this.wakeAt - now));
        break;
      case STATES.RESET:
        this.reset(now);
        break;
    }
  }

  view(now) {
    return {
      state: this.state, count: this.count, eyes: this.eyes,
      total: this.total, validTotal: this.validTotal, valid: this.valid, appearances: this.appearances, peak: this.peak,
      hitAge: now - this.lastClap, age: Math.max(0, now - this.entered),
      phaseSpan: this.next - this.entered,
      banishAge: this.banishedAt === null ? 0 : Math.max(0, now - this.banishedAt),
    };
  }
}
