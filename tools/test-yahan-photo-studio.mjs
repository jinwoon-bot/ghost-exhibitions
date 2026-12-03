import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import vm from 'node:vm';
import {ExhibitionCamera} from '../site/works/wedding/yahan-photo-studio/camera.mjs';
import {allowAutomatic,composition,demoPanels,displayDefaults,OutputRegistry,stageSize} from '../site/works/wedding/yahan-photo-studio/output.mjs';
import {actorAspect,actorFrames,PreviewClock,previewAudioCues,previewFrame,previewSchedule,protectedStageInsets,studioTiming} from '../site/works/wedding/yahan-photo-studio/studio-timeline.mjs';
import {portableStudioSettings} from '../site/works/wedding/yahan-photo-studio/director.mjs';
import {printGeometry} from '../site/works/wedding/yahan-photo-studio/result-print.mjs';
import {CalibrationCapture, measurePeople, SAMPLE_W, SAMPLE_H, SeatingMonitor} from '../site/works/wedding/yahan-photo-studio/seating.mjs';
import {loadSettings, loadTurn, normalizeSettings, settingsKey} from '../site/works/wedding/yahan-photo-studio/settings.mjs';

const points = {
  seated: {0:[.5,.42],11:[.45,.52],12:[.55,.52],23:[.47,.70],24:[.53,.70],25:[.46,.725],26:[.54,.725],27:[.46,.91],28:[.54,.91]},
  standing: {0:[.5,.24],11:[.45,.34],12:[.55,.34],23:[.46,.53],24:[.54,.53],25:[.46,.715],26:[.54,.715],27:[.46,.92],28:[.54,.92]},
  upper: {0:[.5,.42],11:[.45,.52],12:[.55,.52]},
};
const pose = (name, dx=0, dy=0, confidence=.97) => {
  const landmarks=Array.from({length:33},()=>({x:0,y:0,visibility:0}));
  for(const [key,[x,y]] of Object.entries(points[name])) landmarks[key]={x:x+dx,y:y+dy,visibility:confidence};
  return landmarks;
};
const empty = Uint8Array.from({length:SAMPLE_W*SAMPLE_H},(_,i)=>75+i%17);
const visitor = Uint8Array.from(empty,(value,i)=>i%SAMPLE_W>=5 && i%SAMPLE_W<=18?value+43:value);

function simulation(overrides = {}, turn = null) {
  const cfg=normalizeSettings(overrides), monitor=new SeatingMonitor(turn);
  let at=0;
  function frame(raw=[],pixels=empty,occupancy=.26,key='camera',step=120) {
    at+=step;
    const people=measurePeople(raw,p=>p,cfg,()=>occupancy,1.5);
    return monitor.sample({people,pixels,at,key},cfg);
  }
  const hold=(n, ...args)=>{ let result; for(let i=0;i<n;i++) result=frame(...args); return result; };
  return {monitor,cfg,frame,hold,time:()=>at};
}

test('empty chair learns a local reference, neither passer nor standing person confirms',()=>{
  const {hold,frame}=simulation();
  assert.equal(hold(22).hasEmpty,true);
  assert.equal(hold(30,[pose('standing')],visitor).reason,'standing');
  for(let i=0;i<20;i++) assert.equal(frame([pose('standing', -.42+i*.042)],visitor,.11).confirmed,false);
  assert.equal(hold(25,[pose('upper')],visitor).reason,'posture');
});

test('a compact seated person wins against a standing bystander and fires only after a hold',()=>{
  const {frame,hold}=simulation();
  hold(22);
  assert.equal(frame([pose('standing', .13),pose('seated')],visitor).confirmed,false);
  const seen=hold(9,[pose('standing', .13),pose('seated')],visitor);
  assert.equal(seen.confirmed,true);
  assert.equal(seen.primary.index,1);
  assert.equal(seen.reason,'compact');
});

test('a raised knee during a step does not cancel the other leg’s standing evidence',()=>{
  const {hold}=simulation();
  const walking=pose('standing');
  walking[25]={x:.40,y:.54,visibility:.97};
  walking[27]={x:.43,y:.69,visibility:.97};
  hold(23);
  const seen=hold(25,[walking],visitor);
  assert.equal(seen.reason,'standing');
  assert.equal(seen.confirmed,false);
});

