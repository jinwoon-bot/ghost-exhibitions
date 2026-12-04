import { defaults, sanitizeSettings, saveSettings, tuningGroups } from "./operator-settings.js";

const byId = (id) => document.getElementById(id);

export class OperatorPanel {
  constructor(camera, tracker, settings, apply, onConnect = null) {
    this.camera = camera;
    this.tracker = tracker;
    this.settings = settings;
    this.apply = apply;
    this.element = byId("operator");
    this.preview = byId("camera-preview");
    this.previewContext = this.preview.getContext("2d");
    this.status = byId("camera-status");
    this.region = byId("camera-region");
    this.message = "";
    this.deviceRequest = 0;
    this.createTuningControls();
    this.updateInputs();

    this.element.addEventListener("change", (event) => this.change(event.target));
    byId("operator-close").addEventListener("click", () => this.show(false));
    byId("camera-connect").addEventListener("click", () => {
      if (onConnect) onConnect();
      else void this.camera.start(this.settings);
    });
    byId("camera-stop").addEventListener("click", () => this.camera.stop());
    byId("camera-refresh").addEventListener("click", () => void this.refreshDevices());
    byId("capture-background").addEventListener("click", () => this.tracker.recaptureBackground());
    byId("operator-reset").addEventListener("click", () => {
      this.updateSettings(defaults);
      void this.refreshDevices();
    });
    this.onDeviceChange = () => {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => void this.refreshDevices(true), 300);
    };
    this.camera.media?.addEventListener?.("devicechange", this.onDeviceChange);
    addEventListener("pagehide", (event) => {
      clearTimeout(this.reconnectTimer);
      if (!event.persisted) this.camera.media?.removeEventListener?.("devicechange", this.onDeviceChange);
    });
  }

  createTuningControls() {
    for (const [heading, controls] of tuningGroups) {
      const group = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = heading;
      group.append(legend);
      for (const [id, title, min, max, step] of controls) {
        const label = document.createElement("label");
        label.textContent = title;
        const input = document.createElement("input");
        Object.assign(input, { id, type: "number", min, max, step });
        label.append(input);
        group.append(label);
      }
      byId("operator-tuning").append(group);
    }
  }

  setGhosts(assets) {
    for (const key of ["ghost1", "ghost2", "ghost3"]) {
      byId(key).replaceChildren(...assets.map(({ id, title }) => new Option(title, id)));
    }
    this.updateInputs();
  }

  linkVideoInputs(assets, useVideo) {
    const root = byId("asset-inputs");
    root.replaceChildren();
    for (const asset of assets) {
      const label = document.createElement("label");
      label.textContent = asset.title;
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "video/mp4,video/webm,.mp4,.webm";
      label.append(input);
      input.addEventListener("change", () => {
        const file = input.files[0];
        if (!file || !useVideo(asset.id, file)) return;
        byId("asset-status").textContent = `${asset.title} · ${file.name} 재생 소스로 선택됨`;
      });
      root.append(label);
    }
  }

  change(input) {
    const key = input.id;
    if (!Object.hasOwn(defaults, key)) return;
    const value = input.type === "checkbox" ? input.checked
      : typeof defaults[key] === "number" ? (input.value === "" ? this.settings[key] : Number(input.value))
      : input.value;
    this.updateSettings({ ...this.settings, [key]: value });
    if (["cameraId", "cameraWidth", "cameraFps"].includes(key)) {
      byId("operator-save").textContent = "장치 설정을 적용하려면 카메라 연결·변경을 누르세요.";
    }
  }

  updateSettings(values) {
    const old = this.settings;
    this.settings = sanitizeSettings(values);
    this.apply(this.settings, old);
    this.updateInputs();
    byId("operator-save").textContent = saveSettings(this.settings)
      ? "설정이 이 브라우저에 저장됐습니다." : "이 브라우저에서 설정 저장을 사용할 수 없습니다.";
  }

  updateInputs() {
    const select = byId("cameraId");
    if (this.settings.cameraId && !Array.from(select.options).some((option) => option.value === this.settings.cameraId)) {
      select.add(new Option("저장된 카메라 · 연결 확인", this.settings.cameraId));
    }
    for (const [key, value] of Object.entries(this.settings)) {
      const input = byId(key);
      if (input.type === "checkbox") input.checked = value;
      else if (input.options?.length && !Array.from(input.options).some((option) => option.value === String(value))) {
        input.value = input.options[0].value;
      } else input.value = value;
    }
    const { cropTop, cropRight, cropBottom, cropLeft } = this.settings;
    this.region.style.inset = `${cropTop}% ${cropRight}% ${cropBottom}% ${cropLeft}%`;
  }

  async refreshDevices(reconnect = false) {
    const request = ++this.deviceRequest;
    try {
      const devices = (await this.camera.devices()).filter(({ deviceId }) => deviceId && deviceId !== "default");
      if (request !== this.deviceRequest) return;
      byId("cameraId").replaceChildren(new Option("시스템 기본", ""),
        ...devices.map((device, index) => new Option(device.label || `카메라 ${index + 1}`, device.deviceId)));
      this.updateInputs();
      if (reconnect && this.camera.enabled && this.camera.status === "disconnected"
        && devices.some(({ deviceId }) => !this.settings.cameraId || deviceId === this.settings.cameraId)) {
        void this.camera.start(this.settings);
      }
    } catch {
      if (request === this.deviceRequest) byId("operator-save").textContent = "카메라 목록을 가져오지 못했습니다.";
    }
  }

  cameraChanged(info) {
    const { width, height, frameRate } = info.settings ?? {};
    const size = width && height ? `${width} × ${height}` : "";
    const fps = frameRate ? `${Math.round(frameRate)} fps` : "";
    const connection = [info.label, size, fps].filter(Boolean).join(" · ");
    this.message = [info.message, connection].filter(Boolean).join(" ");
    if (info.status === "live" || info.status === "disconnected") void this.refreshDevices();
  }

  show(open) {
    this.element.hidden = !open;
    if (open) {
      this.element.focus();
      void this.refreshDevices();
    }
  }

  render(now) {
    if (this.element.hidden) return;
    const messages = {
      learning: "빈 화면을 학습 중입니다. 잠시 통로를 비워 주세요.",
      stalled: "카메라 영상이 멈췄습니다. 케이블이나 다른 앱을 확인하고 다시 연결하세요.",
    };
    const message = [this.message, messages[this.tracker.status]].filter(Boolean).join(" ");
    if (this.status.textContent !== message) this.status.textContent = message;
    if (now - (this.lastPreview ?? 0) < 100) return;
    this.lastPreview = now;
    const { width, height } = this.preview;
    const video = this.camera.video;
    const ctx = this.previewContext;
    ctx.fillStyle = "#151d27";
    ctx.fillRect(0, 0, width, height);
    if (video.readyState < 2 || !video.srcObject) return;
    ctx.save();
    if (this.settings.mirrorCamera) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, width, height);
    ctx.restore();
  }
}
