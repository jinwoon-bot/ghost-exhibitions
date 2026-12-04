const TAU = Math.PI * 2;
const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
const smooth = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const canvas = (width, height) => Object.assign(document.createElement("canvas"), { width, height });
const manifestUrl = new URL("../assets/ghosts/manifest.json", import.meta.url);
const luminance = (p, i) => p[i] * 0.2126 + p[i + 1] * 0.7152 + p[i + 2] * 0.0722;

function makeMatte(target, media, settings) {
  const { width, height } = target;
  const ctx = target.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(media, 0, 0, width, height);
  const frame = ctx.getImageData(0, 0, width, height);
  const p = frame.data;
  let empty = 0;
  let count = 0;
  for (let x = 0; x < width; x += 7) {
    empty += luminance(p, (width * 8 + x) * 4) + luminance(p, (width * (height - 9) + x) * 4);
    count += 2;
  }
  const whitePoint = empty / count + settings.whitePoint;
  const exponent = 1 / settings.gamma;
  const edge = settings.feather / 100;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const horizontal = Math.min(x, width - 1 - x) / (width * edge);
      const vertical = Math.min(y, height - 1 - y) / (height * edge);
      const shadow = Math.pow(clamp((whitePoint - luminance(p, i) - 3) / 119), exponent);
      p[i] = 34;
      p[i + 1] = 43;
      p[i + 2] = 58;
      p[i + 3] = 255 * clamp(shadow * settings.contrast) * smooth(horizontal) * smooth(vertical);
    }
  }
  ctx.putImageData(frame, 0, 0);
}

export class Membrane {
  constructor() {
    this.assets = [];
    this.readyCount = 0;
    this.status = "loading";
    this.videoCount = 0;
    this.wave = new ContinuousWave();
    this.fallback = canvas(400, 225);
  }

  useLocalVideo(id, file) {
    const asset = this.assets.find((item) => item.id === id);
    if (!asset) return false;
    for (const { video } of asset.videos.values()) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    asset.videos.clear();
    if (asset.localVideo) URL.revokeObjectURL(asset.localVideo);
    asset.localVideo = file ? URL.createObjectURL(file) : null;
    return true;
  }

  async load() {
    try {
      const response = await fetch(manifestUrl);
      if (!response.ok) throw Error("Missing asset manifest");
      const assets = await response.json();
      this.assets = assets.map((asset) => ({ ...asset, videos: new Map(), matte: canvas(560, 315) }));
      await Promise.allSettled(this.assets.map(async (asset) => {
        const photo = new Image();
        photo.src = new URL(asset.reference, manifestUrl).href;
        await photo.decode();
        asset.photo = photo;
        this.readyCount += 1;
      }));
      this.status = this.readyCount ? "ready" : "unavailable";
    } catch {
      this.status = "unavailable";
    }
  }

  getMatte(asset, settings) {
    const revision = [settings.whitePoint, settings.gamma, settings.feather, settings.contrast].join(",");
    if (asset.revision !== revision) {
      makeMatte(asset.matte, asset.photo, settings);
      asset.revision = revision;
    }
    return asset.matte;
  }

  videoMatte(asset, state, settings, time) {
    const source = asset.localVideo || asset.motion?.[state] || asset.motion?.loop;
    if (!source) return null;
    let clip = asset.videos.get(source);
    if (!clip) {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.loop = true;
      video.preload = "metadata";
      video.src = new URL(source, manifestUrl).href;
      clip = { video, matte: canvas(400, 225), time: -Infinity, good: false, used: time };
      asset.videos.set(source, clip);
      video.play().catch(() => {});
    }
    clip.used = time;
    if (clip.video.error || clip.video.readyState < 2) return null;
    if (clip.video.paused && time - (clip.retry ?? -Infinity) > 1) {
      clip.retry = time;
      clip.video.play().catch(() => {});
    }
    clip.video.playbackRate = settings.videoRate;
    if (time - clip.time > 0.085) {
      makeMatte(clip.matte, clip.video, settings);
      clip.time = time;
      clip.good = true;
    }
    return clip.good ? clip.matte : null;
  }

