import { FAREWELL, MUTTER, NUMBERS, REACTIONS } from './score.mjs?v=count-down-v3';

const voiceRoot = new URL('./assets/voice/', import.meta.url);
const lines = new Map([...REACTIONS, ['wait', MUTTER], ['banished', FAREWELL]]);
const audioFile = /^[a-z0-9_-]+\.(wav|mp3|ogg)$/i;

function makeSample(ctx, duration, shape, seed = 137, channels = 1) {
  const buffer = ctx.createBuffer(channels, Math.ceil(duration * ctx.sampleRate), ctx.sampleRate);
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    let low = 0, middle = 0;
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = seed / 2147483648 - 1;
      low += (white - low) * .007;
      middle += (white - middle) * .093;
      data[i] = shape(i / ctx.sampleRate, white, low, middle, ch);
    }
  }
  return buffer;
}

function envelope(t, attack, release, duration) {
  return Math.min(1, t / attack, Math.max(0, (duration - t) / release));
}

export class Sound {
  constructor(onStatus) {
    this.onStatus = onStatus;
    this.effects = new Set();
    this.recordings = new Map();
  }

  async start(settings) {
    if (!this.ctx || this.ctx.state === 'closed') this.build();
    this.configure(settings);
    await this.ctx.resume();
    if (!this.voiceLoading) this.voiceLoading = this.loadVoice();
    return this.ctx;
  }

