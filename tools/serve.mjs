import http from 'node:http';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {availableLAN,createYahanRelay,operatorSharePath} from './yahan-photo-relay.mjs';

const site=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../site');
const port=Number(process.env.PORT||4387), prefix='/ghost-exhibitions/';
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8','.wasm':'application/wasm','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav',
  '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.gif':'image/gif'};
const relay=process.argv.includes('--yahan-share')?createYahanRelay({origin:()=>`http://127.0.0.1:${server.address().port}`}):null;

const server=http.createServer(async(req,res)=>{
  try{
    if(relay && (req.url===operatorSharePath || req.url===operatorSharePath+'/status')){ await relay.operator(req,res); return; }
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end(); return;}
    const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(pathname==='/'){res.writeHead(302,{Location:prefix}).end(); return;}
    if(!pathname.startsWith(prefix)){res.writeHead(404).end(); return;}
    let relative=pathname.slice(prefix.length);
    if(!relative || relative.endsWith('/'))relative+='index.html';
    const file=path.resolve(site,relative);
    if(!file.startsWith(site+path.sep) || relative.split('/').some(part=>part==='..'||part.startsWith('.'))){res.writeHead(403).end(); return;}
    const st=await fs.stat(file);
    if(!st.isFile())throw Error('not file');
    let start=0,end=st.size-1,status=200;
    const headers={'Content-Type':types[path.extname(file)]||'application/octet-stream','Accept-Ranges':'bytes','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'};
    if(req.headers.range){
      const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
      if(!range || Number(range[1])>=st.size){res.writeHead(416,{'Content-Range':'bytes */'+st.size}).end(); return;}
      start=Number(range[1]); end=range[2]?Math.min(end,Number(range[2])):end;
      status=206; headers['Content-Range']=`bytes ${start}-${end}/${st.size}`;
    }
    headers['Content-Length']=end-start+1; res.writeHead(status,headers);
    if(req.method==='HEAD' || st.size===0){res.end(); return;}
    createReadStream(file,{start,end}).pipe(res);
  }catch{if(!res.headersSent)res.writeHead(404).end('File not found'); else res.end();}
});

server.listen(port,'127.0.0.1',()=>{
  const actual=server.address().port;
  console.log(`http://127.0.0.1:${actual}${prefix}${relay?'works/wedding/yahan-photo-studio/index.html':''}`);
  if(!relay) return;
  const lan=availableLAN(), host=process.env.YAHAN_SHARE_HOST || (lan.length===1?lan[0]:'');
  if(!lan.includes(host)){
    console.log(lan.length?'QR 비활성 · 전시장 공유기의 IPv4 주소를 YAHAN_SHARE_HOST로 지정하세요.':'QR 비활성 · 전시장 공유기에 연결한 뒤 다시 실행하세요.');
    return;
  }
  const guestPort=Number(process.env.YAHAN_SHARE_PORT || actual+1);
  if(!Number.isInteger(guestPort) || guestPort<1 || guestPort>65535){ console.log('QR 비활성 · 사용할 수 있는 YAHAN_SHARE_PORT를 지정하세요.'); return; }
  const guest=http.createServer({requestTimeout:15000,headersTimeout:10000},relay.visitor);
  guest.on('error',()=>{relay.setGuestOrigin(''); console.log('QR 포트를 열 수 없습니다. YAHAN_SHARE_PORT를 확인하세요.');});
  guest.listen(guestPort,host,()=>{
    relay.setGuestOrigin(`http://${host}:${guestPort}`);
    console.log(`사진 수신 활성 · 관객은 같은 Wi-Fi를 사용해야 합니다. (${host}:${guestPort})`);
  });
  server.on('close',()=>{guest.close(); relay.clear();});
});
