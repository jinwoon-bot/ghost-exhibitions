export class PoseCamera {
  constructor(onPoses) {
    this.onPoses = onPoses;
    this.status = "idle";
    this.epoch = 0;
    this.lastFrameAt = -Infinity;
    this.lastVideoTime = -1;
  }

  start() {
    if (this.worker || this.status === "error") return;
    try {
      this.worker = new Worker(new URL("./pose-worker.js", import.meta.url));
      this.worker.onmessage = ({ data }) => {
        if (data.type === "ready") this.status = "ready";
        if (data.type === "error") this.fail();
        if (data.type === "poses") {
          this.busy = false;
          if (data.epoch === this.epoch) this.onPoses(data.poses, performance.now());
        }
      };
      this.worker.onerror = () => this.fail();
      this.status = "loading";
      this.worker.postMessage({ type: "init" });
    } catch {
      this.fail();
    }
  }

  fail() {
    this.stop();
    this.status = "error";
  }

  stop() {
    this.epoch += 1;
    this.worker?.terminate();
    this.worker = null;
    this.busy = false;
    this.status = "idle";
  }

  reset() {
    this.epoch += 1;
    this.lastVideoTime = -1;
  }

  async sample(video, settings, now) {
    if (this.status !== "ready" || this.busy || now - this.lastFrameAt < 83
      || video.readyState < 2 || video.currentTime === this.lastVideoTime) return;
    this.busy = true;
    this.lastFrameAt = now;
    this.lastVideoTime = video.currentTime;
    const epoch = this.epoch;
    const width = video.videoWidth;
    const height = video.videoHeight;
    try {
      const left = settings.mirrorCamera ? settings.cropRight : settings.cropLeft;
      const bitmap = await createImageBitmap(video, Math.floor(width * left / 100),
        Math.floor(height * settings.cropTop / 100),
        Math.floor(width * (1 - (settings.cropLeft + settings.cropRight) / 100)),
        Math.floor(height * (1 - (settings.cropTop + settings.cropBottom) / 100)),
        { resizeWidth: 384, resizeHeight: 216, resizeQuality: "low" });
      if (epoch !== this.epoch) {
        bitmap.close();
        this.busy = false;
        return;
      }
      this.worker.postMessage({ type: "frame", bitmap, time: now, epoch }, [bitmap]);
    } catch {
      if (epoch === this.epoch) this.fail();
    }
  }
}
