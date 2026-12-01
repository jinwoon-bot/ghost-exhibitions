import {composition,outputViews} from './output.mjs';

const requested=new URLSearchParams(location.search).get('view');
const view=outputViews.includes(requested)?requested:'combined';
const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d',{alpha:false});
const baseTitle=`야한(夜限) 사진관 · ${{combined:'통합',left:'왼쪽',right:'오른쪽'}[view]} 송출`;

function testPattern({dw:w,dh:h,dx,dy}){
  ctx.translate(dx,dy);
  ctx.fillStyle='#ece6d8'; ctx.strokeStyle='#c7beb0'; ctx.lineWidth=Math.max(2,w/700);
  ctx.strokeRect(w*.05,h*.05,w*.90,h*.90);
  ctx.beginPath();
  ctx.moveTo(w/2,h*.05); ctx.lineTo(w/2,h*.95);
  ctx.moveTo(w*.05,h/2); ctx.lineTo(w*.95,h/2); ctx.stroke();
  ctx.font=`${Math.round(Math.min(w,h)*.045)}px system-ui`; ctx.textAlign='center';
  ctx.fillText(`${{combined:'통합',left:'왼쪽',right:'오른쪽'}[view]} · ${innerWidth}×${innerHeight}`,w/2,h*.43);
}

function sourceFrame(){
  try { return window.opener?.yahanProjection?.frame(view,window) ?? null; }
  catch { return null; }
}

function draw(){
  const pixelRatio=Math.min(devicePixelRatio||1,2);
  const w=Math.max(1,Math.round(innerWidth*pixelRatio)), h=Math.max(1,Math.round(innerHeight*pixelRatio));
  if(canvas.width!==w || canvas.height!==h){ canvas.width=w; canvas.height=h; }
  const frame=sourceFrame();
  const title=frame?baseTitle:`${baseTitle} · 운영 창 연결 대기`;
  if(document.title!==title) document.title=title;
  ctx.fillStyle='#000'; ctx.fillRect(0,0,w,h);
  if(frame?.canvas?.width && frame.canvas.height){
    const {canvas:source,options}=frame;
    const g=composition(view,source.width,source.height,w,h,options);
    ctx.save();
    ctx.filter=`brightness(${options.brightness}%)`;
    if(options.mirror){ ctx.translate(w,0); ctx.scale(-1,1); }
    if(frame.kind==='guide') testPattern(g);
    else ctx.drawImage(source,g.sx,g.sy,g.sw,g.sh,g.dx,g.dy,g.dw,g.dh);
    ctx.restore();
  }
  requestAnimationFrame(draw);
}

function fullscreen(){
  if(document.fullscreenElement) void document.exitFullscreen().catch(()=>{});
  else void document.documentElement.requestFullscreen?.().catch(()=>{});
}

addEventListener('keydown',event=>{ if(!event.repeat && event.key.toLowerCase()==='f') fullscreen(); });
addEventListener('dblclick',fullscreen);
requestAnimationFrame(draw);
