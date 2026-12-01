import {composition,demoPanels,demoTitles,demoViews,displayDefaults,outputViews} from './output.mjs';

const params=new URLSearchParams(location.search), requested=params.get('view');
const view=outputViews.includes(requested)?requested:'combined';
const demo=demoViews.includes(params.get('demo'))?params.get('demo'):null;
const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d',{alpha:false});
const outputTitle={combined:'통합',left:'왼쪽',right:'오른쪽'}[view];
const baseTitle=`야한(夜限) 사진관 · ${demo?`${demoTitles[demo]} 시연`:`${outputTitle} 송출`}`;
const fullButton=document.querySelector('#demoFullscreen');
if(demo){
  canvas.setAttribute('aria-label',`${demoTitles[demo]} 시연 화면`);
  document.body.classList.add('demo'); fullButton.hidden=false;
}

function testPattern({dw:w,dh:h,dx,dy}){
  ctx.translate(dx,dy);
  ctx.fillStyle='#ece6d8'; ctx.strokeStyle='#c7beb0'; ctx.lineWidth=Math.max(2,w/700);
  ctx.strokeRect(w*.05,h*.05,w*.90,h*.90);
  ctx.beginPath();
  ctx.moveTo(w/2,h*.05); ctx.lineTo(w/2,h*.95);
  ctx.moveTo(w*.05,h/2); ctx.lineTo(w*.95,h/2); ctx.stroke();
  ctx.font=`${Math.round(Math.min(w,h)*.045)}px system-ui`; ctx.textAlign='center';
  ctx.fillText(`${outputTitle} · ${innerWidth}×${innerHeight}`,w/2,h*.43);
}

function sourceFrame(){
  try {
    const bridge=window.opener?.yahanProjection;
    return (demo?bridge?.demo(demo,window):bridge?.frame(view,window)) ?? null;
  }
  catch { return null; }
}

function paintFrame(frame,area,selectedView){
  const source=frame?.canvas ?? frame?.video;
  const sw=frame?.video?source.videoWidth:source?.width, sh=frame?.video?source.videoHeight:source?.height;
  if(!sw || !sh || !area.width || !area.height) return;
  const {x,y,width,height}=area, options=frame.options??displayDefaults;
  const g=composition(selectedView,sw,sh,width,height,options,frame.kind==='program');
  ctx.save();
  ctx.beginPath(); ctx.rect(x,y,width,height); ctx.clip(); ctx.translate(x,y);
  ctx.filter=`brightness(${options.brightness}%)`;
  if(options.mirror){ ctx.translate(width,0); ctx.scale(-1,1); }
  if(frame.kind==='guide') testPattern(g);
  else ctx.drawImage(source,g.sx,g.sy,g.sw,g.sh,g.dx,g.dy,g.dw,g.dh);
  ctx.restore();
}

function paintDemo(frame,width,height,pixelRatio){
  if(demo==='both'){ ctx.fillStyle='#242522'; ctx.fillRect(0,0,width,height); }
  for(const area of demoPanels(demo,width,height)){
    const {x,y,width:w,height:h,key}=area, layer=frame?.[key];
    ctx.fillStyle='#000'; ctx.fillRect(x,y,w,h);
    paintFrame(layer,area,'combined');
    if(demo==='both'){
      ctx.font=`600 ${14*pixelRatio}px system-ui,sans-serif`;
      ctx.textAlign='left'; ctx.textBaseline='middle';
      const label=demoTitles[key], pad=8*pixelRatio;
      ctx.fillStyle='#161611e0'; ctx.fillRect(x+pad,y+pad,ctx.measureText(label).width+2*pad,26*pixelRatio);
      ctx.fillStyle='#f1eee7'; ctx.fillText(label,x+2*pad,y+pad+13*pixelRatio);
    }
    const wait=!frame?'운영 화면에서 이 시연 창을 여세요.':key==='camera'&&!layer?'운영 화면에서 카메라를 시작하세요.':
      key==='beam'&&!layer?'운영 화면에서 미리보기를 재생하세요.':'';
    if(wait){
      ctx.font=`${Math.max(12,Math.min(18,w/24/pixelRatio))*pixelRatio}px system-ui,sans-serif`;
      ctx.fillStyle='#b2b9b2'; ctx.textAlign='center'; ctx.textBaseline='middle';
      ctx.fillText(wait,x+w/2,y+h/2,w*.90);
    }
  }
}

function draw(){
  const pixelRatio=Math.min(devicePixelRatio||1,2);
  const w=Math.max(1,Math.round(innerWidth*pixelRatio)), h=Math.max(1,Math.round(innerHeight*pixelRatio));
  if(canvas.width!==w || canvas.height!==h){ canvas.width=w; canvas.height=h; }
  const frame=sourceFrame();
  const title=frame?baseTitle:`${baseTitle} · 운영 창 연결 대기`;
  if(document.title!==title) document.title=title;
  ctx.fillStyle='#000'; ctx.fillRect(0,0,w,h);
  if(demo) paintDemo(frame,w,h,pixelRatio);
  else paintFrame(frame,{x:0,y:0,width:w,height:h},view);
  requestAnimationFrame(draw);
}

function fullscreen(){
  if(document.fullscreenElement) void document.exitFullscreen().catch(()=>{});
  else void document.documentElement.requestFullscreen?.().catch(()=>{});
}

addEventListener('keydown',event=>{ if(!event.repeat && event.key.toLowerCase()==='f') fullscreen(); });
addEventListener('dblclick',event=>{ if(event.target===canvas) fullscreen(); });
fullButton.onclick=fullscreen;
requestAnimationFrame(draw);