test('calibrated high and low placements use torso and chair evidence without visible knees',()=>{
  for(const [angle,dy] of [['high',-.12],['low',.07],['custom',-.03]]) {
    const training=measurePeople([pose('upper',0,dy)],p=>p,normalizeSettings({angle}),()=>.3)[0].f;
    const {hold}=simulation({angle,calibration:{key:'camera',empty:Array.from(empty),seated:training}});
    hold(21);
    const seen=hold(15,[pose('upper',0,dy+.014)],visitor);
    assert.equal(seen.reason,'calibrated',angle);
    assert.equal(seen.confirmed,true,angle);
    assert.equal(hold(15,[pose('standing')],visitor).confirmed,false,angle);
  }
});

test('a registered high-angle seat with apparently straight legs can confirm without accepting an ordinary standing pose',()=>{
  const foreshortened=pose('seated',0,-.11);
  foreshortened[25].y=.74; foreshortened[26].y=.74;
  foreshortened[27].y=.895; foreshortened[28].y=.895;
  const cfg=normalizeSettings({angle:'high'});
  const reference=measurePeople([foreshortened],p=>p,cfg,()=>.3)[0];
  assert.equal(reference.standing,true);
  const {hold}=simulation({angle:'high',calibration:{key:'camera',empty:Array.from(empty),seated:reference.f}});
  hold(22);
  assert.equal(hold(15,[foreshortened],visitor).reason,'calibrated');
  assert.equal(hold(15,[pose('standing')],visitor).confirmed,false);
});

test('a standing-to-seated height change helps when the lower body disappears',()=>{
  const {hold}=simulation();
  hold(24);
  hold(12,[pose('standing')],visitor);
  const result=hold(15,[pose('upper')],visitor);
  assert.equal(result.confirmed,true);
  assert.equal(result.reason,'height');
});

test('short landmark gaps preserve candidate progress without counting the missing time',()=>{
  const {hold,frame}=simulation();
  hold(21);
  const prior=hold(5,[pose('seated')],visitor);
  assert.equal(prior.confirmed,false);
  const missing=hold(2,[],visitor);
  assert.equal(missing.stableMs,prior.stableMs);
  const next=frame([pose('seated')],visitor);
  assert.equal(next.confirmed,false);
  assert.equal(hold(5,[pose('seated')],visitor).confirmed,true);
});

test('a shot remains locked for an hour of occupied samples and a false pose disappearance',()=>{
  const {monitor,hold}=simulation();
  hold(22);
  assert.equal(hold(13,[pose('seated')],visitor).confirmed,true);
  monitor.lock();
  for(let i=0;i<7200;i++) assert.equal(hold(1,[pose('seated')],visitor,.26,'camera',500).reason,'still-present');
  assert.equal(monitor.release(),false);
  assert.equal(hold(30,[],visitor).reason,'exit-uncertain');
  assert.equal(monitor.release(),false);
  assert.equal(hold(10,[],empty).reason,'checking-exit');
  assert.equal(monitor.release(),false);
  hold(13,[pose('seated')],visitor);
  assert.equal(monitor.release(),false);
  hold(24);
  assert.equal(monitor.release(),true);
  assert.equal(hold(13,[pose('seated')],visitor).confirmed,true);
});

test('camera pauses and exposure changes do not count as confirmed departure',()=>{
  const {monitor,hold,frame}=simulation();
  hold(24); hold(14,[pose('seated')],visitor); monitor.lock();
  hold(17);
  monitor.suspend();
  frame([],empty,.26,'camera',4500);
  hold(7);
  assert.equal(monitor.release(),false);
  const blackout=new Uint8Array(empty.length);
  assert.equal(hold(35,[],blackout).reason,'dark');
  assert.equal(monitor.release(),false);
  hold(25);
  assert.equal(monitor.release(),true);
});

test('a low-contrast visitor disappearing from AI output alone cannot rearm a photo',()=>{
  const {monitor,hold}=simulation();
  hold(24);
  assert.equal(hold(14,[pose('seated')],empty).confirmed,true);
  monitor.lock(); hold(50);
  assert.equal(monitor.release(),false);
});

test('refresh restores the current turn lock with no saved photo and still requires actual departure',()=>{
  const existing=simulation();
  existing.hold(25);
  existing.hold(15,[pose('seated')],visitor);
  existing.monitor.lock();
  const saved=loadTurn({getItem:()=>JSON.stringify(existing.monitor.snapshot())});
  const after=simulation({},saved);
  assert.deepEqual(Object.keys(saved),['key','empty','owner','evidence']);
  assert.equal(after.hold(36,[pose('seated')],visitor).status,'locked');
  assert.equal(after.monitor.release(),false);
  after.hold(24);
  assert.equal(after.monitor.release(),true);
});

