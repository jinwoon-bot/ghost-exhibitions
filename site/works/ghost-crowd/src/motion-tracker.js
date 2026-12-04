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
    this.status = "starting";
    this.lastAnalysis = 0;
    this.confidence = 0;
    this.x = 0.5;
    this.previousX = 0.5;
    this.movement = 0;
    this.foregroundRatio = 0;
    this.pointer = { active: false, x: 0.5, changedAt: 0 };
    this.installPointerFallback();
  }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.status = "camera-unavailable / pointer-fallback";
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 30, max: 30 },
          facingMode: "user",
        },
      });
      this.video.srcObject = stream;
      await this.video.play();
      this.status = "camera-live / learning-background";
      return true;
    } catch (error) {
      this.status = `camera-blocked / pointer-fallback (${error.name})`;
      return false;
    }
  }

  installPointerFallback() {
    window.addEventListener("pointermove", (event) => {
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

    if (this.video.readyState < 2) return this.pointerSnapshot(now);

    const { analysisWidth: width, analysisHeight: height } = this.config;
    const ctx = this.ctx;
    ctx.save();
    if (this.config.mirrorCamera) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, 0, 0, width, height);
    ctx.restore();

    const pixels = ctx.getImageData(0, 0, width, height).data;
    let changed = 0;
    let weightedX = 0;
    let totalWeight = 0;

    for (let index = 0, pixel = 0; index < this.background.length; index += 1, pixel += 4) {
      const luminance = pixels[pixel] * 0.2126 + pixels[pixel + 1] * 0.7152 + pixels[pixel + 2] * 0.0722;
      if (!this.ready) {
        this.background[index] = luminance;
        continue;
      }
      const difference = Math.abs(luminance - this.background[index]);
      const foreground = difference > this.config.pixelDifference;
      const learnRate = foreground ? this.config.foregroundLearnRate : this.config.backgroundLearnRate;
      this.background[index] += (luminance - this.background[index]) * learnRate;
      if (foreground) {
        const weight = Math.min(64, difference) - this.config.pixelDifference + 1;
        changed += 1;
        weightedX += (index % width) * weight;
        totalWeight += weight;
      }
    }

    if (!this.ready) {
      this.ready = true;
      this.status = "camera-live";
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
    if (this.status.includes("blocked") || this.status.includes("unavailable")) return this.pointerSnapshot(now);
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
    this.confidence = 0;
    this.status = "camera-live / learning-background";
  }
}
