import {buildSeatReference,matchesCamera,seatedSample} from './seat-reference.mjs';

export class SeatCalibration {
  constructor(applyReference) {
    this.applyReference=applyReference;
    this.reset();
  }

  reset() {
    this.phase='empty';
    this.samples=[];
    this.recordingAt=null;
    this.reference=null;
    this.trial='vacate';
    this.message='';
  }

  cancel(calibrated) {
    this.reset();
    this.phase=calibrated?'seated':'empty';
  }

  startRecording(time) {
    this.samples=[];
    this.recordingAt=time;
    this.message='착석 기록 중 · 약 2–3초 동안 가급적 움직이지 마세요.';
  }

  use(reference) {
    this.reference=reference;
    this.recordingAt=null;
    this.phase='trial';
    this.trial='vacate';
    this.message='';
    this.applyReference(reference);
  }

  observe(value,time) {
    if(!value.calibrated){
      if(this.phase!=='empty')this.reset();
      return;
    }
    if(this.phase==='empty')this.phase='seated';
    if(this.recordingAt!==null){
      const sample=value.frames&&value.pose?.at>=this.recordingAt?seatedSample(value.pose.primary,value.occupancy,value.roi):null;
      if(!sample)this.samples=[];
      else if(this.samples.at(-1)?.at!==value.pose.at){
        this.samples.push({...sample,at:value.pose.at});
        this.samples=this.samples.filter(item=>value.pose.at-item.at<=3300);
      }
      const reference=buildSeatReference(this.samples,value.geometry);
      if(reference)this.use(reference);
      else if(time-this.recordingAt>5600){
        this.recordingAt=null;
        this.message='착석 기록에 실패했습니다. 의자 영역, 사람·전경 표시와 조명을 확인하고 같은 자세를 유지한 채 다시 누르세요.';
      }
    }
    if(this.phase!=='trial'||value.occupancy?.suspended)return;
    const occupied=value.occupancy;
    const empty=occupied?.state==='empty'&&Number.isFinite(occupied.raw)&&occupied.raw<.12&&!value.pose?.inChair;
    if(this.trial==='vacate'&&empty)this.trial='sit';
    else if(this.trial==='sit'&&occupied?.entryValid&&occupied.method==='reference-hybrid')this.trial='leave';
    else if(this.trial==='leave'&&(occupied?.departed||empty))this.trial='passed';
  }
}

const steps={empty:'1 / 3',seated:'2 / 3',trial:'3 / 3',complete:'완료'};
const trialMessages={vacate:'등록에 사용한 관객이 먼저 의자에서 일어나 카메라 영역을 비우세요.',sit:'다시 앉아 등록된 착석 기준으로 확인되는지 시험하세요.',
  leave:'착석 확인 성공. 자리에서 일어난 뒤 이탈을 확인하세요.',passed:'착석과 이탈 확인 성공. 이름을 지정해 보정을 저장하세요.'};

export function createCalibration(node,{beginEmpty,applyReference,commitReference,getSavedReference,record}) {
  const state=new SeatCalibration(applyReference);
  let latest;
  const reset=()=>{state.reset();applyReference(null);refresh();};
  function refresh(){
    const {phase,message,trial,recordingAt}=state;
    const recording=recordingAt!==null;
    const poseAvailable=latest?.poseReady&&!latest.occupancyOnly;
    const poseHelp=latest?.occupancyOnly?'임시 점유 전용 모드를 끈 뒤 착석을 등록하세요.':
      latest?.poseEnabled?'AI 모델 준비를 확인하세요. 실패하면 AI 다시 시작을 누르세요.':'자세 확인 사용을 켜고 착석을 등록하세요.';
    const readable=phase==='empty'?'카메라 미리보기에서 의자 영역을 지정한 뒤, 의자를 비우고 빈 의자 보정을 시작하세요.':
      phase==='seated'?(poseAvailable?'실제로 앉은 상태에서 현재 착석 상태 등록을 누르세요. 자세 점수가 낮아도 사람과 의자 점유가 확인되면 기록됩니다.':poseHelp):
      phase==='trial'?trialMessages[trial]:'보정 완료 · 이 카메라 위치에서 착석과 이탈을 확인했습니다.';
    if(node('wizard-count').textContent!==steps[phase])node('wizard-count').textContent=steps[phase];
    const text=message||readable;
    if(node('wizard-step').textContent!==text)node('wizard-step').textContent=text;
    node('wizard-register').disabled=phase!=='seated'||recording||!latest?.calibrated||!latest.frames||!poseAvailable;
    node('wizard-restore').hidden=phase!=='seated'||recording||!latest?.calibrated||!poseAvailable||!matchesCamera(getSavedReference(),latest.geometry);
    node('wizard-save').disabled=phase!=='trial'||trial!=='passed';
  }
  node('wizard-register').addEventListener('click',()=>{state.startRecording(performance.now());refresh();});
  node('wizard-restore').addEventListener('click',()=>{
    const saved=getSavedReference();
    if(latest?.calibrated&&matchesCamera(saved,latest.geometry))state.use(saved);
    refresh();
  });
  node('wizard-save').addEventListener('click',()=>{
    const name=node('wizard-name').value.trim();
    if(state.trial!=='passed'||!latest?.calibrated||!matchesCamera(state.reference,latest.geometry))return;
    if(!commitReference(state.reference,name)){state.message='새 프로필 이름을 입력하고 브라우저의 저장을 확인하세요.';refresh();return;}
    state.message='';state.phase='complete';record(`착석 보정 프로필 저장 · ${name}`);refresh();
  });
  node('wizard-cancel').addEventListener('click',()=>{
    if(state.phase==='trial')applyReference(null);
    if(state.phase!=='complete')state.cancel(Boolean(latest?.calibrated));
    refresh();
  });
  node('wizard-reset').addEventListener('click',()=>{reset();beginEmpty();});
  refresh();
  return {reset,recording:()=>state.recordingAt!==null,update(value){latest=value;state.observe(value,performance.now());refresh();}};
}