  build() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) throw new Error('이 브라우저는 Web Audio를 지원하지 않습니다.');
    const ctx = this.ctx = new Audio({latencyHint:'interactive'});
    this.main = ctx.createGain();
    this.voice = ctx.createGain();
    this.room = ctx.createGain();
    this.foley = ctx.createGain();
    this.pressure = ctx.createGain();
    this.roomGate = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -11;
    limiter.knee.value = 5;
    limiter.ratio.value = 15;
    limiter.attack.value = .003;
    limiter.release.value = .22;
    const ceiling = ctx.createWaveShaper();
    ceiling.curve = Float32Array.from({length:1025},(_,i) => {
      const value = (i-512)/512, magnitude = Math.abs(value);
      return Math.sign(value) * (magnitude <= .76 ? magnitude : .76+(magnitude-.76)*.50);
    });
    for (const bus of [this.room,this.pressure]) bus.connect(this.roomGate);
    for (const bus of [this.roomGate,this.voice,this.foley]) bus.connect(this.main);
    this.main.connect(limiter).connect(ceiling).connect(ctx.destination);
    this.atmos = [
      this.loop(makeSample(ctx, 6.6, (t, white, low, mid, channel) =>
        (low * .58 + mid * .12) * (.69 + .17 * Math.sin(t * 1.7 + channel * 1.4)) *
        envelope(t, .34, .43, 6.6), 8051, 2), this.room, 480),
      this.loop(makeSample(ctx, 5.1, (t, white, low) =>
        (.11 * Math.sin(t * Math.PI * 2 * 57) + .047 * Math.sin(t * Math.PI * 2 * 111.4) + low * .48) *
        (.64 + .26 * Math.sin(t * 1.9)) * envelope(t, .42, .50, 5.1), 341), this.pressure, 125),
    ];
    this.pressure.gain.value = 0;
    this.bank = {
      touch: makeSample(ctx,.23,(t, w, l, m) => (m*.66+(w-m)*.18)*Math.exp(-t*28) +
        .10*Math.sin(t*2*Math.PI*590)*Math.exp(-t*43), 807),
      wood: makeSample(ctx,.90,(t,w,l,m) => (m*.66 + .08*Math.sin(t*1700+t*t*250))*
        (.21+.29*Math.sin(t*27)**2)*envelope(t,.13,.34,.90), 97),
    };
  }

  loop(buffer, bus, cutoff) {
    const source = this.ctx.createBufferSource();
    const tone = this.ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = cutoff;
    source.buffer = buffer;
    source.loop = true;
    source.connect(tone).connect(bus);
    source.start();
    return {source,tone};
  }

  async loadVoice() {
    let config = {};
    try {
      const response = await fetch(new URL('manifest.json', voiceRoot));
      if (response.ok) config = await response.json();
    } catch {}
    const ctx = this.ctx;
    const entries = [
      ...NUMBERS.map((_, i) => [String(i + 1), config.count?.[i]]),
      ...[...lines.keys()].map(key => [key, key === 'banished' ? config.banished : config.reactions?.[key]]),
    ].filter(([,file]) => typeof file === 'string' && audioFile.test(file));
    await Promise.all(entries.map(async ([slot,file]) => {
      try {
        const response = await fetch(new URL(file, voiceRoot));
        if (response.ok && this.ctx === ctx && ctx.state !== 'closed') {
          this.recordings.set(slot, await ctx.decodeAudioData(await response.arrayBuffer()));
        }
      } catch {}
    }));
    this.onStatus();
  }

  localKorean() {
    return window.speechSynthesis?.getVoices().find(voice => voice.localService && /^ko(?:-|$)/i.test(voice.lang));
  }

  voiceStatus() {
    if (this.recordings.size === NUMBERS.length + lines.size) return '한국어 WAV 18개 · 숫자·반응·퇴치';
    if (this.localKorean()) return this.recordings.size ? '동봉 음원 및 기기 한국어 음성' : '기기의 한국어 음성';
    return this.recordings.size ? '일부 동봉 음원' : '한국어 음성 없음 · 효과음 재생';
  }

  configure(settings) {
    this.settings = settings;
    if (!this.ctx) return;
    const { currentTime:now } = this.ctx;
    const target = (node,value) => node.gain.setTargetAtTime(value,now,.06);
    target(this.main, settings.muted ? 0 : settings.master * (settings.safe ? .59 : .81));
    target(this.voice, settings.voice * .85);
    target(this.room, settings.room * .55);
    target(this.foley, settings.fx * .73);
    if (settings.muted || !settings.voice || !settings.master) this.stopVoice();
  }

  play(buffer, { bus=this.foley, volume=.2, pitch=1, pan=0, panEnd=pan, cutoff=4500, endCutoff=cutoff, when=0, voice=false, reflection=0, endVolume=volume } = {}) {
    if (!buffer || this.ctx?.state !== 'running') return;
    const ctx = this.ctx, start = ctx.currentTime + when;
    const source = ctx.createBufferSource(), tone = ctx.createBiquadFilter();
    const trim = ctx.createGain(), panner = ctx.createStereoPanner();
    source.buffer = buffer;
    source.playbackRate.value = pitch;
    tone.type = 'lowpass';
    const end = start + buffer.duration / pitch;
    tone.frequency.setValueAtTime(cutoff,start);
    if (endCutoff !== cutoff) tone.frequency.exponentialRampToValueAtTime(endCutoff,end);
    tone.Q.value = .32;
    panner.pan.setValueAtTime(pan,start);
    if (panEnd !== pan) panner.pan.linearRampToValueAtTime(panEnd,start+buffer.duration/pitch);
    trim.gain.setValueAtTime(0,start);
    trim.gain.linearRampToValueAtTime(volume,start+.021);
    if (endVolume !== volume) trim.gain.linearRampToValueAtTime(endVolume,end);
    source.connect(tone).connect(trim).connect(panner).connect(bus);
    const echo = reflection ? ctx.createDelay(.12) : null;
    const reflectionTrim = reflection ? ctx.createGain() : null;
    if (echo) {
      echo.delayTime.value = .058;
      reflectionTrim.gain.value = reflection;
      panner.connect(echo).connect(reflectionTrim).connect(bus);
    }
    const note = {source,trim,start};
    const shelf = voice ? null : this.effects;
    if (voice) this.currentVoice = note;
    else {
      if (shelf.size >= 18) this.stop(shelf.values().next().value);
      shelf.add(note);
    }
    source.onended = () => {
      source.disconnect(); tone.disconnect(); trim.disconnect(); panner.disconnect();
      if (echo) { echo.disconnect(); reflectionTrim.disconnect(); }
      shelf?.delete(note);
      if (this.currentVoice === note) this.currentVoice = null;
    };
    source.start(start);
  }

  stop(note) {
    if (!note || !this.ctx) return;
    const now = this.ctx.currentTime;
    note.trim.gain.cancelScheduledValues(now);
    note.trim.gain.setTargetAtTime(0,now,.004);
    try { note.source.stop(now+.024); } catch {}
    this.effects.delete(note);
  }

  stopVoice() {
    if (this.currentVoice) this.stop(this.currentVoice);
    this.currentVoice = null;
    if (this.utterance) window.speechSynthesis?.cancel();
    this.utterance = null;
  }

  speak(slot) {
    this.stopVoice();
    if (this.ctx?.state !== 'running' || this.settings.muted || !this.settings.master) return;
    const dialogue = typeof slot === 'string';
    const leaving = slot === 'banished';
    const level = dialogue && !leaving ? this.settings.reaction : 1;
    if (!this.settings.voice || !level) return;
    const buffer = this.recordings.get(String(slot));
    if (buffer) {
      const volume = (dialogue ? .41 : .53) * level;
      this.play(buffer, {bus:this.voice, volume,
        cutoff:leaving ? 2000 : dialogue ? 2850 : 1730,
        endCutoff:leaving ? 740 : undefined,
        endVolume:leaving ? volume * .19 : undefined,
        pan:dialogue ? -.05 : -.19,
        panEnd:leaving ? -.45 : dialogue ? -.05 : -.19,
        pitch:leaving ? .84 : dialogue ? .89 : .96,
        reflection:leaving ? .13 : .10, voice:true});
      return;
    }
    const voice = this.localKorean();
    if (!voice) return;
    const utterance = new SpeechSynthesisUtterance(dialogue ? lines.get(slot) : NUMBERS[slot - 1]);
    utterance.lang = 'ko-KR';
    utterance.voice = voice;
    utterance.volume = Math.min(.38, level * this.settings.voice * this.settings.master * (leaving ? .29 : .49));
    utterance.rate = leaving ? .74 : .86;
    utterance.pitch = leaving ? .69 : .78;
    utterance.onend = utterance.onerror = () => { if (this.utterance === utterance) this.utterance = null; };
    this.utterance = utterance;
    window.speechSynthesis.speak(utterance);
  }

  event(type, value = 0, eyes = 0) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const room = (level, speed) => this.roomGate.gain.setTargetAtTime(level,now,speed);
    if (type === 'count') {
      room(.74,.48);
      this.pressure.gain.setTargetAtTime(.043 + eyes * .006,now,.7);
      this.speak(value);
      if (value % 3 !== 0) this.play(this.bank.touch,{volume:.12,pan:-.24,when:.64,cutoff:1640});
      if (value % 4 === 3) this.play(this.bank.wood,{volume:.085,pan:.24,when:.87,cutoff:1190});
      return;
    }
    this.stopVoice();
    for (const note of this.effects) this.stop(note);
    if (type === 'interruption') {
      room(.22,.075);
      this.pressure.gain.setTargetAtTime(.025,now,.26);
      this.speak(value);
      this.play(this.bank.touch,{volume:.13,pan:.17,cutoff:1460});
    } else if (type === 'mutter') {
      this.speak('wait');
    } else if (type === 'farewell') {
      this.speak('banished');
    } else if (type === 'banished' || type === 'settle') {
      room(.025,.43);
      this.pressure.gain.setTargetAtTime(0,now,.35);
      if (type === 'banished') this.play(this.bank.wood,{volume:.10,pan:-.17,panEnd:-.34,pitch:.82,cutoff:1100});
    } else if (type === 'reset') {
      room(.74,.68);
      this.pressure.gain.setTargetAtTime(0,now,.39);
    }
  }

  dispose() {
    this.stopVoice();
    for (const note of this.effects) this.stop(note);
    for (const {source} of this.atmos || []) source.stop();
    this.ctx?.close().catch(() => {});
  }
}
