import {Cameras} from './cameras.mjs';
import {LiftDecision,PersonTracker,PhoneTracker,makeReference,phoneSample,profileMatches,referenceSeparation} from './detection.mjs?v=arm-hold';

function noPerson(reason) {
  return {detected:false,count:0,landmarks:null,size:0,confidence:0,
    gesture:{available:false,confidence:0,since:null,reason}};
}

export class Sensors {
  constructor(person,phone,settings,save) {
    this.cameras=new Cameras(person,phone);
    this.settings=settings;this.save=save;
    this.personTracker=new PersonTracker();this.phoneTracker=new PhoneTracker();this.decision=new LiftDecision();
    this.pose=null;this.poseMessage='MediaPipe 대기';this.lastPoseError='';this.poseFailures=0;
    this.person=noPerson('카메라 대기');
    this.phone=this.phoneTracker.update(null,null,0);
    this.result={confirmed:false,path:'',reason:'카메라 시작 대기'};
    this.calibrationMessage='전화기 거치대를 지정한 뒤 두 상태를 저장하세요.';
  }
  connect(){
    this.personTracker.reset();this.phoneTracker.reset();this.decision.reset();
    this.person=noPerson('카메라 변경 후 관절 대기');this.phone=this.phoneTracker.update(null,null,0);
    this.clearCapture('카메라를 바꾸면 현재 보정이 같은 장치인지 확인합니다.');
    return this.cameras.connect(this.settings);
  }
  clearCapture(message){
    this.calibration=null;this.calibrationMessage=message;
  }
  get profile(){
    const {roi,phoneProfile}=this.settings;
    return profileMatches(phoneProfile,this.cameras.phoneKey,roi)?phoneProfile:null;
  }
  get profileStatus(){
    if(this.profile?.up)return '내려놓음 + 들어 올림 사용 중';
    if(this.profile)return '내려놓음 저장됨 · 들어 올림 필요';
    return this.settings.phoneProfile?'저장값 대기 · 다른 카메라, 영상 크기 또는 영역':'두 기준 미저장';
  }
  capture(kind,at){
    const camera=this.cameras.phoneKey;
    if(!camera){this.clearCapture('전화기 카메라 연결과 프레임을 먼저 확인하세요.');return;}
    if(kind==='up'&&!this.profile?.down){this.clearCapture('수화기 내려놓음 기준을 먼저 저장하세요.');return;}
    this.calibration={kind,camera,roi:{...this.settings.roi},started:at,samples:[]};
    this.calibrationMessage=kind==='down'?'수화기가 놓인 채로 잠시 움직이지 마세요.':'수화기를 영역 밖으로 들어 올린 채 잠시 멈추세요.';
  }
  finishCapture(sample,at){
    const work=this.calibration;
    if(!work)return;
    if(work.camera!==this.cameras.phoneKey||Object.keys(work.roi).some(key=>work.roi[key]!==this.settings.roi[key])){
      this.clearCapture('장치 또는 영역이 바뀌었습니다. 다시 촬영하세요.');return;
    }
    if(sample)work.samples.push(sample);
    const elapsed=at-work.started;
    if(elapsed<1000||(work.samples.length<6&&elapsed<2200))return;
    const {reference,reason}=makeReference(work.samples);
    if(!reference){this.clearCapture(reason);return;}
    const down=work.kind==='down'?reference:this.profile?.down;
    const up=work.kind==='up'?reference:null;
    if(up&&referenceSeparation(down,up)<6){
      this.clearCapture('두 상태가 너무 비슷합니다. 거치대 중앙과 수화기 윤곽을 영역에 넣고 다시 촬영하세요.');return;
    }
    this.settings.phoneProfile={version:1,camera:work.camera,roi:work.roi,down,up};
    this.save();this.phoneTracker.reset();this.decision.reset();
    this.clearCapture(up?'두 상태가 저장됐습니다. 수화기를 내려놓고 진단 테스트를 하세요.':'내려놓음 저장 완료 · 수화기를 들고 두 번째 기준을 저장하세요.');
  }
  updatePerson(frame,at,locked){
    if(!frame){
      this.person=this.personTracker.update([],{at,locked});
      this.person.gesture.reason='관객 카메라 프레임 없음';
      return;
    }
    if(!frame.fresh)return;
    if(!this.pose||frame.light.brightness<7||frame.light.contrast<4){
      this.person=this.personTracker.update([],{at,locked});
      this.person.gesture.reason=this.pose?'관객 카메라의 밝기·대비 부족':this.poseMessage;
      return;
    }
    let poses=[];
    try{
      poses=this.pose.detectForVideo(this.cameras.poseInput(frame),at).landmarks??[];
      this.lastPoseError='';this.poseFailures=0;
    }catch(error){
      if(++this.poseFailures>=3)this.lastPoseError='관절 분석 오류: '+error.message;
    }
    const {minSize,armSensitivity,roi}=this.settings;
    this.person=this.personTracker.update(poses,{at,locked,minSize,sensitivity:armSensitivity,quality:frame.light.confidence,
      aspect:frame.sourceWidth/frame.sourceHeight,zone:this.cameras.one?{x:roi.x+roi.w/2}:null});
    if(this.lastPoseError)this.person.gesture.reason=this.lastPoseError;
  }
  tick(at,{active,locked,present,scanPose=true}){
    const camera=this.cameras.sample(0,at), phoneCamera=this.cameras.sample(1,at);
    if(scanPose)this.updatePerson(camera,at,locked);
    const sample=phoneCamera?.fresh?phoneSample(phoneCamera,this.settings.roi):null;
    this.finishCapture(sample,at);
    if(sample||!phoneCamera)this.phone=this.phoneTracker.update(sample,this.profile,at,this.settings.liftThr);
    if(this.settings.phoneProfile&&!this.profile&&phoneCamera)this.phone.reason=this.profileStatus;
    this.result=this.decision.update({at,active:active&&!this.calibration,phone:this.phone,gesture:this.person.gesture,
      mode:this.settings.liftMode,hold:this.settings.holdMs,present});
    this.lighting={person:camera?.light,phone:phoneCamera?.light,roi:sample?.light??(phoneCamera?this.lighting?.roi:null)};
  }
}
