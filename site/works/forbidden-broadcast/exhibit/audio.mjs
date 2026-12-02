import { FINALE, PHOTO_DELAY } from './episode.mjs?v=broadcast-reboot';

const ramp = (param, now, value, seconds = .025) => param.setTargetAtTime(value, now, seconds);
const read = async url => {
  const response = await fetch(url);
  if (!response.ok) throw Error('방송 음원을 불러오지 못했습니다.');
  return response.arrayBuffer();
};

export class BroadcastAudio {
  constructor(voiceURL, announcementURL) {
    this.voiceRequest = read(voiceURL);
    this.voiceRequest.catch(() => {});
    this.announcementRequest = read(announcementURL).catch(() => null);
    this.nodes = new Set();
    this.enabled = false;
  }

  gain(parent, value = 0) {
    const node = this.context.createGain();
    node.gain.value = value;
    node.connect(parent);
    return node;
  }

  filter(type, frequency, q = .7) {
    const node = this.context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    return node;
  }

  async start(offset) {
    if (this.starting) return this.starting;
    this.context ||= new AudioContext();
    const ctx = this.context;
    this.starting = (async () => {
      await ctx.resume();
      if (ctx.state !== 'running') throw Error('운영실에서 소리 켜기를 다시 눌러 주세요.');
      if (!this.news) {
        const bytes = await this.voiceRequest;
        const voice = await ctx.decodeAudioData(bytes.slice(0));
        const announcement = await this.announcementRequest;
        this.announcement = announcement && await ctx.decodeAudioData(announcement.slice(0)).catch(() => null);
        this.build(voice, offset);
      }
      this.enabled = true;
      this.phase = null;
    })();
    try { await this.starting; }
    finally { this.starting = null; }
  }

