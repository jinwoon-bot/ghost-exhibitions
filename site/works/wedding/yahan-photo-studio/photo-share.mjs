const endpoint=new URL('./photo-share',import.meta.url);
const maxLifetime=10*60*1000;
let generator;

export const usesLocalPhotoShare=()=>location.protocol==='http:' && location.hostname==='127.0.0.1';

async function read(response){
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw Error(data.message||'QR 모드로 실행한 운영 주소를 열어 주세요.');
  return data;
}

export async function checkPhotoShare(){
  return read(await fetch(`${endpoint.href}/status`,{cache:'no-store',signal:AbortSignal.timeout(4500)}));
}

function qrGenerator(){
  if(typeof window.qrcode==='function') return Promise.resolve(window.qrcode);
  generator??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=new URL('./vendor/qrcode.js',import.meta.url);
    script.onload=()=>typeof window.qrcode==='function'?resolve(window.qrcode):reject(Error('QR 모듈을 읽지 못했습니다.'));
    script.onerror=()=>{script.remove();reject(Error('QR 모듈을 읽지 못했습니다.'));};
    document.head.append(script);
  }).catch(error=>{generator=null; throw error;});
  return generator;
}

function makeCode(qrcode,href){
  const code=qrcode(0,'M');code.addData(href,'Byte');code.make();
  const rows=code.getModuleCount(), quietZone=4, size=rows+quietZone*2;
  const bitmap=document.createElement('canvas'); bitmap.width=bitmap.height=size;
  const ctx=bitmap.getContext('2d',{alpha:false});
  ctx.fillStyle='#fff';ctx.fillRect(0,0,size,size);ctx.fillStyle='#080808';
  for(let y=0;y<rows;y++) for(let x=0;x<rows;x++) if(code.isDark(y,x)) ctx.fillRect(x+quietZone,y+quietZone,1,1);
  return bitmap;
}

export async function issuePhotoShare(canvas,stillCurrent){
  const qrcode=await qrGenerator();
  if(!stillCurrent()) return null;
  const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
  if(!stillCurrent()) return null;
  if(!jpeg) throw Error('사진을 읽을 수 없습니다.');
  const data=await read(await fetch(endpoint,{method:'POST',body:jpeg,cache:'no-store',signal:AbortSignal.timeout(10000)}));
  const url=new URL(data.url), remaining=data.expiresAt-Date.now();
  if(url.protocol!=='http:' || url.username || url.password || !/^\/p\/[A-Za-z0-9_-]{24}$/.test(url.pathname) ||
    url.search || url.hash || !(remaining>0 && remaining<=maxLifetime)) throw Error('유효한 임시 사진 주소를 받지 못했습니다.');
  return {url:url.href,expiresAt:data.expiresAt,bitmap:makeCode(qrcode,url.href)};
}

export function paintQRCode(ctx,bitmap,x,y,size){
  ctx.save();ctx.imageSmoothingEnabled=false;ctx.drawImage(bitmap,Math.round(x),Math.round(y),size,size);ctx.restore();
}