test('an occupied startup learns its first empty frame only after an observed departure or operator calibration',()=>{
  const {monitor,hold,frame}=simulation();
  hold(16,[pose('seated')],visitor); monitor.lock();
  assert.equal(hold(36).reason,'empty-reference');
  assert.equal(monitor.release(),false);
  frame([pose('seated')],visitor);
  for(let i=1;i<=8;i++) frame([pose('seated',i*.043)],i>=6?empty:visitor,i>=6?.01:.3);
  hold(24);
  assert.equal(monitor.release(),true);
});

test('stored references are invalid for different camera geometry and can be recorded without knees',()=>{
  const {monitor,hold,time,cfg}=simulation();
  const recording=new CalibrationCapture('seated','camera',time());
  let stored;
  for(let i=0;i<22&&!stored;i++) stored=recording.sample(hold(1,[pose('upper')],visitor),visitor,time(),'camera',cfg.zone);
  assert.ok(stored.seated.shoulders);
  assert.equal(stored.seated.knees,undefined);
  cfg.calibration={key:'camera',seated:stored.seated,empty:Array.from(empty)};
  monitor.resetCamera();
  assert.equal(hold(16,[pose('upper')],visitor).confirmed,true);
  assert.equal(hold(16,[pose('upper')],visitor,.22,'different-camera').confirmed,false);
});

test('legacy storage cannot enable automatic download and keeps settings after reload',()=>{
  const map=new Map([[settingsKey,JSON.stringify({mirror:false,dmin:0,dmax:4,autosave:true,lead:9,show:12})]]);
  const storage={getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)};
  const cfg=loadSettings(storage);
  assert.equal(cfg.mirror,false);
  assert.equal(cfg.dmin,0);
  assert.equal(cfg.lead,9);
  assert.equal(cfg.exitHold,2.5);
  assert.equal(Object.hasOwn(JSON.parse(map.get(settingsKey)),'autosave'),false);
  assert.deepEqual(loadSettings(storage),cfg);
});

