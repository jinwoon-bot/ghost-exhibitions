import {frameLimit,lightMetrics} from './detection.mjs';

const describeError = error => ({
  NotAllowedError:'카메라 권한 거부', NotFoundError:'선택한 카메라를 찾을 수 없음',
  NotReadableError:'카메라가 분리됐거나 다른 프로그램에서 사용 중',
  OverconstrainedError:'선택한 카메라의 영상 모드를 사용할 수 없음',
})[error?.name]??(error?.message||'카메라 연결 실패');
const stop = stream => stream?.getTracks().forEach(track=>track.stop());
const makeCanvas = (width,height) => Object.assign(document.createElement('canvas'),{width,height});

export class Cameras {
  constructor(person,phone,media=navigator.mediaDevices) {
    this.media=media;this.revision=0;this.one=true;
    this.feeds=[person,phone].map(video=>{
      const canvas=makeCanvas(96,72);
      Object.assign(video,{muted:true,playsInline:true});
      return {video,canvas,context:canvas.getContext('2d',{willReadFrequently:true}),message:'연결 대기',
        frameAt:-Infinity,serial:0,used:0,frame:null,source:null,settings:null,requested:''};
    });
    this.poseCanvas=makeCanvas(480,360);
    this.poseContext=this.poseCanvas.getContext('2d');
  }
  close() {
    ++this.revision;
    const streams=new Set(this.feeds.map(feed=>feed.video.srcObject));
    this.feeds.forEach(feed=>{
      if(feed.callback!==undefined)feed.video.cancelVideoFrameCallback?.(feed.callback);
      feed.video.pause();feed.video.srcObject=null;
      Object.assign(feed,{frameAt:-Infinity,frame:null,source:null,settings:null,callback:undefined,
        used:0,serial:0,lastTime:null,message:'연결 중'});
    });
    streams.forEach(stop);
  }
  async connect({personCam='',phoneCam='',cameraMode='one'}={}) {
    this.close();
    const revision=this.revision;
    this.one=cameraMode==='one'||personCam===phoneCam;
    const open=async(requested,feeds)=>{
      let stream;
      try{
        if(!this.media?.getUserMedia)throw Error('카메라 API가 없습니다 · HTTPS 또는 localhost에서 여세요');
        stream=await this.media.getUserMedia({audio:false,video:{width:{ideal:640},height:{ideal:480},
          ...(requested?{deviceId:{exact:requested}}:{})}});
        if(this.revision!==revision){stop(stream);return;}
        const track=stream.getVideoTracks()[0];
        if(!track)throw Error('영상 트랙 없음');
        for(const feed of feeds){
          feed.requested=requested;feed.source=track;feed.settings=track.getSettings();
          feed.video.srcObject=stream;
        }
        await Promise.all(feeds.map(async feed=>{
          try{
            await feed.video.play();
            if(this.revision!==revision||feed.video.srcObject!==stream)return;
            feed.message='프레임 대기';
            if(feed.video.requestVideoFrameCallback)this.watch(feed,revision);
          }catch(error){
            if(this.revision===revision)feed.message=describeError(error);
          }
        }));
      }catch(error){
        stop(stream);
        if(this.revision===revision)feeds.forEach(feed=>feed.message=describeError(error));
      }
    };
    if(this.one)await open(personCam,this.feeds);
    else await Promise.all([open(personCam,[this.feeds[0]]),open(phoneCam,[this.feeds[1]])]);
  }
  watch(feed,revision){
    feed.callback=feed.video.requestVideoFrameCallback(now=>{
      if(revision!==this.revision)return;
      feed.frameAt=now;feed.serial++;
      this.watch(feed,revision);
    });
  }
  sample(index,now) {
    const feed=this.feeds[index],v=feed.video;
    if(!feed.source||feed.source.readyState!=='live'||feed.source.muted||v.readyState<2||!v.videoWidth)return null;
    if(!v.requestVideoFrameCallback&&feed.lastTime!==v.currentTime){
      feed.lastTime=v.currentTime;feed.frameAt=now;feed.serial++;
    }
    if(now-feed.frameAt>frameLimit)return null;
    if(feed.serial===feed.used)return feed.frame?{...feed.frame,fresh:false}:null;
    feed.used=feed.serial;
    const {width,height}=feed.canvas;
    feed.context.drawImage(v,0,0,width,height);
    const rgba=feed.context.getImageData(0,0,width,height).data;
    const pixels=new Uint8Array(width*height);
    for(let i=0,j=0;i<rgba.length;i+=4,j++)pixels[j]=Math.round(rgba[i]*.2126+rgba[i+1]*.7152+rgba[i+2]*.0722);
    feed.frame={width,height,pixels,sourceWidth:v.videoWidth,sourceHeight:v.videoHeight,light:lightMetrics(pixels)};
    return {...feed.frame,fresh:true};
  }
  poseInput(frame){
    const input=this.feeds[0].video;
    const dark=frame.light.brightness<56&&frame.light.contrast>=4;
    const gain=dark?Math.min(3.3,73/Math.max(17,frame.light.brightness),205/Math.max(1,frame.light.high)):1;
    const scale=Math.min(1,480/Math.max(frame.sourceWidth,frame.sourceHeight));
    if(scale===1&&gain<1.12)return input;
    const width=Math.round(frame.sourceWidth*scale),height=Math.round(frame.sourceHeight*scale);
    if(this.poseCanvas.width!==width||this.poseCanvas.height!==height){
      this.poseCanvas.width=width;this.poseCanvas.height=height;
    }
    this.poseContext.filter=gain>=1.12?`brightness(${gain})`:'none';
    this.poseContext.drawImage(input,0,0,width,height);
    return this.poseCanvas;
  }
  status(index,now){
    const feed=this.feeds[index];
    if(!feed.source)return feed.message;
    if(feed.source.readyState!=='live')return '카메라 연결 끊김';
    if(feed.source.muted||feed.serial&&now-feed.frameAt>frameLimit)return '카메라 프레임 끊김';
    const frame=feed.frame;
    return frame?`연결 ${frame.sourceWidth}×${frame.sourceHeight}`:feed.message;
  }
  get phoneKey(){
    const {settings,video,requested}=this.feeds[1];
    const id=settings?.deviceId||requested;
    if(!settings||!id||!video.videoWidth||!video.videoHeight)return null;
    return JSON.stringify([id,video.videoWidth,video.videoHeight,settings.facingMode??'']);
  }
}
