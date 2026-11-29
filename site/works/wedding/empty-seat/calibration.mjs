import {calibrationKey} from './core.mjs';

const stepLabels=['카메라 선택','영상 수신 확인','의자 영역 지정','빈 의자 보정','관객 착석 등록','실시간 결과 확인','보정 설정 저장'];
const instructions=[
  '사용할 카메라를 선택하고 카메라 시작을 누르세요.',
  '영상 수신 상태가 정상이고 의자가 화면에 보이는지 확인하세요.',
  '앉은 관객의 머리부터 무릎까지 포함하도록 카메라 화면에서 사각형을 드래그하세요.',
  '의자를 비우고 조명을 전시 상태로 유지하세요. 다음을 눌러 빈 의자 보정을 시작합니다.',
  '관객에게 앉아서 자세를 잠시 유지해 달라고 하세요. 화면에 앉은 자세 근거가 쌓이면 다음을 누르세요.',
  '골격 위치와 착석 확인 표시를 보세요. 자리에 실제 관객이 앉아 있는 경우 다음으로 진행하세요.',
  '현재 의자 영역과 착석 자세 기준을 저장합니다. 마지막 버튼을 누르세요.',
];

const median=(samples,key)=>samples.map(item=>item[key]).sort((a,b)=>a-b)[Math.floor(samples.length/2)];

export function createCalibration(node,{beginEmpty,applySeat,saveSeat,getSettings,record}) {
  let step=0, waiting=false, saved=false, samples=[], trained=null, latest;
  function reusable(){
    const preset=getSettings().seatSignature,person=latest?.pose?.primary,sample=person?.signature;
    const {roi,mirror}=getSettings();
    if(!latest?.calibrated||!preset||!person?.inChair||!sample||person.reason==='standing'||(latest.occupancy?.raw??0)<.25)return null;
    if((preset.basis??'hip')!==sample.basis||preset.roi!==calibrationKey(roi,mirror)||Math.abs(preset.aspect-latest.aspect)>.025||
       Math.abs(preset.x-sample.x)>roi.w*.24||Math.abs(preset.y-sample.y)>roi.h*.10||Math.abs(preset.torso-sample.torso)>.045)return null;
    return preset;
  }
  function update(value=latest){
    latest=value;
    if(!value)return;
    if(step===3&&waiting&&value.calibrated){waiting=false;step=4;}
    if(step===3&&waiting&&value.calibrationRejected)waiting=false;
    const person=value.pose?.primary;
    if(step===4&&person?.inChair&&person.signature?.torso>=.04&&person.reason!=='standing'&&person.confidence>=getSettings().poseMin&&
       value.occupancy?.raw>=.25&&samples.at(-1)?.at!==value.pose.at){
      samples.push({...person.signature,at:value.pose.at});
      samples=samples.filter(item=>value.pose.at-item.at<2500&&item.basis===person.signature.basis);
      const range=Math.max(...samples.map(p=>p.y))-Math.min(...samples.map(p=>p.y));
      if(samples.length>=4&&samples.at(-1).at-samples[0].at>=550&&range<getSettings().roi.h*.14){
        trained={x:median(samples,'x'),y:median(samples,'y'),torso:median(samples,'torso'),aspect:value.aspect,basis:person.signature.basis,
          roi:calibrationKey(getSettings().roi,getSettings().mirror)};
      }
    }
    if(step===4&&(!person?.inChair||person.reason==='standing'||!value.frames||(value.occupancy?.raw??0)<.25)){
      samples=[];trained=null;
    }
    const count=saved?'저장됨':`${step+1} / 7`;
    if(node('wizard-count').textContent!==count)node('wizard-count').textContent=count;
    const message=saved?'보정 설정을 저장했습니다. 다른 카메라나 배치에서는 다시 보정하세요.':
      `${stepLabels[step]} · ${instructions[step]}${step===4&&trained?' 착석 자세를 확인했습니다.':''}${waiting?' 보정 중…':''}`;
    if(node('wizard-step').textContent!==message)node('wizard-step').textContent=message;
    const permitted=[value.connected,value.frames,value.frames,value.frames,Boolean(trained),Boolean(value.pose?.seated||value.pose?.partialSeat||value.occupancy?.occupied),Boolean(trained)];
    node('wizard-next').disabled=saved||waiting||!permitted[step];
    node('wizard-next').textContent=step===3?'빈 의자 보정 시작':step===6?'보정 설정 저장':'다음';
    node('wizard-back').disabled=step===0||waiting||saved;
    node('wizard-saved').hidden=step!==4||!reusable();
  }

  function restart(){step=0;waiting=false;saved=false;samples=[];trained=null;applySeat(null);update();}
  node('wizard-next').addEventListener('click',()=>{
    if(step===3){waiting=true;beginEmpty();}
    else if(step===4){applySeat(trained);step++;}
    else if(step===6){saveSeat(trained);saved=true;record('의자 영역과 착석 자세 기준 저장');}
    else step++;
    update();
  });
  node('wizard-back').addEventListener('click',()=>{step=Math.max(0,step-1);update();});
  node('wizard-saved').addEventListener('click',()=>{const preset=reusable();if(preset&&step===4){trained=preset;applySeat(trained);step=5;update();}});
  node('wizard-reset').addEventListener('click',restart);
  return {update,restart,active:()=>!saved&&step>=3};
}