test('timing adjustments preserve default cues, count spacing and reveal-to-shutter interval',async()=>{
  const html=await readFile(new URL('../site/works/wedding/yahan-photo-studio/index.html',import.meta.url),'utf8');
  const code=html.match(/const T = \{\};[\s\S]+?\ncomputeT\(\);/)[0];
  const get=cfg=>JSON.parse(vm.runInNewContext(`${code}\nJSON.stringify(T)`,{CFG:normalizeSettings(cfg),studioTiming}));
  assert.deepEqual(get({}),{appear:1,appearEnd:5.4,announce:8,c3:10.5,c2:11.5,c1:12.5,shot:13.5,beat:1});
  const edit=get({lead:11,beat:1.6});
  assert.ok(Math.abs(edit.c2-edit.c3-1.6)<1e-9 && Math.abs(edit.c1-edit.c2-1.6)<1e-9);
  assert.equal(edit.shot-edit.c1,1);
  assert.match(html,/function downloadPhoto\(event\)\{\s+if\(!event.isTrusted/);
  assert.doesNotMatch(html.match(/function takePhoto\(\)\{[\s\S]+?\n\}/)[0],/\.click|\.toBlob/);
});

test('director player follows the photo studio cues, seeks, pauses and loops independently',()=>{
  const schedule=previewSchedule(normalizeSettings({}));
  assert.deepEqual(schedule.ranges.map(p=>p.key),['seat','music','appear','settled','announce','c3','c2','c1','shot','result','leave']);
  const reveal=schedule.ranges.find(p=>p.key==='c1').start;
  const clock=new PreviewClock(schedule);
  clock.seek(reveal); assert.equal(previewFrame(schedule,clock.position).count,1);
  clock.step(1); assert.equal(previewFrame(schedule,clock.position).phase.key,'shot');
  clock.play(0); clock.pause(500); assert.equal(previewFrame(schedule,clock.position).phase.key,'result');
  const stopped=clock.position; clock.tick(3000,true); assert.equal(clock.position,stopped);
  clock.seek(schedule.total-.25); clock.play(0); clock.tick(500,true); assert.ok(Math.abs(clock.position-.25)<1e-8);
  clock.stop(); assert.equal(clock.state,'idle');
});

test('full-frame actors keep their aspect and respond independently to layout adjustments',()=>{
  const cfg=normalizeSettings({}); const t=studioTiming(cfg), width=1280,height=720;
  const pose={cx:640,sw:140,top:200};
  const frames=actorFrames(t,width,height,pose,t.announce,null,cfg.actorLayout,false);
  assert.equal(frames[0].h,frames[1].h);
  assert.equal(frames[0].width/frames[0].h,actorAspect);
  assert.ok(frames[0].x<pose.cx && frames[1].x>pose.cx);
  const edit=normalizeSettings({actorLayout:{groom:{x:10,scale:110}},swapActors:true});
  const moved=actorFrames(t,width,height,pose,t.announce,null,edit.actorLayout,edit.swapActors);
  assert.ok(Math.abs(moved[0].x-(frames[1].x+128))<1e-7);
  assert.equal(moved[1].x,frames[0].x);
  assert.ok(moved[0].h>frames[1].h && moved[0].top<moved[1].top);
});

test('actors fit head to toe at extreme offsets in every stage format and inside their own split output',()=>{
  const t=studioTiming(normalizeSettings({}));
  for(const format of ['standard','classic','portrait','wide']){
    const {width,height}=stageSize(format,'low');
    for(const split of [false,true]) for(const cx of [width*.08,width*.48,width*.92]){
      const pose={cx,sw:width*.4,top:-height*.1};
      for(const swap of [false,true]) for(const y of [-30,30]){
        const layout={groom:{x:30,y,scale:150,brightness:100},bride:{x:-30,y:-y,scale:150,brightness:100}};
        const frames=actorFrames(t,width,height,pose,t.shot,1,layout,swap,split);
        for(const frame of frames){
          assert.ok(frame.h>0 && frame.x-frame.width/2>=0 && frame.x+frame.width/2<=width);
          assert.ok(frame.top>height*.04 && frame.top+frame.h<height*.95);
        }
        if(split){
          const [left,right]=swap?frames.toReversed():frames;
          assert.ok(left.x+left.width/2<width/2 && right.x-right.width/2>width/2);
        }
      }
    }
  }
});

test('rehearsal sound cues follow photo studio music, countdown, reveal and shutter without replaying skipped cues',()=>{
  const schedule=previewSchedule(normalizeSettings({}));
  const at=key=>schedule.ranges.find(cue=>cue.key===key).start;
  assert.deepEqual(previewAudioCues(schedule,null,0),[]);
  assert.deepEqual(previewAudioCues(schedule,0,at('music')), [{key:'music',offset:0}]);
  const heard=previewAudioCues(schedule,at('music'),at('shot'));
  assert.deepEqual(heard.map(cue=>cue.key),['announce','c3','c2','c1','shot']);
  assert.deepEqual(previewAudioCues(schedule,at('c1'),at('c1')+.05),[]);
  assert.deepEqual(previewAudioCues(schedule,null,at('c2')+.5),[{key:'music',offset:at('c2')+.5-at('music')}]);
  assert.deepEqual(previewAudioCues(schedule,null,at('c1')),[{key:'c1'}]);
  assert.deepEqual(previewAudioCues(schedule,null,at('result')),[]);
});

test('the two entrance positions stay still as opacity rises to full on both sides',()=>{
  const cfg=normalizeSettings({}); const timing=studioTiming(cfg), pose={cx:640,sw:155,top:230};
  const frames=[0,1,1.4,2.7,3.8,5.4,6].map(time=>actorFrames(timing,1280,720,pose,time,null,cfg.actorLayout,false));
  assert.ok(frames[0][0].x<pose.cx && frames[0][1].x>pose.cx);
  for(const [index,actor] of frames[0].entries()){
    assert.ok(frames.every(frame=>frame[index].x===actor.x&&frame[index].top===actor.top));
    const alpha=frames.map(frame=>frame[index].alpha);
    assert.deepEqual(alpha.slice(0,2),[0,0]);
    assert.ok(alpha[2]>0&&alpha[2]<alpha[3]&&alpha[3]<alpha[4]&&alpha[4]<1);
    assert.deepEqual(alpha.slice(-2),[1,1]);
  }
  const reveal=actorFrames(timing,1280,720,pose,timing.c1+.6,.6,cfg.actorLayout,false);
  assert.ok(reveal[0].x>frames.at(-1)[0].x && reveal[1].x<frames.at(-1)[1].x);
});

test('the printed photo retains its aspect ratio and fits above the instructions on wide and vertical displays',()=>{
  for(const [width,height,photoWidth,photoHeight] of [[1920,1080,1920,1080],[3840,1080,3840,1080],[720,1280,720,1280],[1024,768,1920,1080]]){
    const frame=printGeometry(width,height,photoWidth,photoHeight);
    assert.ok(Math.abs(frame.imageWidth/frame.imageHeight-photoWidth/photoHeight)<1e-8);
    assert.ok(frame.x>=0 && frame.y>=0 && frame.x+frame.paperWidth<=width && frame.y+frame.paperHeight<height*.9);
    assert.ok(frame.footer>frame.border*3);
  }
});

test('portable director profiles keep display and placement settings without camera IDs or private calibration',()=>{
  const data=portableStudioSettings({cam:'camera-local',calibration:{key:'camera-samples'},actorLayout:{bride:{y:8}},stageFormat:'wide'});
  assert.equal(data.cam,''); assert.equal(data.calibration,null);
  assert.equal(data.actorLayout.bride.y,8); assert.equal(data.stageFormat,'wide');
});

test('camera discards late streams and recovers from a missing or stalled frame',async()=>{
  const requested=[], sent=[], old=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const create=()=>{
    const track=Object.assign(new EventTarget(),{stopped:false,stop(){this.stopped=true;}});
    return {track,stream:{getVideoTracks:()=>[track],getTracks:()=>[track]}};
  };
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia(){return new Promise(resolve=>requested.push(resolve));}}}});
  try {
    const video={play:async()=>{},readyState:2,currentTime:0};
    const camera=new ExhibitionCamera(video,message=>sent.push([camera.state,message]));
    const first=camera.start('old');
    const second=camera.start('new');
    const late=create(), live=create();
    requested[1](live.stream); assert.equal(await second,true);
    requested[0](late.stream); assert.equal(await first,false);
    assert.equal(late.track.stopped,true);
    camera.tick(performance.now());
    assert.equal(camera.flowing(performance.now()),true);
    camera.tick(performance.now()+1900);
    assert.equal(camera.state,'recovering');
    assert.equal(live.track.stopped,true);
    assert.ok(sent.at(-1)[1].includes('재연결'));
    camera.tick(camera.retryAt+1);
    const recovered=create(); requested[2](recovered.stream);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(camera.state,'live');
    camera.stop(); assert.equal(recovered.track.stopped,true);
  } finally { Object.defineProperty(globalThis,'navigator',old); }
});

