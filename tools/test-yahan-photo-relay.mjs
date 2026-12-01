import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {createYahanRelay,operatorSharePath,privateIPv4} from './yahan-photo-relay.mjs';
import {printGeometry} from '../site/works/wedding/yahan-photo-studio/result-print.mjs';

const jpeg=Buffer.from('ffd8ffe000104a46494600010101004800480000ffd9','hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));
const close=server=>new Promise(resolve=>server.close(resolve));

test('QR shares only accept a private Wi-Fi address rather than the public ethernet address',()=>{
  for(const ip of ['10.1.0.5','172.16.0.2','172.31.1.2','192.168.1.2']) assert.ok(privateIPv4(ip));
  for(const ip of ['210.110.156.1','127.0.0.1','172.32.0.1','10.1.0.999','0.0.0.0','::1']) assert.ok(!privateIPv4(ip));
});

test('only local operator can issue one capability link with a mobile preview, exact JPG bytes and expiry',async()=>{
  let base;
  const relay=createYahanRelay({origin:()=>base,ttlMs:700});
  const control=createServer(relay.operator), guest=createServer(relay.visitor);
  base=await listen(control);
  const visitor=await listen(guest), endpoint=base+operatorSharePath;
  const post=(url=endpoint,origin=base,body=jpeg)=>fetch(url,{method:'POST',headers:{Origin:origin,'Content-Type':'image/jpeg'},body});
  try{
    assert.equal((await fetch(endpoint+'/status')).status,503);
    relay.setGuestOrigin(visitor);
    assert.equal((await fetch(endpoint+'/status')).status,200);
    assert.equal((await post(endpoint,'https://jinwoon-bot.github.io')).status,403);
    assert.equal((await post(visitor+operatorSharePath)).status,405);
    assert.equal((await fetch(visitor+operatorSharePath+'/status')).status,404);
    assert.equal((await post(endpoint,base,Buffer.from('fake-jpeg'))).status,400);
    const response=await post(); assert.equal(response.status,201);
    const first=await response.json();
    const second=await (await post()).json();
    assert.notEqual(first.url,second.url);
    assert.match(first.url,/\/p\/[A-Za-z0-9_-]{24}$/);
    const token=new URL(first.url).pathname.split('/').at(-1);
    const page=await fetch(first.url), html=await page.text();
    assert.equal(page.status,200);
    assert.match(html,/사진 저장/);
    assert.ok(html.includes(`${token}/image.jpg`) && html.includes(`${token}/download.jpg`));
    assert.equal(page.headers.get('referrer-policy'),'no-referrer');
    assert.equal(page.headers.get('cache-control'),'private, no-store');
    const save=await fetch(first.url+'/download.jpg');
    assert.equal(save.headers.get('content-disposition'),'attachment; filename="yahan-wedding.jpg"');
    assert.deepEqual(Buffer.from(await save.arrayBuffer()),jpeg);
    assert.equal((await fetch(first.url+'/image.jpg',{method:'HEAD'})).headers.get('content-type'),'image/jpeg');
    assert.equal((await fetch(visitor+'/p/'+'a'.repeat(24))).status,404);
    await delay(Math.max(0,first.expiresAt-Date.now())+30);
    assert.equal((await fetch(first.url)).status,404);
    assert.equal((await fetch(first.url+'/image.jpg')).status,404);
    assert.equal((await fetch(first.url+'/download.jpg')).status,404);
  }finally{relay.clear();await Promise.all([close(control),close(guest)]);}
});

test('photo framing leaves room for a scan code on wide, narrow, or split projection',()=>{
  for(const [width,height] of [[1280,720],[2560,720],[405,720]]){
    const box=printGeometry(width,height,width,height,true);
    assert.ok(box.y>=0 && box.y+box.paperHeight<height*.742);
    assert.ok(Math.abs(box.imageWidth/box.imageHeight-width/height)<1e-8);
  }
});
