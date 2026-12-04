const limit = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const follow = (param, value, at, duration) => param.setTargetAtTime(value, at, duration);

function makeVoice(context, noise, destination, index) {
  const breath = context.createBufferSource();
  const scrapes = context.createBufferSource();
  for (const source of [breath, scrapes]) {
    source.buffer = noise;
    source.loop = true;
  }
  breath.playbackRate.value = 0.51 + 0.09 * index;
  scrapes.playbackRate.value = 0.91 + 0.14 * index;
  const throat = context.createBiquadFilter();
  throat.type = "bandpass";
  throat.frequency.value = 245 + index * 40;
  throat.Q.value = 0.83;
  const fiber = context.createBiquadFilter();
  fiber.type = "bandpass";
  fiber.frequency.value = 1180 + index * 260;
  fiber.Q.value = 1.85;
  const tension = context.createOscillator();
  tension.type = "sine";
  tension.frequency.value = 48 + 9 * index;
  const gains = Array.from({ length: 3 }, () => {
    const gain = context.createGain();
    gain.gain.value = 0;
    return gain;
  });
  const position = context.createStereoPanner?.() ?? context.createGain();
  breath.connect(throat).connect(gains[0]).connect(position);
  scrapes.connect(fiber).connect(gains[1]).connect(position);
  tension.connect(gains[2]).connect(position);
  position.connect(destination);
  breath.start(0, index * 0.47);
  scrapes.start(0, 0.8 + index * 0.56);
  tension.start();
  return { gains, position, throat, fiber, tension };
}

export class WallAudio {
  async toggle() {
    if (!this.context) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return false;
      const context = new AudioContext({ latencyHint: "interactive" });
      this.context = context;
      const noise = context.createBuffer(1, context.sampleRate * 4, context.sampleRate);
      const data = noise.getChannelData(0);
      let seed = 135241;
      for (let i = 0; i < data.length; i += 1) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        data[i] = (seed / 4294967296 - 0.5) * 1.35;
      }
      this.master = context.createGain();
      this.master.gain.value = 0;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -20;
      limiter.ratio.value = 7;
      this.meter = context.createAnalyser();
      this.meter.fftSize = 1024;
      this.samples = new Float32Array(this.meter.fftSize);
      this.master.connect(limiter).connect(this.meter).connect(context.destination);
      this.voices = Array.from({ length: 3 }, (_, i) => makeVoice(context, noise, this.master, i));
    }
    this.enabled = !this.enabled;
    try {
      if (this.enabled) await this.context.resume();
      else follow(this.master.gain, 0, this.context.currentTime, 0.08);
    } catch {
      this.enabled = false;
    }
    return this.enabled;
  }

  update(tracks, time, level) {
    if (!this.enabled || this.context.state !== "running") return;
    const now = this.context.currentTime;
    if (now - (this.lastUpdate ?? -Infinity) < 0.045) return;
    this.lastUpdate = now;
    const active = tracks.filter((t) => t.opacity > 0.025).length;
    follow(this.master.gain, active ? level / 100 / Math.sqrt(active) : 0, now, 0.16);
    this.voices.forEach((voice, slot) => {
      const t = tracks.find((track) => track.slot === slot);
      const power = (t?.opacity ?? 0) ** 1.4;
      const velocity = limit(Math.abs(t?.flow ?? 0) * 3.3);
      const beat = (time + slot * 0.44) * (1.65 + slot * 0.12);
      const exhale = 0.25 + 0.75 * Math.max(0, Math.sin(beat)) ** 2;
      const rub = (0.5 + 0.5 * Math.sin(beat * 1.84 + 2.4 * Math.sin(beat * 0.47))) ** 5;
      const idle = t?.state === "IDLE" ? 1 : 0;
      follow(voice.gains[0].gain, power * exhale * (0.22 + idle * 0.11), now, 0.18);
      follow(voice.gains[1].gain, power * rub * (0.11 + 0.34 * velocity + slot * 0.035), now, 0.073);
      follow(voice.gains[2].gain, power * exhale * 0.095, now, 0.19);
      follow(voice.throat.frequency, 220 + slot * 57 + 75 * exhale, now, 0.2);
      follow(voice.fiber.frequency, 730 + slot * 240 + 760 * velocity, now, 0.18);
      follow(voice.tension.frequency, 48 + slot * 8 + 6 * velocity, now, 0.24);
      if (voice.position.pan) follow(voice.position.pan, limit(((t?.follow ?? 0.5) - 0.5) * 1.6, -0.8, 0.8), now, 0.18);
    });
  }

  peak() {
    if (!this.enabled) return 0;
    this.meter.getFloatTimeDomainData(this.samples);
    return this.samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  }

  mute() {
    if (this.context) follow(this.master.gain, 0, this.context.currentTime, 0.04);
  }
}