test('32:9 creates two continuous 16:9 outputs, with no lost column in odd formats',()=>{
  assert.deepEqual(stageSize('wide','hd'),{width:2560,height:720});
  const left=composition('left',2560,720,1920,1080,displayDefaults);
  const right=composition('right',2560,720,1920,1080,displayDefaults);
  assert.deepEqual(left,{sx:0,sy:0,sw:1280,sh:720,dx:0,dy:0,dw:1920,dh:1080});
  assert.deepEqual(right,{...left,sx:1280});
  const oddLeft=composition('left',405,720,800,600,displayDefaults);
  const oddRight=composition('right',405,720,800,600,displayDefaults);
  assert.equal(oddLeft.sx+oddLeft.sw,oddRight.sx);
  assert.equal(oddRight.sx+oddRight.sw,405);
});

test('4:3 and vertical output can fit, crop and position independently',()=>{
  const g=composition('combined',1280,720,800,600,displayDefaults);
  assert.equal(g.dy,75);
  assert.equal(g.dw,800);
  const fill=composition('combined',1280,720,540,960,{...displayDefaults,fit:'cover',x:7,zoom:110});
  assert.ok(fill.dw>540 && fill.dh>960);
  assert.ok(Math.abs(fill.dx+fill.dw/2-307.8)<.01);
  const cfg=normalizeSettings({outputMode:'pair',stageFormat:'wide',cameraQuality:'low',displays:{left:{x:5,brightness:120},right:{mirror:true,zoom:999}}});
  assert.equal(cfg.displays.left.x,5);
  assert.equal(cfg.displays.right.x,0);
  assert.equal(cfg.displays.right.zoom,130);
  assert.equal(cfg.cameraQuality,'low');
});

