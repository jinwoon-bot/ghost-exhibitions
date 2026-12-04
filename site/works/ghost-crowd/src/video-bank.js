import { followPlayback } from "./follow-playback.js";
import { waveOpacity, wavePeriodMs } from "./wave.js";

export class VideoBank {
  constructor(sources) {
    this.sources = sources;
    this.clips = new Map();
    this.active = null;
    this.previous = null;
    this.changedAt = 0;
    this.followStarted = false;
    this.followPhase = "";
    this.waveTime = wavePeriodMs * 0.76;
    this.waveDirection = 1;
    this.waveLevel = 0;
    this.layer = document.createElement("canvas");
    this.layer.width = 960;
    this.layer.height = 540;
    this.layerContext = this.layer.getContext("2d");
    this.mask = this.createEdgeMask();
  }

  createEdgeMask() {
    const mask = document.createElement("canvas");
    mask.width = this.layer.width;
    mask.height = this.layer.height;
    const ctx = mask.getContext("2d");
    const fadeEdges = (x, y, size) => {
      const gradient = ctx.createLinearGradient(0, 0, x, y);
      gradient.addColorStop(0, "transparent");
      gradient.addColorStop(size, "black");
      gradient.addColorStop(1 - size, "black");
      gradient.addColorStop(1, "transparent");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, mask.width, mask.height);
    };
    fadeEdges(mask.width, 0, 0.085);
    ctx.globalCompositeOperation = "destination-in";
    fadeEdges(0, mask.height, 0.11);
    return mask;
  }

  load() {
    for (const [name, options] of Object.entries(this.sources)) {
      const video = document.createElement("video");
      video.loop = Boolean(options.loop);
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = options.src;
      const poster = new Image();
      poster.src = options.poster;
      this.clips.set(name, { video, poster, options });
      video.load();
    }
  }

  drawPlate(ctx, clip, x, width, height, opacity) {
    if (!clip || opacity <= 0) return;
    const { video, poster } = clip;
    const media = video.readyState >= 2 && !video.seeking ? video : poster;
    if (media === poster && !poster.naturalWidth) return;

    const layer = this.layerContext;
    const { width: lw, height: lh } = this.layer;
    layer.globalCompositeOperation = "source-over";
    layer.clearRect(0, 0, lw, lh);
    const aspect = media === video
      ? video.videoWidth / video.videoHeight
      : poster.naturalWidth / poster.naturalHeight;
    const fitWidth = Math.min(lw, lh * aspect);
    const fitHeight = fitWidth / aspect;
    layer.drawImage(media, (lw - fitWidth) / 2, (lh - fitHeight) / 2, fitWidth, fitHeight);
    layer.globalCompositeOperation = "destination-in";
    layer.drawImage(this.mask, 0, 0);

    const following = Boolean(clip.options.cues);
    let surge = 0;
    if (following) {
      const gradient = layer.createLinearGradient(0, 0, lw, 0);
      this.waveLevel = 0;
      for (let index = 0; index <= 12; index += 1) {
        const position = index / 12;
        const opacity = waveOpacity(this.waveTime, position, this.waveDirection);
        gradient.addColorStop(position, `rgba(0,0,0,${opacity})`);
        this.waveLevel = Math.max(this.waveLevel, opacity);
      }
      layer.fillStyle = gradient;
      layer.fillRect(0, 0, lw, lh);
      surge = Math.sin(2 * Math.PI * this.waveTime / wavePeriodMs) * this.waveDirection * 0.041;
    }

    const { scale, travel, centerX, centerY } = this.placement;
    const drawWidth = Math.min(width, height * 16 / 9) * scale / 100;
    const drawHeight = drawWidth * 9 / 16;
    const offset = ((x - 0.5) * travel / 100 + surge) * drawWidth;
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.drawImage(this.layer, width * centerX / 100 - drawWidth / 2 + offset,
      height * centerY / 100 - drawHeight / 2, drawWidth, drawHeight);
    ctx.restore();
  }

  draw(ctx, state, width, height, now, deltaMs) {
    const follow = this.clips.get("following");
    const phase = this.active === follow
      ? followPlayback(follow.video.currentTime, state.direction, follow.options.cues)
      : null;
    const completeTurn = state.scene === "gathering" && phase
      && (phase.phase.startsWith("turn-") || phase.direction !== state.direction);
    const name = state.scene === "idle" ? null
      : completeTurn || ["detected", "following"].includes(state.scene) ? "following" : state.scene;
    const next = this.clips.get(name) ?? null;
    if (next !== this.active) {
      this.active?.video.pause();
      this.previous = this.active;
      this.active = next;
      this.changedAt = now;
      if (next) {
        if (name !== "following") {
          next.video.currentTime = 0;
          next.video.play().catch(() => {});
        } else {
          this.waveTime = wavePeriodMs * 0.76;
          this.waveDirection = state.direction === "left" ? -1 : 1;
          if (!this.followStarted) {
            next.video.currentTime = state.direction === "left" ? next.options.cues.left : 0;
            this.followStarted = true;
          }
        }
      }
    }
    if (!next) {
      this.previous = null;
      this.followStarted = false;
      this.followPhase = "";
      this.waveLevel = 0;
      return;
    }

    const { video, options } = next;
    if (name === "following") {
      const direction = state.direction === "left" ? -1 : 1;
      this.waveDirection += (direction - this.waveDirection) * (1 - Math.exp(-deltaMs / 420));
      const waveAdvance = deltaMs * wavePeriodMs / (1000 * this.placement.waveSeconds);
      this.waveTime = (this.waveTime + waveAdvance) % wavePeriodMs;
      const playback = followPlayback(video.currentTime, state.direction, options.cues);
      this.followPhase = playback.phase;
      if (playback.rate === 0) {
        video.pause();
      } else {
        if (video.playbackRate !== playback.rate) video.playbackRate = playback.rate;
        if (video.paused && now >= (next.retryAt ?? 0)) {
          next.retryAt = now + 250;
          video.play().catch(() => {});
        }
      }
    } else {
      this.followPhase = "";
      this.waveLevel = 0;
    }
    if (options.holdAt !== undefined && video.currentTime >= options.holdAt) video.pause();
    const mix = Math.min(1, (now - this.changedAt) / 380);
    this.drawPlate(ctx, this.previous, state.x, width, height, state.intensity * (1 - mix));
    this.drawPlate(ctx, next, state.x, width, height, state.intensity * mix);
    if (mix === 1) this.previous = null;
  }

  get readyCount() {
    return [...this.clips.values()].filter(({ video }) => video.readyState >= 2).length;
  }
}
