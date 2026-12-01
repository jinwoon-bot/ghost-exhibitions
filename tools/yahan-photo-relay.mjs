import {randomBytes} from 'node:crypto';
import {networkInterfaces} from 'node:os';

export const operatorSharePath='/ghost-exhibitions/works/wedding/yahan-photo-studio/photo-share';
const ttl=10*60*1000;
const maxPhotoBytes=6*1024*1024;
const maxTotalBytes=64*1024*1024;
const privateHeaders={
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff', 'X-Robots-Tag':'noindex, nofollow, noarchive',
};

export function privateIPv4(ip){
  const parts=ip.split('.');
  if(parts.length!==4 || parts.some(value=>!/^\d{1,3}$/.test(value) || Number(value)>255)) return false;
  const [a,b]=parts.map(Number);
  return a===10 || a===172 && b>=16 && b<=31 || a===192 && b===168;
}

export function availableLAN(){
  return [...new Set(Object.values(networkInterfaces()).flat().filter(info=>info?.family==='IPv4' && !info.internal && privateIPv4(info.address)).map(info=>info.address))];
}

function send(response,status,body,headers={}){
  response.writeHead(status,{...privateHeaders,...headers}); response.end(body);
}

function json(response,status,data){
  send(response,status,JSON.stringify(data),{'Content-Type':'application/json; charset=utf-8'});
}

function photoPage(token){
  const content=token?`<img src="${token}/image.jpg" alt="방금 촬영한 혼례 사진"><a href="${token}/download.jpg" download>사진 저장</a><p>이 사진 주소는 발급 10분 뒤에 닫힙니다.</p>`:
    '<h2>사진 주소가 만료됐어요</h2><p>운영자에게 사진을 다시 받을 수 있는지 문의해 주세요.</p>';
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>야한(夜限) 사진관</title><style>
  :root{color-scheme:dark;background:#120e0d;color:#eee0c5;font-family:system-ui,sans-serif}body{margin:0;padding:24px 16px 38px}main{max-width:580px;margin:auto;text-align:center}
  h1{font-size:clamp(22px,6vw,32px);margin:0 0 18px}img{display:block;width:auto;height:auto;max-width:100%;max-height:66vh;margin:0 auto 18px;border:6px solid #ecddc0;box-sizing:border-box}
  a{display:block;max-width:260px;margin:auto;padding:.85rem;background:#e7ce9d;border-radius:5px;color:#201611;font-weight:700;text-decoration:none}p{font-size:.86rem;color:#c0b299}
  </style><main><h1>야한(夜限) 사진관</h1>${content}</main></html>`;
}

export function createYahanRelay({origin,ttlMs=ttl}={}){
  const photos=new Map();
  let photoBytes=0, activeUploads=0, pendingBytes=0, guestOrigin='';

  function remove(key){
    const item=photos.get(key);
    if(!item)return;
    clearTimeout(item.timer); photos.delete(key); photoBytes-=item.bytes.length;
  }

  async function operator(request,response){
    if(!guestOrigin){ json(response,503,{message:'운영 PC를 전시장 공유기에 연결하고 QR 모드를 다시 실행하세요.'}); return; }
    if(request.url===operatorSharePath+'/status' && request.method==='GET'){ json(response,200,{available:true}); return; }
    if(request.url!==operatorSharePath || request.method!=='POST'){
      request.resume(); json(response,405,{message:'지원하지 않는 요청입니다.'}); return;
    }
    // The LAN listener never reaches this handler. Also reject cross-site requests to loopback.
    if(request.headers.origin!==origin() || request.headers['sec-fetch-site']==='cross-site'){
      request.resume(); json(response,403,{message:'운영 창에서만 사진 주소를 만들 수 있습니다.'}); return;
    }
    const length=Number(request.headers['content-length']);
    if(request.headers['content-type']!=='image/jpeg' || !Number.isSafeInteger(length) || length<4 || length>maxPhotoBytes){
      request.resume(); json(response,415,{message:'6MB 이하의 JPG 사진이 필요합니다.'}); return;
    }
    if(activeUploads>=4 || photos.size+activeUploads>=48 || photoBytes+pendingBytes+length>maxTotalBytes){
      request.resume(); json(response,503,{message:'임시 사진 공간이 가득 찼습니다. 잠시 뒤 다시 시도하세요.'}); return;
    }
    activeUploads++; pendingBytes+=length;
    try{
      const chunks=[];
      let size=0;
      for await(const chunk of request){
        size+=chunk.length;
        if(size>length) break;
        chunks.push(chunk);
      }
      const bytes=Buffer.concat(chunks);
      if(size!==length || bytes[0]!==255 || bytes[1]!==216 || bytes.at(-2)!==255 || bytes.at(-1)!==217){
        json(response,400,{message:'JPG 사진을 읽을 수 없습니다.'}); return;
      }
      const token=randomBytes(18).toString('base64url');
      const expiresAt=Date.now()+ttlMs;
      const timer=setTimeout(()=>remove(token),ttlMs); timer.unref();
      photos.set(token,{bytes,expiresAt,timer}); photoBytes+=length;
      json(response,201,{url:new URL('/p/'+token,guestOrigin).href,expiresAt});
    }catch{
      if(!response.headersSent && !response.destroyed)json(response,400,{message:'사진 보내기가 중단됐습니다.'});
    }finally{ activeUploads--; pendingBytes-=length; }
  }

  function visitor(request,response){
    if(request.method!=='GET' && request.method!=='HEAD'){request.resume(); send(response,405,'Method not allowed'); return;}
    const match=/^\/p\/([A-Za-z0-9_-]{24})(?:\/(image|download)\.jpg)?$/.exec(request.url);
    const token=match?.[1], kind=match?.[2], photo=photos.get(token);
    const valid=photo && photo.expiresAt>Date.now();
    if(!valid || !kind){
      send(response,valid?200:404,request.method==='HEAD'?undefined:photoPage(valid?token:null),{
        'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      });
      return;
    }
    send(response,200,request.method==='HEAD'?undefined:photo.bytes,{
      'Content-Type':'image/jpeg','Content-Length':photo.bytes.length,
      'Content-Disposition':kind==='download'?'attachment; filename="yahan-wedding.jpg"':'inline',
    });
  }

  return {operator,visitor,setGuestOrigin(value){guestOrigin=value;},clear(){for(const key of photos.keys())remove(key);}};
}