  build(voice, offset) {
    const ctx = this.context;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 6;
    compressor.ratio.value = 14;
    compressor.attack.value = .003;
    compressor.release.value = .17;
    const ceiling = ctx.createWaveShaper();
    const edge = .78;
    ceiling.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const sample = i / 512 - 1;
      return Math.max(-edge, Math.min(edge, sample));
    });
    compressor.connect(ceiling).connect(ctx.destination);

    this.master = this.gain(compressor);
    this.music = this.gain(this.master);
    this.effects = this.gain(this.master);
    this.voice = this.gain(this.master);
    this.newsLevel = this.gain(this.voice);
    this.bed = this.gain(this.effects);
    const base = ctx.createOscillator();
    base.frequency.value = 58.6;
    base.connect(this.bed);
    base.start();
    this.room = base;
    const ticks = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const samples = ticks.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    this.noise = ticks;

    const news = ctx.createBufferSource();
    const band = this.filter('highpass', 105);
    this.newsBand = this.filter('lowpass', 5100);
    news.buffer = voice;
    news.loop = true;
    news.connect(band).connect(this.newsBand).connect(this.newsLevel);
    this.radioClock = { at: ctx.currentTime, offset: offset % voice.duration, rate: 1, duration: voice.duration };
    news.start(0, this.radioClock.offset);
    this.news = news;
  }

  time() {
    if (!this.radioClock) return null;
    const { at, offset, rate, duration } = this.radioClock;
    return (offset + (this.context.currentTime - at) * rate) % duration;
  }

  setRate(rate, now) {
    if (this.radioClock.rate === rate) return;
    this.radioClock.offset = this.time();
    this.radioClock.at = now;
    this.radioClock.rate = rate;
    this.news.playbackRate.setValueAtTime(rate, now);
  }

  track(source, length, start, ...parts) {
    const entry = { source, parts };
    this.nodes.add(entry);
    source.onended = () => {
      source.disconnect();
      for (const part of parts) part.disconnect();
      this.nodes.delete(entry);
    };
    source.start(start);
    source.stop(start + length);
  }

  cancelCues() {
    for (const { source, parts } of this.nodes) {
      try { source.stop(); } catch {}
      source.disconnect();
      for (const part of parts) part.disconnect();
    }
    this.nodes.clear();
  }

  silence() {
    this.cancelCues();
    this.phase = null;
    if (this.master) {
      this.master.gain.cancelScheduledValues(this.context.currentTime);
      this.master.gain.setValueAtTime(0, this.context.currentTime);
    }
  }

  shape(gain, at, end, attack, level) {
    gain.setValueAtTime(.0001, at);
    gain.exponentialRampToValueAtTime(level, at + attack);
    gain.exponentialRampToValueAtTime(.0001, end);
  }

  tone(at, duration, from, to, level, type = 'sine', bus = this.effects) {
    const source = this.context.createOscillator(), amp = this.gain(bus);
    source.type = type;
    source.frequency.setValueAtTime(from, at);
    source.frequency.exponentialRampToValueAtTime(to, at + duration);
    source.connect(amp);
    this.shape(amp.gain, at, at + duration, Math.min(.024, duration * .2), level);
    this.track(source, duration, at, amp);
  }

  texture(at, duration, from, to, q, level, attack = .02) {
    const source = this.context.createBufferSource(), amp = this.gain(this.effects);
    const band = this.filter('bandpass', from, q);
    band.frequency.setValueAtTime(from, at);
    band.frequency.exponentialRampToValueAtTime(to, at + duration);
    source.buffer = this.noise;
    source.loop = true;
    source.connect(band).connect(amp);
    this.shape(amp.gain, at, at + duration, Math.min(attack, duration * .65), level);
    this.track(source, duration, at, band, amp);
  }

  announcementCue(at) {
    if (!this.announcement) return;
    const source = this.context.createBufferSource();
    const band = this.filter('lowpass', 4000);
    const amp = this.gain(this.voice, .74);
    const duration = this.announcement.duration;
    band.frequency.setValueAtTime(4000, at + duration * .65);
    band.frequency.linearRampToValueAtTime(1580, at + duration);
    source.playbackRate.setValueAtTime(1, at + duration * .65);
    source.playbackRate.linearRampToValueAtTime(.82, at + duration);
    source.buffer = this.announcement;
    source.connect(band).connect(amp);
    this.track(source, duration + .42, at, band, amp);
  }

  cues(phase, duration, strength) {
    this.cancelCues();
    const now = this.context.currentTime;
    if (phase === 'intrusion') {
      this.tone(now, .39, 112, 45, .36, 'triangle');
      this.texture(now, .18, 3100, 1190, .75, .35, .014);
      this.texture(now + .25, .41, 790, 1780, 2.2, .19, .021);
      this.texture(now + 1.45, .19, 2140, 1190, 1.5, .13);
    }
    if (phase === 'ident') {
      this.announcementCue(now + .29);
      this.texture(now + .19, .30, 1930, 1210, 2, .11);
      this.texture(now + duration - .43, .26, 1220, 2350, 2, .10);
    }
    if (phase === 'notice') {
      this.texture(now + .11, .39, 850, 2820, 1.1, .27, .066);
      this.texture(now + .24, .27, 1900, 950, 2, .13, .038);
      this.tone(now + PHOTO_DELAY, .30, 119, 53, .25, 'triangle');
      this.tone(now + PHOTO_DELAY, duration - PHOTO_DELAY - .32, 1030, 992, .023);
      this.tone(now + PHOTO_DELAY + .025, duration - PHOTO_DELAY - .35, 1038, 1001, .018);
      for (const fraction of [.31, .54, .76]) {
        const at = now + duration * fraction;
        this.tone(at, .22, 79, 51, .17, 'triangle');
        this.tone(at + .17, .21, 70, 46, .13, 'triangle');
      }
    }
    if (phase === 'reveal') {
      const span = duration - FINALE.silence - .08;
      this.texture(now + span * .09, span * .17, 390, 730, 2, .11, .23);
      this.texture(now + span * .24, span * .21, 540, 970, 4, .12, .37);
      this.texture(now + span * .58, span * .30, 870, 530, 4.5, .19, .21);
      const footsteps = [.39, .64, .79, .91];
      for (const [i, fraction] of footsteps.entries()) {
        const at = now + span * fraction;
        this.tone(at, .20, 112 - i * 7, 50, .095 + .025 * i, 'triangle');
        this.texture(at, .16, 960 + i * 145, 340, 1.3, .08 + .025 * i);
      }
    }
    if (phase === 'scare') {
      this.texture(now, .53, 470, 1750, 4.7, .50 * strength, .057);
      this.texture(now + .015, .24, 1230, 2010, 6.6, .27 * strength, .035);
      this.tone(now, .48, 120, 40, .51 * strength, 'triangle');
      this.tone(now + .013, .25, 730, 510, .16 * strength, 'triangle');
      this.texture(now, .11, 4220, 1240, .9, .24 * strength, .011);
    }
    if (phase === 'cut') this.texture(now, .15, 1240, 620, 2.5, .045);
  }

  bumper(at) {
    for (const [i, pitch] of [220, 277.18, 329.63, 440].entries()) {
      this.tone(at + i * .115, .48, pitch, pitch, .045, 'triangle', this.music);
    }
  }

  update(settings, phase, age, duration, programTime) {
    if (!this.news) return;
    const live = this.enabled && this.context.state === 'running';
    const now = this.context.currentTime;
    if (this.phase !== phase) {
      if (live) this.cues(phase, duration, .35 + .65 * settings.scareStrength);
      else this.cancelCues();
      this.phase = phase;
    }
    const news = ['normal', 'lead', 'cooldown'].includes(phase);
    const slow = phase === 'lead' && age >= duration - 1;
    this.setRate(slow ? .84 : 1, now);
    const floor = phase === 'ident' ? .065 : phase === 'notice' && age < duration - .3 ? .064
      : phase === 'reveal' && age < duration - FINALE.silence ? .024 + age / duration * .047 : 0;
    const intro = news && programTime < 1.8;
    if (live && intro && !this.intro) this.bumper(now);
    this.intro = intro;
    ramp(this.master.gain, now, live ? settings.volume : 0, .025);
    ramp(this.music.gain, now, settings.musicVolume);
    ramp(this.effects.gain, now, settings.effectsVolume);
    ramp(this.voice.gain, now, settings.voiceVolume);
    ramp(this.newsLevel.gain, now, news ? .84 : 0, news ? .06 : .009);
    ramp(this.newsBand.frequency, now, slow ? 3300 : 5100);
    ramp(this.bed.gain, now, floor, .018);
  }

  close() {
    this.silence();
    this.context?.close().catch(() => {});
  }
}
