const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export class MotionTracker {
  constructor(video, config) {
    this.video = video;
    this.config = config;
    this.canvas = document.createElement("canvas");
    this.canvas.width = config.analysisWidth;
    this.canvas.height = config.analysisHeight;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.background = new Float32Array(config.analysisWidth * config.analysisHeight);
    this.ready = false;
    this.status = "off";
    this.cameraState = "off";
    this.lastVideoTime = -1;
    this.lastVideoFrameAt = 0;
    this.learnedFrames = 0;
    this.lastAnalysis = 0;
    this.confidence = 0;
    this.x = 0.5;
    this.previousX = 0.5;
    this.movement = 0;
    this.foregroundRatio = 0;
    this.pointer = { active: false, x: 0.5, changedAt: 0 };
    this.installPointerFallback();
  }

  setCamera(status) {
    this.cameraState = status;
    this.status = status;
    this.lastVideoTime = -1;
    this.lastVideoFrameAt = status === "live" ? performance.now() : 0;
    this.ready = false;
    this.confidence = 0;
    this.foregroundRatio = 0;
    if (status === "live") this.recaptureBackground();
  }

  installPointerFallback() {
    window.addEventListener("pointermove", (event) => {
      if (event.target.closest?.("#operator")) {
        this.pointer.active = false;
        return;
      }
      this.pointer.active = true;
      this.pointer.x = clamp(event.clientX / Math.max(1, innerWidth));
      this.pointer.changedAt = performance.now();
    });
    window.addEventListener("pointerleave", () => { this.pointer.active = false; });
  }

  analyze(now) {
    const frameInterval = 1000 / this.config.analysisFps;
    if (now - this.lastAnalysis < frameInterval) return this.snapshot(now);
    this.lastAnalysis = now;

    if (this.cameraState !== "live") return this.snapshot(now);
    if (this.video.readyState < 2 || this.video.currentTime === this.lastVideoTime) {
      if (this.lastVideoFrameAt && now - this.lastVideoFrameAt >= 2200) this.status = "stalled";
      return this.snapshot(now);
    }
    if (this.status === "stalled") this.recaptureBackground();
    this.lastVideoTime = this.video.currentTime;
    this.lastVideoFrameAt = now;

    const { analysisWidth: width, analysisHeight: height } = this.config;
    const { cropLeft, cropRight, cropTop, cropBottom, mirrorCamera } = this.config;
    const { videoWidth, videoHeight } = this.video;
    const ctx = this.ctx;
    ctx.save();
    if (this.config.mirrorCamera) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video,
      videoWidth * (mirrorCamera ? cropRight : cropLeft) / 100,
      videoHeight * cropTop / 100,
      videoWidth * (1 - (cropLeft + cropRight) / 100),
      videoHeight * (1 - (cropTop + cropBottom) / 100),
      0, 0, width, height);
    ctx.restore();

    const pixels = ctx.getImageData(0, 0, width, height).data;
    let changed = 0;
    let weightedX = 0;
    let totalWeight = 0;
    const luminanceAt = (i) => pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722;
    let lightShift = 0;
    if (this.ready && this.config.compensateLight) {
      let samples = 0;
      for (let index = 0; index < this.background.length; index += 17) {
        lightShift += clamp(luminanceAt(index * 4) - this.background[index], -32, 32);
        samples += 1;
      }
      lightShift = clamp(lightShift / samples, -18, 18);
    }

    for (let index = 0, pixel = 0; index < this.background.length; index += 1, pixel += 4) {
      const luminance = luminanceAt(pixel);
      if (!this.ready) {
        this.background[index] += (luminance - this.background[index]) / (this.learnedFrames + 1);
        continue;
      }
      const difference = Math.abs(luminance - this.background[index] - lightShift);
      const foreground = difference > this.config.pixelDifference;
      const learnRate = foreground ? this.config.foregroundLearnRate : this.config.backgroundLearnRate;
      this.background[index] += (luminance - this.background[index]) * learnRate;
      if (foreground) {
        const weight = Math.min(64, difference - this.config.pixelDifference) + 1;
        changed += 1;
        weightedX += (index % width) * weight;
        totalWeight += weight;
      }
    }

    if (!this.ready) {
      this.learnedFrames += 1;
      this.ready = this.learnedFrames >= 10;
      if (this.ready) this.status = "live";
      return this.snapshot(now);
    }

    this.foregroundRatio = changed / this.background.length;
    const rawPresent = this.foregroundRatio >= this.config.presenceRatio;
    this.confidence = clamp(this.confidence + (rawPresent ? this.config.confidenceRise : -this.config.confidenceFall));

    if (totalWeight > 0) {
      const measuredX = clamp(weightedX / totalWeight / Math.max(1, width - 1));
      this.previousX = this.x;
      this.x += (measuredX - this.x) * 0.32;
      const delta = Math.abs(this.x - this.previousX);
      this.movement += (delta - this.movement) * this.config.movementSmoothing;
    } else {
      this.movement *= 0.88;
    }

    return this.snapshot(now);
  }

  snapshot(now) {
    if (["off", "error", "disconnected", "unsupported", "stalled"].includes(this.status)) return this.pointerSnapshot(now);
    return {
      present: this.confidence > 0.38,
      confidence: this.confidence,
      x: this.x,
      movement: this.movement,
      foregroundRatio: this.foregroundRatio,
      status: this.status,
      source: "camera",
    };
  }

  pointerSnapshot(now) {
    const active = this.pointer.active && now - this.pointer.changedAt < 5000;
    const delta = Math.abs(this.pointer.x - this.x);
    this.previousX = this.x;
    this.x += (this.pointer.x - this.x) * 0.25;
    this.movement += (delta - this.movement) * 0.18;
    if (!active) this.movement *= 0.9;
    return {
      present: active,
      confidence: active ? 1 : 0,
      x: this.x,
      movement: this.movement,
      foregroundRatio: 0,
      status: this.status,
      source: "pointer-fallback",
    };
  }

  recaptureBackground() {
    if (!this.video.srcObject) return;
    this.ready = false;
    this.learnedFrames = 0;
    this.confidence = 0;
    this.movement = 0;
    this.foregroundRatio = 0;
    this.status = "learning";
  }
}
