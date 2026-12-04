const errors = {
  NotAllowedError: "카메라 권한을 허용한 뒤 다시 연결하세요.",
  NotFoundError: "사용 가능한 카메라가 없습니다. USB 연결을 확인하세요.",
  NotReadableError: "카메라를 읽을 수 없습니다. 다른 앱이나 브라우저가 사용 중인지 확인하세요.",
  OverconstrainedError: "카메라 설정을 지원하지 않습니다. 자동 장치로 다시 연결해 보세요.",
  SecurityError: "HTTPS 또는 localhost에서 열어 주세요.",
};
const recoverable = (error) => ["NotFoundError", "OverconstrainedError"].includes(error.name);
const release = (stream) => stream?.getTracks().forEach((track) => track.stop());

export class CameraInput {
  constructor(video, onChange, media = navigator.mediaDevices) {
    this.video = video;
    this.onChange = onChange;
    this.media = media;
    this.status = "off";
    this.generation = 0;
    this.enabled = false;
  }

  notify(status, message, details = {}) {
    this.status = status;
    this.onChange?.({ status, message, ...details });
  }

  async devices() {
    if (!this.media?.enumerateDevices) return [];
    return (await this.media.enumerateDevices()).filter((device) => device.kind === "videoinput");
  }

  stop({ notify = true } = {}) {
    this.enabled = false;
    this.generation += 1;
    const stream = this.video.srcObject;
    this.video.srcObject = null;
    release(stream);
    if (notify) this.notify("off", "카메라가 꺼져 있습니다. 마우스로 체험할 수 있습니다.");
  }

  async open({ cameraId, cameraWidth, cameraFps }, generation) {
    const size = cameraWidth ? { width: { ideal: cameraWidth }, height: { ideal: Math.round(cameraWidth * 9 / 16) } } : {};
    const device = cameraId ? { deviceId: { exact: cameraId } } : {};
    const request = (video) => this.media.getUserMedia({ audio: false, video });
    try {
      return { stream: await request({ ...device, ...size, frameRate: { ideal: cameraFps } }), fallback: false };
    } catch (error) {
      if (generation !== this.generation) return null;
      if (!recoverable(error)) throw error;
      if (cameraId && error.name === "OverconstrainedError") {
        try {
          return { stream: await request(device), fallback: false };
        } catch (selectedError) {
          if (generation !== this.generation) return null;
          if (!recoverable(selectedError)) throw selectedError;
        }
      }
      return { stream: await request(true), fallback: Boolean(cameraId) };
    }
  }

  async start(settings) {
    this.stop({ notify: false });
    this.enabled = true;
    const generation = this.generation;
    if (!this.media?.getUserMedia) {
      this.notify("unsupported", "카메라를 사용할 수 없습니다. HTTPS나 localhost에서 열어 주세요.");
      return false;
    }
    this.notify("connecting", "카메라 연결 중입니다. 권한 요청이 뜨면 허용하세요.");
    let stream;
    try {
      const result = await this.open(settings, generation);
      if (!result) return false;
      ({ stream } = result);
      if (generation !== this.generation) {
        release(stream);
        return false;
      }
      const track = stream.getVideoTracks()[0];
      if (!track) throw new DOMException("Missing video track", "NotFoundError");
      this.video.srcObject = stream;
      track.addEventListener("ended", () => this.disconnect(generation), { once: true });
      await this.video.play();
      if (generation !== this.generation) return false;
      if (track.readyState === "ended") {
        this.disconnect(generation);
        return false;
      }
      this.notify("live", result.fallback ? "선택한 카메라가 없어 기본 카메라로 연결했습니다." : "카메라가 연결됐습니다.",
        { label: track.label, settings: track.getSettings?.() ?? {}, fallback: result.fallback });
      return true;
    } catch (error) {
      release(stream);
      if (generation !== this.generation) return false;
      this.video.srcObject = null;
      this.notify("error", errors[error.name] ?? "카메라 연결에 실패했습니다. 장치를 확인하고 다시 연결하세요.", { error: error.name });
      return false;
    }
  }

  disconnect(generation) {
    if (generation !== this.generation) return;
    this.stop({ notify: false });
    this.enabled = true;
    this.notify("disconnected", "카메라 연결이 끊겼습니다. USB를 다시 연결하거나 다른 카메라를 선택하세요.");
  }
}
