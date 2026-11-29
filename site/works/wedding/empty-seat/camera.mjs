const requests = {
  hd: {width: {exact: 1280}, height: {exact: 720}, frameRate: {ideal: 30, min: 24}},
  sd: {width: {exact: 640}, height: {exact: 480}, frameRate: {ideal: 15, min: 12}},
  native: {},
};
const messages = {
  NotAllowedError: '카메라 접근이 거부되었습니다. 브라우저 권한을 확인하세요.',
  NotFoundError: '선택한 카메라를 찾을 수 없습니다.',
  NotReadableError: '카메라를 읽을 수 없습니다. 다른 앱이 사용 중인지 확인하세요.',
  OverconstrainedError: '카메라가 요청한 모드를 지원하지 않습니다.',
  SecurityError: '현재 주소에서 카메라를 열 수 없습니다. localhost 또는 HTTPS로 실행하세요.',
};

export class CameraInput {
  constructor(video, report, frame) {
    this.video = video;
    this.report = report;
    this.frame = frame;
    this.generation = 0;
    this.callback = null;
    this.poll = null;
    this.lastFrame = 0;
    this.lastMediaTime = -1;
    this.samples = [];
  }

  async devices() {
    return (await navigator.mediaDevices?.enumerateDevices() ?? []).filter(device => device.kind === 'videoinput');
  }

  async start(deviceId, quality) {
    this.stop();
    const generation = this.generation;
    const options = {auto: ['hd', 'sd', 'native'], hd: ['hd', 'sd', 'native'], sd: ['sd', 'native'], native: ['native']};
    this.report({status: 'requesting'});
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'SecurityError');
      let stream;
      const tried = [];
      for (const mode of options[quality]) {
        tried.push(mode);
        const constraints = {...requests[mode], ...(deviceId ? {deviceId: {exact: deviceId}} : {})};
        try {
          stream = await navigator.mediaDevices.getUserMedia({audio: false, video: Object.keys(constraints).length ? constraints : true});
          break;
        } catch (error) {
          if (generation !== this.generation) return;
          if (mode === 'native' || !['OverconstrainedError', 'NotReadableError', 'AbortError'].includes(error.name)) throw error;
        }
      }
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      this.video.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      this.info = {requested: tried, actual: track.getSettings(), label: track.label};
      track.addEventListener('ended', () => {
        if (generation !== this.generation) return;
        this.stop();
        this.report({status: 'lost', message: '카메라 연결이 끊겼습니다. 다시 연결하면 자동으로 시도합니다.'});
      });
      await this.video.play();
      if (generation !== this.generation) return;
      this.report({status: 'live', ...this.info});
      this.queue(generation);
      if (this.video.requestVideoFrameCallback) {
        this.poll = setInterval(() => {
          if (generation === this.generation && performance.now() - this.lastFrame > 160) this.capture(this.video.currentTime);
        }, 120);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      this.report({status: error.name === 'NotFoundError' ? 'lost' : 'error', message: messages[error.name] ?? `카메라 오류 · ${error.message}`});
    }
  }

  queue(generation) {
    const update = (_, meta) => {
      if (generation !== this.generation) return;
      this.capture(meta?.mediaTime ?? this.video.currentTime);
      if (generation === this.generation) this.queue(generation);
    };
    this.callback = this.video.requestVideoFrameCallback ? this.video.requestVideoFrameCallback(update) : requestAnimationFrame(update);
  }

  capture(mediaTime) {
    if (this.video.readyState < 2 || mediaTime <= this.lastMediaTime) return;
    const time = performance.now();
    this.lastMediaTime = mediaTime;
    this.lastFrame = time;
    this.samples.push(time);
    while (this.samples.length > 1 && this.samples[0] < time - 1800) this.samples.shift();
    this.frame(time);
  }

  fps() {
    if (this.samples.length < 3) return 0;
    return 1000 * (this.samples.length - 1) / (this.samples.at(-1) - this.samples[0]);
  }

  stop() {
    this.generation++;
    clearInterval(this.poll);
    this.poll = null;
    if (this.callback !== null) {
      if (this.video.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.callback);
      else cancelAnimationFrame(this.callback);
    }
    this.callback = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.info = null;
    this.lastFrame = 0;
    this.lastMediaTime = -1;
    this.samples = [];
  }
}
