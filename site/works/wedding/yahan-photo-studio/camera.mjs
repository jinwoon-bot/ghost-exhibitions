const failures = {
  NotAllowedError: '카메라 접근 권한을 확인하세요.',
  NotFoundError: '선택한 카메라를 찾을 수 없습니다.',
  NotReadableError: '카메라를 읽을 수 없습니다. 다른 앱의 카메라 사용 여부를 확인하세요.',
  SecurityError: '카메라는 HTTPS 또는 localhost에서 사용할 수 있습니다.',
};
const qualityRequests = {
  auto:{width:1280,height:720,rate:30},
  balanced:{width:960,height:540,rate:24},
  low:{width:640,height:480,rate:15},
};

export class ExhibitionCamera {
  constructor(video, notify) {
    this.video = video;
    this.notify = notify;
    this.generation = 0;
    this.attempts = 0;
    this.frames = [];
    this.state = 'off';
    this.frameId = 0;
  }

  report(state, message = '') {
    this.state = state;
    this.notify(message);
  }

  async start(deviceId, retry = false, quality = this.quality ?? 'auto') {
    this.stop();
    if (!retry) this.attempts = 0;
    this.deviceId = deviceId;
    this.quality = quality;
    const generation = this.generation;
    this.report('connecting');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'SecurityError');
      const device = deviceId ? {deviceId:{exact:deviceId}} : {};
      const request = qualityRequests[quality] ?? qualityRequests.auto;
      const ideal = {...device,width:{ideal:request.width},height:{ideal:request.height},frameRate:{ideal:request.rate}};
      const stream = await navigator.mediaDevices.getUserMedia({audio:false,video:ideal}).catch(error => {
        if (error.name !== 'OverconstrainedError' || generation !== this.generation) throw error;
        return navigator.mediaDevices.getUserMedia({audio:false,video:Object.keys(device).length ? device : true});
      });
      if (generation !== this.generation) { stream.getTracks().forEach(track=>track.stop()); return false; }
      this.stream = stream;
      this.track = stream.getVideoTracks()[0];
      this.track.addEventListener('ended', () => {
        if (generation === this.generation) this.interrupt('카메라 연결이 끊겼습니다.');
      }, {once:true});
      this.video.srcObject = stream;
      await this.video.play();
      if (generation !== this.generation) return false;
      this.since = performance.now();
      this.report('live');
      this.queue(generation);
      return true;
    } catch(error) {
      if (generation !== this.generation) return false;
      const message = failures[error.name] ?? `카메라 오류 · ${error.message}`;
      if (retry && !['SecurityError','NotAllowedError'].includes(error.name)) this.interrupt(message);
      else { this.stop(); this.report('error',message); }
      return false;
    }
  }

  interrupt(message) {
    this.stop();
    if (this.attempts >= 3) { this.report('error',`${message} ‘카메라 다시 연결’을 누르세요.`); return; }
    this.retryAt = performance.now() + 1200*(1+this.attempts);
    this.report('recovering',`${message} 자동 재연결 중입니다.`);
  }

  queue(generation) {
    if (!this.video.requestVideoFrameCallback) return;
    this.callback = this.video.requestVideoFrameCallback((at,meta) => {
      if (generation !== this.generation) return;
      this.receive(at,meta.mediaTime);
      this.queue(generation);
    });
  }

  receive(at, mediaTime) {
    if (this.video.readyState < 2 || this.track?.muted || mediaTime <= (this.mediaTime ?? -1)) return;
    if (this.frames.length > 1 && at-this.frames[0] > 1000) this.attempts = 0;
    this.mediaTime = mediaTime;
    this.frameId++;
    this.lastFrame = at;
    this.frames.push(at);
    while (this.frames.length>1 && this.frames[0]<at-1700) this.frames.shift();
  }

  tick(at) {
    if (this.state === 'recovering' && at >= this.retryAt) {
      this.attempts++;
      void this.start(this.deviceId,true);
    }
    if (this.state !== 'live') return;
    const since=this.lastFrame ?? this.since;
    if (!this.video.requestVideoFrameCallback || at-since>210) this.receive(at,this.video.currentTime);
    if (at-(this.lastFrame ?? this.since)>1800) this.interrupt('카메라 영상 수신이 멈췄습니다.');
  }

  flowing(at) { return this.state === 'live' && !this.track?.muted && this.lastFrame !== null && at-this.lastFrame<650; }
  fps() { return this.frames.length < 3 ? 0 : 1000*(this.frames.length-1)/(this.frames.at(-1)-this.frames[0]); }

  stop() {
    this.generation++;
    this.stream?.getTracks().forEach(track=>track.stop());
    this.stream = this.track = null;
    if (this.callback !== undefined) this.video.cancelVideoFrameCallback?.(this.callback);
    this.callback = undefined;
    this.video.srcObject = null;
    this.frames.length = 0;
    this.lastFrame = this.mediaTime = null;
  }
}
