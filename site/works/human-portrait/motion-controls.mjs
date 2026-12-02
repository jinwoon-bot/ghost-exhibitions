import { defaults } from './interaction.mjs';

const groups = {
  '카메라 보정': [
    ['confirm','감지 확정 (ms)',200,1500,50],['loss','이탈 확정 (ms)',1200,7000,100],
    ['far','먼 관객 상대 크기',.02,.45,.005],['near','가까운 관객 상대 크기',.04,.75,.005],
    ['centerY','정면 시선 기준 높이',.15,.85,.01],['sensitivity','인식 최소 신뢰도',.3,.85,.01],
    ['roiTop','감지 상단',0,.9,.01],['roiBottom','감지 하단',.1,1,.01],
  ],
  '가면과 타이밍': [
    ['baseSize','기본 크기',.65,1.4,.01],['offsetX','가면 X (%)',-20,20,1],['offsetY','가면 Y (%)',-20,20,1],
    ['maxZoom','최대 확대',1,1.6,.01],['zoomSmooth','확대 응답 (ms)',150,1600,25],
    ['scanWidth','탐색 회전량',.2,1,.01],['scanSpeed','탐색 속도',.4,2,.05],['scanHold','탐색 정지 (ms)',350,4000,50],
    ['frontal','정면 복귀 (ms)',300,2600,50],['magnifyAfter','확대 시작 (ms)',0,4000,50],
    ['gazeAfter','동공 추적 시작 (ms)',0,4000,50],['restore','대기로 복귀 (ms)',600,4000,50],
  ],
  '동공': [
    ['verticalGain','수직 감도',.2,2,.05],['gazeLag','추적 지연 (ms)',0,1200,25],
    ['leftX','왼눈 X',-8,8,.5],['leftY','왼눈 Y',-8,8,.5],
    ['rightX','오른눈 X',-8,8,.5],['rightY','오른눈 Y',-8,8,.5],
  ],
  '움직임 기억': [
    ['dwell','기억 시작 체류 (ms)',2000,15000,100],['memoryDelay','복제 지연 (ms)',350,4500,50],
    ['history','기록 길이 (ms)',1000,12000,100],['exitRepeats','퇴장 재생 횟수',0,3,1],
    ['rollGain','고개 기울기 감도',.25,2,.05],['maxRoll','최대 기울기 (도)',2,12,.5],
  ],
};
const initial = {...defaults, centerY:.5, resolution:1280, sensitivity:.42, roiTop:0, roiBottom:1,
  trackEyes:true, memory:true, mounting:'eye', debugCamera:false};
const store = 'gogwan-motion-v1';
export const options = {...initial};
const fields = new Map();
const rules = new Map(Object.values(groups).flat().map(([id,,min,max])=>[id,[min,max]]));

function apply(data) {
  for (const id of Object.keys(initial)) {
    const val = data?.[id], range = rules.get(id);
    if (range && Number.isFinite(val)) options[id] = Math.min(range[1],Math.max(range[0],val));
    else if (typeof initial[id] === 'boolean' && typeof val === 'boolean') options[id]=val;
    else if (id === 'mounting' && ['eye','high','low','custom'].includes(val)) options[id]=val;
    else if (id === 'resolution' && [640,1280,1920].includes(val)) options[id]=val;
  }
  options.roiBottom = Math.max(options.roiTop+.05,options.roiBottom);
  fields.forEach((el,id)=>{ if (el.type==='checkbox') el.checked=options[id]; else el.value=options[id]; });
}
function save() { try { localStorage.setItem(store,JSON.stringify(options)); } catch {} }
try { apply(JSON.parse(localStorage.getItem(store))); } catch {}

export function mountSettings(host) {
  const panels=[];
  for (const [title, rules] of Object.entries(groups)) {
    const section = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent=title; section.append(legend); host.append(section); panels.push(section);
    for (const [id,text,min,max,step] of rules) {
      const row=document.createElement('label'), input=document.createElement('input');
      row.textContent=text; input.type='number';
      Object.assign(input,{min,max,step});
      row.append(input); section.append(row); fields.set(id,input);
      input.onchange=()=>{ apply({[id]:input.valueAsNumber}); save(); };
    }
  }
  for (const id of ['resolution','mounting','trackEyes','memory','debugCamera']) {
    const el=document.getElementById('motion-'+id); fields.set(id,el);
    el.onchange=()=>{
      const value=el.type==='checkbox'?el.checked:id==='resolution'?Number(el.value):el.value;
      const changes={ [id]:value };
      if (id==='mounting' && value!=='custom') changes.centerY={high:.59,eye:.5,low:.41}[value];
      apply(changes); save();
    };
  }
  apply(options);
  document.getElementById('motion-reset').onclick=()=>{apply(initial); save();};
  document.getElementById('motion-export').onclick=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(options,null,2)],{type:'application/json'}));
    link.download='gogwan-profile.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  document.getElementById('motion-import').onchange=async event=>{
    const file=event.target.files[0];
    if (!file) return;
    try { if (file.size>20000) throw Error(); apply(JSON.parse(await file.text())); save(); }
    catch { document.getElementById('motion-status').textContent='설정 파일을 열 수 없습니다.'; }
    event.target.value='';
  };
}
