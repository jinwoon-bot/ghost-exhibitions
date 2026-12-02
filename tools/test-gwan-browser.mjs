import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';


const base = process.env.AI_TEST_URL || 'http://127.0.0.1:4399/ghost-exhibitions/';
const port = process.env.AI_CDP_PORT || 9407;
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = await mkdtemp(join(tmpdir(), 'ghost-exhibition-ai-check-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const browser = spawn(chrome, ['--headless=new', '--no-first-run', '--disable-extensions',
  '--disable-background-networking', '--autoplay-policy=no-user-gesture-required',
  '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const requests = new Map();
const issues = [];
let socket, id = 0;
async function until(label, check, max = 18000) {
  const end = Date.now() + max;
  while (Date.now() < end) {
    const result = await check().catch(() => null);
    if (result) return result;
    await delay(100);
  }
  throw Error(label + ' · 확인 시간 초과');
}
function call(method, params = {}) {
  const key = ++id;
  return new Promise((resolve, reject) => {
    requests.set(key, { resolve, reject });
    socket.send(JSON.stringify({ id: key, method, params }));
  });
}
async function evaluate(expression) {
  const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(result.result.description);
  return result.result.value;
}
const run = fn => evaluate('(' + fn.toString() + ')()');
const click = name => evaluate('document.getElementById(' + JSON.stringify(name) + ').click()');
async function open(relative, exists) {
  const url = new URL(relative, base).href;
  const response = await fetch(url);
  assert.ok(response.ok, url);
  await call('Page.navigate', { url });
  await until(relative, () => evaluate('location.href === ' + JSON.stringify(url) + ' && Boolean(document.querySelector(' + JSON.stringify(exists) + '))'));
  if (relative.startsWith('tools/') || relative.startsWith('ai/')) {
    await until('AI controller', () => evaluate('Boolean(document.querySelector(".ai-operator"))'));
  }
}
try {
  const tab = await until('Chrome', async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(item => item.type === 'page'));
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = ({ data }) => {
    const value = JSON.parse(data);
    const operation = requests.get(value.id);
    if (operation) {
      requests.delete(value.id);
      if (value.error) operation.reject(Error(value.error.message));
      else operation.resolve(value.result);
    }
    if (value.method === 'Runtime.exceptionThrown') issues.push(value.params.exceptionDetails.exception?.description || value.params.exceptionDetails.text);
  };
  await call('Runtime.enable');
  await call('Page.enable');

  await open('works/human-portrait/', '#startDemo');
  await until('assets', () => evaluate('!document.querySelector("#startDemo").disabled'));
  assert.equal(await evaluate('document.querySelector("#startPortraitMode").value'), 'gwan');
  await click('startDemo');
  const move = x => evaluate('dispatchEvent(new PointerEvent("pointermove",{clientX:innerWidth*'+x+',bubbles:true}))');
  const pupil = () => evaluate('Number(document.querySelector("#gwan g[transform]").getAttribute("transform").match(/[-\\d.]+/)[0])');
  await move(.08);
  const left = await until('left', async () => { const x=await pupil(); return x < -10 && x; });
  await move(.92);
  const right = await until('right', async () => { const x=await pupil(); return x > 10 && x; });
  await delay(500);
  const stopped=await pupil();
  await delay(400);
  assert.ok(Math.abs(await pupil()-stopped)<.1);
  await move(.5);
  await until('center',async()=>Math.abs(await pupil())<.1);
  await move(.08); await move(.93); await move(.04);
  await until('fast response',async()=>await pupil() < -10);
  await evaluate('dispatchEvent(new Event("blur"))');
  await until('left frame and returned',async()=>Math.abs(await pupil())<.1,4000);
  const errors = await run(async () => {
    const img=new Image(); img.src='assets/gwan-flow-neutral.webp'; await img.decode();
    const c=document.createElement('canvas'); c.width=1672;c.height=941;const ctx=c.getContext('2d');
    ctx.drawImage(img,0,0);
    const a=ctx.getImageData(0,0,1672,941).data;
    const b=document.querySelector('#gwan canvas').getContext('2d').getImageData(0,0,1672,941).data;
    let exterior=0, interior=0;
    for(let y=0;y<941;y++) for(let x=0;x<1672;x++){
      const i=(y*1672+x)*4;
      if(a[i]===b[i]&&a[i+1]===b[i+1]&&a[i+2]===b[i+2])continue;
      if([752,933].some(cx=>Math.hypot(x-cx,y-433)<23.1)) interior++; else exterior++;
    }
    return {exterior,interior};
  });
  assert.equal(errors.exterior,0);
  assert.ok(errors.interior>20);
  if (process.env.GWAN_PREVIEW_PATH) {
    await call('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
    const {data} = await call('Page.captureScreenshot',{format:'png'});
    await writeFile(process.env.GWAN_PREVIEW_PATH,Buffer.from(data,'base64'));
  }
  for(const [width,height] of [[1920,1080],[1280,720],[390,844]]) {
    await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    const fits=await evaluate('(()=>{const r=document.querySelector("#gwan").getBoundingClientRect();return r.width>0&&Math.abs(r.width/r.height-1672/941)<.02&&r.top+r.height*.055>=0&&r.bottom<=innerHeight;})()');
    assert.equal(fits,true,width+'x'+height);
  }
  await evaluate('dispatchEvent(new KeyboardEvent("keydown",{key:"d"}))');
  assert.equal(await evaluate('document.querySelector("#operator").hidden'),false);
  await call('Runtime.evaluate',{expression:'document.querySelector("#operatorFull").click()',userGesture:true});
  const fullscreen=await until('fullscreen feedback',()=>evaluate('document.fullscreenElement ? "native" : document.querySelector("#notice").textContent.includes("F11") ? "F11 help" : ""'),4000);
  await evaluate('const modeSelector=document.querySelector("#portraitMode");modeSelector.value="human";modeSelector.dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelector("#gwan").hidden && getComputedStyle(document.querySelector("#portrait")).visibility==="visible"'),true);
  await evaluate('modeSelector.value="gwan";modeSelector.dispatchEvent(new Event("change"));document.querySelector("#closeOperator").click()');
  await run(async () => {
    const photo = new Image();
    photo.src = '../../works/forbidden-broadcast/exhibit/assets/sample-portrait.jpg';
    await photo.decode();
    const c=document.createElement('canvas');c.width=960;c.height=540;
    const ctx=c.getContext('2d');window.fakeX=110;
    setInterval(()=>{
      ctx.fillStyle='#777';ctx.fillRect(0,0,960,540);
      if(window.fakeX!==null)ctx.drawImage(photo,window.fakeX,-25,405,505);
    },34);
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>c.captureStream(30)});
  });
  await click('startCamera');
  await until('camera left',async()=>await pupil()>3,16000);
  await evaluate('fakeX=455');
  await until('camera right',async()=>await pupil() < -3,10000);
  await evaluate('fakeX=null');
  await until('camera departure returns pupil to center',async()=>Math.abs(await pupil())<.15,6000);
  assert.deepEqual(issues,[]);
  console.log(JSON.stringify({left,right,stopped,centralReturn:true,errors,fullscreen,twoModes:true,syntheticCamera:true}));
} catch(error) {
  console.error(error); if(socket?.readyState===1)console.error(await evaluate('document.body.innerText.slice(0,500)').catch(()=>null)); process.exitCode=1;
} finally { socket?.close(); browser.kill(); }
