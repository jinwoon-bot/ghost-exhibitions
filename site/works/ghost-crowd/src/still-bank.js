export class StillBank {
  constructor(sources) {
    this.sources = sources;
    this.images = new Map();
    this.currentScene = "idle";
    this.previousScene = "idle";
    this.changedAt = 0;
  }

  async load() {
    await Promise.all(Object.entries(this.sources).map(([scene, src]) => this.loadOne(scene, src)));
    return this.images.size;
  }

  loadOne(scene, src) {
    return new Promise((resolve) => {
      const image = new Image();
      image.decoding = "async";
      image.addEventListener("load", () => {
        this.images.set(scene, image);
        resolve(true);
      }, { once: true });
      image.addEventListener("error", () => resolve(false), { once: true });
      image.src = src;
    });
  }

  draw(ctx, state, width, height, now) {
    if (state.scene !== this.currentScene) {
      this.previousScene = this.currentScene;
      this.currentScene = state.scene;
      this.changedAt = now;
    }
    const mix = Math.min(1, (now - this.changedAt) / 720);
    const opacity = state.scene === "departing" ? state.intensity : Math.min(1, state.intensity * 1.18);
    if (mix < 1) this.drawScene(ctx, this.previousScene, state, width, height, now, opacity * (1 - mix));
    this.drawScene(ctx, this.currentScene, state, width, height, now, opacity * mix);
  }

  drawScene(ctx, scene, state, width, height, now, alpha) {
    const image = this.images.get(scene);
    if (!image || alpha <= 0.002) return;
    const coverScale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const breathe = Math.sin(now * 0.00125) * 0.004;
    const pressure = state.gather * 0.028;
    const scale = coverScale * (1.015 + breathe + pressure);
    const renderWidth = image.naturalWidth * scale;
    const renderHeight = image.naturalHeight * scale;
    const trackingOffset = (state.x - 0.5) * width * 0.62;
    const departureSink = scene === "departing" ? (1 - state.intensity) * height * 0.035 : 0;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "screen";
    ctx.filter = `contrast(${1.04 + state.gather * 0.12}) brightness(${0.92 + state.intensity * 0.1})`;
    ctx.drawImage(
      image,
      width / 2 - renderWidth / 2 + trackingOffset,
      height / 2 - renderHeight / 2 + departureSink,
      renderWidth,
      renderHeight,
    );
    ctx.restore();
  }
}
