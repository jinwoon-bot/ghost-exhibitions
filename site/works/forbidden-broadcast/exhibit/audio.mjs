import { PHOTO_DELAY, POWER_OFF_SIGNAL } from './episode.mjs?v=mimic-tail';

const ramp = (param, now, value, seconds = .025) => param.setTargetAtTime(value, now, seconds);
const read = async url => {
  const response = await fetch(url);
  if (!response.ok) throw Error('방송 음원을 불러오지 못했습니다.');
  return response.arrayBuffer();
};

export class BroadcastAudio {
  constructor(voiceURL, announcementURL, musicBoxURL) {
    this.voiceRequest = read(voiceURL);
    this.voiceRequest.catch(() => {});
    this.announcementRequest = announcementURL ? read(announcementURL).catch(() => null) : null;
    this.musicBoxRequest = musicBoxURL ? read(musicBoxURL).catch(() => null) : null;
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
        const musicBox = await this.musicBoxRequest;
        this.musicBox = musicBox && await ctx.decodeAudioData(musicBox).catch(() => null);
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
    const clarity = this.filter('lowpass', 5800);
    news.buffer = voice;
    news.loop = true;
    news.connect(band).connect(clarity).connect(this.newsLevel);
    this.radioClock = { at: ctx.currentTime, offset: offset % voice.duration, duration: voice.duration };
    news.start(0, this.radioClock.offset);
    this.news = news;
  }

  time() {
    if (!this.radioClock) return null;
    const { at, offset, duration } = this.radioClock;
    return (offset + this.context.currentTime - at) % duration;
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
    const band = this.filter('lowpass', 5600);
    const amp = this.gain(this.voice, .74);
    const duration = this.announcement.duration;
    source.buffer = this.announcement;
    source.connect(band).connect(amp);
    this.track(source, duration + .03, at, band, amp);
  }

  cues(phase, duration) {
    this.cancelCues();
    const now = this.context.currentTime;
    if (phase === 'poweroff') {
      this.texture(now, .55, 1630, 680, 1.1, .115, .025);
      this.texture(now + .68, .47, 1090, 520, 1.35, .18, .015);
      this.texture(now + 1.43, .50, 1850, 350, 1.1, .19, .02);
      this.texture(now + POWER_OFF_SIGNAL - .025, .075, 460, 260, .75, .12, .005);
      const news = this.news.buffer;
      const start = Math.floor(news.sampleRate * .41);
      const length = Math.floor(news.sampleRate * .52);
      const fragment = this.context.createBuffer(1, length, news.sampleRate);
      fragment.copyToChannel(news.getChannelData(0).subarray(start, start + length), 0);
      for (const [offset, rate, gain] of [[.25, .92, .14], [1.08, .74, .095]]) {
        const voice = this.context.createBufferSource();
        const band = this.filter('bandpass', 1020, 1.15);
        const level = this.gain(this.effects);
        const at = now + offset;
        voice.buffer = fragment;
        voice.playbackRate.value = rate;
        voice.connect(band).connect(level);
        this.shape(level.gain, at, at + .46, .045, gain);
        this.track(voice, .46, at, band, level);
      }
    }
    if (phase === 'intrusion') {
      this.tone(now, .17, 72, 58, .105, 'triangle');
      this.texture(now, .18, 3100, 1190, .75, .23, .014);
      this.texture(now + .25, .41, 790, 1780, 2.2, .19, .021);
      this.texture(now + 1.45, .19, 2140, 1190, 1.5, .13);
    }
    if (phase === 'ident') {
      this.announcementCue(now + .29);
      this.texture(now + .19, .30, 1930, 1210, 2, .045);
      this.texture(now + duration - .43, .26, 1220, 2350, 2, .055);
    }
    if (phase === 'notice' && this.musicBoxRequest) {
      this.playMusicBox(now, duration);
    } else if (phase === 'notice') {
      this.texture(now + .11, .39, 850, 2820, 1.1, .27, .066);
      this.texture(now + .24, .27, 1900, 950, 2, .13, .038);
      this.tone(now + PHOTO_DELAY, .12, 890, 810, .045);
    }
  }

  playMusicBox(at, duration) {
    if (!this.musicBox) return;
    const source = this.context.createBufferSource();
    const lowpass = this.filter('lowpass', 3150);
    const volume = this.gain(this.music);
    source.buffer = this.musicBox;
    source.loop = true;
    source.playbackRate.setValueAtTime(.98, at);
    source.playbackRate.linearRampToValueAtTime(.97, at + 2.9);
    source.playbackRate.linearRampToValueAtTime(.90, at + 3.2);
    source.playbackRate.linearRampToValueAtTime(.96, at + 3.85);
    source.playbackRate.linearRampToValueAtTime(.86, at + duration);
    lowpass.frequency.setValueAtTime(3150, at);
    lowpass.frequency.linearRampToValueAtTime(1550, at + duration);
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(.43, at + .045);
    volume.gain.setValueAtTime(.43, at + duration - .07);
    volume.gain.linearRampToValueAtTime(0, at + duration);
    source.connect(lowpass).connect(volume);
    this.track(source, duration, at, lowpass, volume);
    this.texture(at, duration, 780, 560, 1, .045, .18);
    this.texture(at + duration - .48, .42, 1220, 380, 1.5, .11, .044);
  }

  portraitInterference() {
    if (!this.enabled || this.context?.state !== 'running') return;
    const now = this.context.currentTime;
    this.texture(now, .20, 1950, 680, 1.6, .14, .01);
    this.texture(now + .24, .54, 510, 320, 2, .10, .06);
    this.texture(now + .68, .10, 2150, 1290, 2.5, .065, .012);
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
      if (live) this.cues(phase, duration);
      else this.cancelCues();
      this.phase = phase;
    }
    const news = ['normal', 'lead', 'cooldown'].includes(phase);
    const floor = phase === 'ident' ? .023 : phase === 'notice' && age < duration - .3 ? .027 : 0;
    const intro = news && programTime < 1.8;
    if (live && intro && !this.intro) this.bumper(now);
    this.intro = intro;
    ramp(this.master.gain, now, live ? settings.volume : 0, .025);
    ramp(this.music.gain, now, settings.musicVolume);
    ramp(this.effects.gain, now, settings.effectsVolume);
    ramp(this.voice.gain, now, settings.voiceVolume);
    ramp(this.newsLevel.gain, now, news ? .84 : 0, news ? .06 : .009);
    ramp(this.bed.gain, now, floor, .018);
  }

  close() {
    this.silence();
    this.context?.close().catch(() => {});
  }
}