test('protected programme fits in the projector viewport even with cover, zoom and maximum offset',()=>{
  for(const view of ['combined','left','right']) for(const [w,h] of [[1920,1080],[560,1000],[800,600],[321,640]]){
    const rect=composition(view,2560,720,w,h,{...displayDefaults,fit:'cover',zoom:130,x:20,y:-20},true);
    const scale=rect.dw/rect.sw, epsilon=1e-7;
    assert.ok(rect.dx+rect.dw*protectedStageInsets.x>=-epsilon);
    assert.ok(rect.dx+rect.dw*(1-protectedStageInsets.x)<=w+epsilon);
    assert.ok(rect.dy+720*scale*protectedStageInsets.top>=-epsilon);
    assert.ok(rect.dy+720*scale*(1-protectedStageInsets.bottom)<=h+epsilon);
  }
});

test('live capture requires the selected projection set; blackout, guide and missing views pause only new triggers',()=>{
  const registry=new OutputRegistry(1500);
  const left={closed:false},right={closed:false},combined={closed:false};
  assert.equal(registry.receive('invalid',{},100),false);
  registry.receive('left',left,100);
  assert.equal(registry.ready('pair',300),false);
  registry.receive('right',right,1200);
  assert.equal(registry.ready('pair',1300),true);
  assert.equal(registry.ready('pair',1700),false);
  registry.receive('combined',combined,1700);
  const run={armed:true,outputReady:registry.ready('single',1700)};
  assert.equal(allowAutomatic(run),true);
  assert.equal(allowAutomatic({...run,blackout:true}),false);
  assert.equal(allowAutomatic({...run,guide:true}),false);
  combined.closed=true;
  assert.equal(registry.ready('single',1800),false);
  assert.equal(allowAutomatic({armed:true,rehearsal:true,outputReady:false}),true);
  assert.equal(allowAutomatic({armed:false,rehearsal:true,outputReady:true}),false);
});

test('demo windows fit one source or two non-overlapping regions in landscape and portrait',()=>{
  const single={x:0,y:0,width:1920,height:1080};
  assert.deepEqual(demoPanels('camera',1920,1080),[{key:'camera',...single}]);
  assert.deepEqual(demoPanels('beam',1920,1080),[{key:'beam',...single}]);
  const [left,right]=demoPanels('both',1920,1080);
  assert.equal(left.key,'camera'); assert.equal(right.key,'beam');
  assert.ok(left.width<right.x && right.x+right.width===1920);
  assert.equal(left.height,right.height);
  const [top,bottom]=demoPanels('both',1080,1920);
  assert.ok(top.height<bottom.y && bottom.y+bottom.height===1920);
  assert.equal(top.width,bottom.width);
  const registry=new OutputRegistry();
  for(const view of ['camera','beam','both']) assert.equal(registry.receive(view,{closed:false},0),false);
  assert.equal(registry.ready('single',0),false);
});

test('a tracked exit releases after a stable empty view with moderate reference drift',()=>{
  const {monitor,hold,frame}=simulation();
  const shifted=Uint8Array.from(empty,(value,i)=>i%SAMPLE_W<4?value+28:value);
  hold(25);
  hold(15,[pose('seated')],visitor);
  monitor.lock();
  const invisible=hold(50,[],shifted);
  assert.ok(invisible.foreground>=.085 && invisible.foreground<.24);
  assert.equal(monitor.release(),false);
  frame([pose('seated')],visitor);
  for(let i=1;i<=8;i++) frame([pose('seated',i*.043)],i>=6?shifted:visitor,i>=6?.01:.3);
  hold(25,[],shifted);
  assert.equal(monitor.release(),false);
  hold(15,[],shifted);
  assert.equal(monitor.release(),true);
});

test('a fast exit releases after sustained empty evidence close to the reference',()=>{
  const {monitor,hold}=simulation();
  const shifted=Uint8Array.from(empty,(value,i)=>i%SAMPLE_W<2 || (i%SAMPLE_W===2 && i<8*SAMPLE_W)?value+28:value);
  hold(25);
  hold(15,[pose('seated')],visitor);
  monitor.lock();
  const pending=hold(35,[],shifted);
  assert.ok(pending.foreground>=.085 && pending.foreground<.12);
  assert.equal(monitor.release(),false);
  hold(20,[],shifted);
  assert.equal(monitor.release(),true);
});
