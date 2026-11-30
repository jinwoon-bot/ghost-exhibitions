const nameOf=error=>error?.name==='NotAllowedError'?'장치 권한 거부':
  error?.name==='NotFoundError'?'선택 장치 없음':error?.message||'연결 오류';

export class AudioOutput {
  constructor(context) {
    this.context=context;
    this.supported=typeof context.setSinkId==='function';
    this.actual='';
    this.message=this.supported?'기본 출력':'출력 장치 선택 미지원 · 운영체제 기본 출력 사용';
    this.tail=Promise.resolve();
    this.revision=0;
  }
  select(id) {
    const revision=++this.revision;
    const requested=id||'';
    this.tail=this.tail.catch(()=>{}).then(async()=>{
      if(revision!==this.revision)return;
      if(!this.supported)return;
      try{
        if(requested||this.actual!==requested)await this.context.setSinkId(requested);
        this.actual=requested;
        this.message=requested?'선택 장치 연결':'기본 출력';
      }catch(error){
        try{
          await this.context.setSinkId('');
          this.actual='';
          this.message=`${nameOf(error)} · 기본 출력으로 전환`;
        }catch(fallback){
          this.message=`${nameOf(error)} · 기본 출력도 실패 (${nameOf(fallback)})`;
        }
      }
    });
    return this.tail;
  }
}

export class VoiceGraph {
  constructor(context,output) {
    this.context=context;this.output=output;this.connections=new WeakMap();
    this.current=null;
  }
  attach(media,volume) {
    let route=this.connections.get(media);
    if(!route){
      const gain=this.context.createGain();
      const meter=this.context.createAnalyser();
      meter.fftSize=512;
      const source=this.context.createMediaElementSource(media);
      source.connect(gain);gain.connect(meter);
      route={gain,meter,samples:new Float32Array(512)};
      this.connections.set(media,route);
    }
    route.gain.gain.value=volume;
    if(route!==this.current){
      this.detach();
      route.meter.connect(this.output);
      this.current=route;
    }
    return route.gain;
  }
  detach() {
    this.current?.meter.disconnect();
    this.current=null;
  }
  level() {
    if(!this.current)return 0;
    const {meter,samples}=this.current;
    meter.getFloatTimeDomainData(samples);
    return Math.sqrt(samples.reduce((sum,value)=>sum+value*value,0)/samples.length);
  }
}