  draw(ctx, width, height, tracks, settings, time) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    const assets = this.assets.filter((asset) => asset.photo);
    this.videoCount = 0;
    if (!assets.length) return;
    const full = Math.min(width, height * 16 / 9);
    const share = tracks.length === 1 ? 1 : 1 / Math.sqrt(tracks.length * 0.65);
    for (const track of tracks) {
      const selection = settings[`ghost${track.slot + 1}`];
      const asset = assets.find((item) => item.id === selection) ?? assets[track.slot % assets.length];
      const matte = this.getMatte(asset, settings);
      const center = width * settings.centerX / 100;
      const position = (x) => center + (x - 0.5) * width * settings.travel / 100;
      const y = height * (settings.centerY / 100 + (track.y - 0.5) * 0.18);
      const size = full * asset.size * settings.scale / 100 * (tracks.length > 1 ? 0.82 : 1);
      const strength = settings.maxOpacity / 100 * share;
      for (let index = 2; index < track.trail.length; index += 5) {
        const amount = track.trail[index];
        const x = index / (track.trail.length - 1);
        if (amount < 0.035 || Math.abs(x - track.follow) < 0.08) continue;
        const w = size * (0.26 + amount * 0.12);
        ctx.globalAlpha = strength * amount * 0.32;
        ctx.drawImage(matte, position(x) - w / 2, y - w * 0.18, w, w * 0.56);
      }
      const current = this.videoMatte(asset, track.state, settings, time);
      if (current) this.videoCount += 1;
      const target = current ?? matte;
      if (target !== track.mediaTarget) {
        track.outgoingMatte = track.activeMatte;
        track.activeMatte = target;
        track.mediaChanged = time;
        track.mediaTarget = target;
      }
      const blend = smooth((time - track.mediaChanged) / settings.crossfadeSeconds);
      if (track.outgoingMatte && blend < 1) {
        this.drawField(ctx, track.outgoingMatte, track, settings, asset, position, y, size,
          strength * track.opacity * (1 - blend), time);
      }
      this.drawField(ctx, track.activeMatte, track, settings, asset, position, y, size,
        strength * track.opacity * (track.outgoingMatte ? blend : 1), time);
    }
    for (const asset of assets) {
      for (const clip of asset.videos.values()) {
        if (time - (clip.used ?? time) > 1 && !clip.video.paused) clip.video.pause();
      }
    }
    ctx.globalAlpha = 1;
  }

  drawField(ctx, source, track, settings, asset, position, y, size, strength, time) {
    const speed = clamp(Math.abs(track.flow) * 2.7);
    const advance = clamp(track.follow + track.flow * settings.leadSeconds);
    const center = position(advance);
    const phase = track.phase;
    const amp = settings.waveAmplitude * (asset.wave ?? 1);
    const height = size * 0.55;
    const baseWidth = size * clamp(1 + speed * 0.26 - Math.max(0, -track.accel * track.direction) * 0.026, 0.82, 1.26);
    const gathering = track.state === "IDLE" ? 0.20 * smooth((track.stillFor - settings.gatherSeconds) / 1.8) : 0;
    let field = this.wave.render(source, track, amp, speed, time, gathering);
    if (!field) {
      field = this.fallback;
      const mask = field.getContext("2d");
      mask.globalCompositeOperation = "source-over";
      mask.clearRect(0, 0, field.width, field.height);
      mask.drawImage(source, 0, 0, field.width, field.height);
      const gradient = mask.createLinearGradient(0, 0, field.width, 0);
      for (let i = 0; i <= 8; i += 1) {
        const x = i / 8;
        const crest = Math.cos(TAU * (phase - (x - 0.5) * track.flow));
        const local = Math.sin(TAU * (phase * 2 + x) + track.id);
        gradient.addColorStop(x, `rgba(0,0,0,${clamp(0.65 + 0.17 * crest + 0.13 * local + gathering)})`);
      }
      mask.globalCompositeOperation = "destination-in";
      mask.fillStyle = gradient;
      mask.fillRect(0, 0, field.width, field.height);
    }
    ctx.globalAlpha = clamp(strength, 0, 0.94);
    ctx.drawImage(field, center - baseWidth / 2, y - height / 2, baseWidth, height);
  }
}
import { ContinuousWave } from "./continuous-wave.js";

