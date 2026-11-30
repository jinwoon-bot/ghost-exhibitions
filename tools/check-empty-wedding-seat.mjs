import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {Sequence,actorForView,actorFrame,calibrationKey,figureGeometry,normalizeSettings,readMedia,seatedWaitMs,validSnapshot} from '../site/works/wedding/empty-seat/core.mjs';
import {Occupancy, poseVote} from '../site/works/wedding/empty-seat/occupancy.mjs';
import {analyzePoses} from '../site/works/wedding/empty-seat/pose.mjs';
import {SeatCalibration} from '../site/works/wedding/empty-seat/calibration.mjs';
import {buildSeatReference,matchesCamera,seatedSample} from '../site/works/wedding/empty-seat/seat-reference.mjs';
import {motionTiming,normalizeTiming,rehearsalFrame,rehearsalTimeline,timingDefaults} from '../site/works/wedding/empty-seat/timeline.mjs';
import review from '../site/works/wedding/empty-seat/animation-review/review-sequence.js';

const media = readMedia();
const advance = (sequence, phase) => {
  for (let t = 1000; t < 40000; t += 25) {
    sequence.tick(t, media);
    if (sequence.state.phase === phase) return t;
  }
  assert.fail(`missing ${phase}`);
};

test('exact 2-second threshold, staggered fade, full repeat and indefinite hold', () => {
  const sequence = new Sequence();
  sequence.candidate(true, 400);
  sequence.seat(700);
  sequence.tick(700 + seatedWaitMs - 1, media);
  assert.equal(sequence.state.phase, 'seated_wait');
  sequence.tick(700 + seatedWaitMs, media);
  assert.deepEqual(sequence.state, {phase: 'appearing', since: 2700, session: 1});
  assert.equal(actorFrame('songaksi', sequence.state, 2800, media).alpha, 0);
  assert.ok(actorFrame('mongdal', sequence.state, 2800, media).alpha > 0);
  const t = advance(sequence, 'holding');
  sequence.tick(t + 86_400_000, media);
  assert.equal(sequence.state.phase, 'holding');
  assert.notEqual(actorFrame('mongdal', sequence.state, t, media).rate, actorFrame('songaksi', sequence.state, t, media).rate);
  const finish = t + 86_403_000;
  sequence.leave(finish - timingDefaults.exit);
  sequence.tick(finish, media);
  assert.equal(sequence.state.phase, 'idle');
  assert.equal(sequence.seat(finish + 999), false);
  assert.equal(sequence.seat(finish + 1000), true);
  assert.equal(sequence.state.session, 2);
});

for (const phase of ['seated_wait', 'appearing', 'revealing', 'gazing', 'leaning', 'holding']) {
  test(`departure cancels ${phase}`, () => {
    const sequence = new Sequence();
    sequence.seat(1000);
    const time = advance(sequence, phase) + 100;
    sequence.leave(time);
    assert.equal(sequence.state.phase, phase === 'seated_wait' ? 'idle' : 'exiting');
    sequence.tick(time + 1500, media);
    assert.equal(sequence.state.phase, 'idle');
    assert.equal(actorFrame('mongdal', sequence.state, time + 1500, media).alpha, 0);
  });
}

test('manual once, blackout lock and stale display protection', () => {
  const sequence = new Sequence();
  sequence.seat(1000, 'once');
  const t = advance(sequence, 'holding');
  sequence.tick(t + 12100, media);
  assert.equal(sequence.state.phase, 'exiting');
  sequence.reset(t + 12500, true);
  assert.equal(sequence.seat(t + 12600), false);
  sequence.reset(t + 13000);
  assert.equal(sequence.seat(t + 13100), true);
  assert.equal(validSnapshot({type: 'snapshot', at: 1000}, 3500), false);
  assert.equal(validSnapshot({type: 'snapshot', at: 1000}, 3499), true);
  assert.deepEqual(actorForView('left', false), ['mongdal']);
  assert.deepEqual(actorForView('right', false), ['songaksi']);
  assert.deepEqual(actorForView('left', true), ['songaksi']);
  assert.equal(actorForView('dual', false).length, 2);
});

test('a temporarily uncertain confirmed seat must recover for two seconds before appearance',()=>{
  const sequence=new Sequence();
  sequence.seat(1000);
  sequence.tick(2400,media,false);
  sequence.tick(3700,media,false);
  assert.equal(sequence.state.phase,'seated_wait');
  sequence.tick(3900,media,true);
  sequence.tick(5899,media,true);
  assert.equal(sequence.state.phase,'seated_wait');
  sequence.tick(5900,media,true);
  assert.equal(sequence.state.phase,'appearing');
  assert.equal(sequence.state.since,5900);
});

test('holding and late output use the decoded lean endpoint as the fallback pose',()=>{
  const frame=actorFrame('songaksi',{phase:'holding',since:1000},1100,media);
  assert.equal(frame.anchor,'lean');
  assert.equal(frame.kind,'breath_loop');
  assert.equal(frame.alpha,1);
});

const finalManifest=JSON.parse(readFileSync(new URL('../site/works/wedding/empty-seat/media.json',import.meta.url),'utf8'));
const finalMedia=readMedia(finalManifest);

test('the exhibition loads all approved motion and anchors, and preflight can detect a missing new phase',()=>{
  assert.equal(finalMedia.finalMotion,true);
  assert.equal(finalMedia.complete,true);
  assert.deepEqual(finalMedia.kinds,['reveal','gaze','lean','inspect','breath_loop']);
  assert.equal(finalMedia.clips.mongdal.reveal.frameRate,60);
  assert.match(finalMedia.clips.songaksi.breath_loop.url,/assets\/final-motion\/songaksi_breath_loop\.mp4$/);
  assert.match(finalMedia.anchors.mongdal.inspect,/mongdal_inspect\.png$/);
  const {songaksi_inspect,...otherClips}=finalManifest.clips;
  assert.equal(readMedia({...finalManifest,clips:otherClips}).complete,false);
});

test('the two live actors match the approved preview timing across the complete motion',()=>{
  const sequence=new Sequence();
  const start=1000;
  sequence.seat(start);
  const kinds={reveal:'reveal',gaze:'gaze',lean:'lean',inspect:'inspect',hold:'breath_loop'};
  for(let time=0;time<=16000;time+=19){
    sequence.tick(start+time,finalMedia);
    for(const actor of ['mongdal','songaksi']){
      const expected=review.frameAt(time/1000,review.defaults,actor);
      const frame=actorFrame(actor,sequence.state,start+time,finalMedia,sequence.timing);
      assert.ok(Math.abs(frame.alpha-expected.opacity)<.001);
      assert.equal(frame.kind,kinds[expected.phase]);
      if(frame.kind){
        assert.ok(Math.abs(frame.elapsed-expected.seconds*1000)<1);
        assert.equal(frame.rate,1);
      }
      if(expected.phase==='front')assert.equal(frame.anchor,'front');
    }
  }
  sequence.tick(start+120_000,finalMedia);
  assert.equal(sequence.state.phase,'holding');
  assert.notEqual(finalMedia.clips.mongdal.breath_loop.duration,finalMedia.clips.songaksi.breath_loop.duration);
});

test('departure fades the current projected frame, preserves the hidden actor and continues an active breath',()=>{
  const sample=(departMs)=>{
    const sequence=new Sequence();
    sequence.seat(1000);
    const at=1000+departMs;
    sequence.tick(at,finalMedia);
    const initial=actorFrame('mongdal',sequence.state,at,finalMedia,sequence.timing);
    sequence.leave(at);
    const frame=actorFrame('mongdal',sequence.state,at+400,finalMedia,sequence.timing);
    return {sequence,frame,initial,at};
  };
  const entrance=sample(2120);
  assert.ok(entrance.frame.alpha>0&&entrance.frame.alpha<entrance.initial.alpha);
  assert.equal(actorFrame('songaksi',entrance.sequence.state,entrance.at+400,finalMedia).alpha,0);
  const turn=sample(11800);
  assert.equal(turn.frame.kind,'inspect');
  assert.equal(turn.frame.elapsed,turn.initial.elapsed);
  assert.equal(turn.frame.hold,true);
  const breath=sample(14500);
  assert.equal(breath.frame.kind,'breath_loop');
  assert.equal(breath.frame.elapsed,breath.initial.elapsed+400);
  assert.equal(breath.frame.hold,false);
  breath.sequence.tick(breath.at+timingDefaults.exit,finalMedia);
  assert.equal(breath.sequence.state.phase,'idle');
});

test('existing default timing migrates to the approved cut and custom timing survives',()=>{
  const previous={appear:2200,reveal:7917,revealOffset:350,gaze:2200,lean:7917,exit:1400,breathLevel:85};
  assert.equal(normalizeTiming(previous).appear,1650);
  assert.equal(normalizeTiming(previous).breathLevel,85);
  assert.equal(normalizeTiming({...previous,lean:5500}).lean,5500);
  assert.equal(normalizeTiming({...previous,lean:5500}).appear,2200);
});

test('bounds and portable settings exclude trial camera IDs and images', () => {
  const settings = normalizeSettings({roi: {x: .95, y: .95, w: 1, h: 1}, enter: .31, exit: .8, deviceId: 'not-portable', quality: 'invalid', pixels: [1]});
  assert.ok(settings.roi.x + settings.roi.w <= 1);
  assert.ok(settings.exit <= settings.enter - .08);
  assert.equal(settings.quality, 'auto');
  assert.equal('deviceId' in settings, false);
  assert.equal('pixels' in settings, false);
});

function scene(type, illumination = 43) {
  const width = 100, height = 60;
  const image = new Uint8Array(width * height).fill(illumination);
  const rect = (left, top, right, bottom, value) => {
    for (let y = top; y < bottom; y++) image.fill(value, y * width + left, y * width + right);
  };
  if (type === 'seated') rect(37, 16, 64, 49, illumination >= 80 ? illumination+48 : illumination > 20 ? 96 : 37);
  if (type === 'sparse-seated') rect(48,21,52,45,illumination+37);
  if (type === 'bag') rect(43, 36, 57, 46, 93);
  if (type === 'passer') rect(20, 8, 36, 59, 70);
  return {image, width, height};
}

function rig(overrides = {}, illumination = 43) {
  const detector = new Occupancy(normalizeSettings(overrides));
  let t = 0;
  const feed = (shape, frames, light = illumination, pose, poseFailed=false, occupancyOnly=false) => {
    const {image, width, height} = scene(shape, light);
    let result;
    for (let i = 0; i < frames; i++) {
      t += 125;
      const evidence=typeof pose==='object'?{...pose,at:t}:pose===undefined?null:{at:t,seated:pose};
      result=detector.sample(image,width,height,t,evidence,poseFailed,occupancyOnly);
    }
    return result;
  };
  detector.calibrate();
  assert.equal(feed('empty', 20).status, 'calibrated');
  feed.useReference=value=>detector.useReference(value);
  return feed;
}

test('normal light, reject passer and bag, debounce, hold a motionless sitter and rearm', () => {
  const feed = rig({poseFilter: false});
  assert.equal(feed('passer', 30).occupied, false);
  assert.equal(feed('bag', 30).occupied, false);
  assert.equal(feed('seated', 3).occupied, false);
  assert.equal(feed('empty', 10).occupied, false);
  assert.equal(feed('seated', 23).occupied, true);
  assert.equal(feed('seated', 600).occupied, true);
  assert.equal(feed('empty', 3).occupied, true);
  assert.equal(feed('empty', 16).occupied, false);
  assert.equal(feed('seated', 23).occupied, true);
});

test('pose rejection, low-light foreground and temporary phone light', () => {
  const feed = rig();
  assert.equal(feed('seated', 30, 43, false).occupied, false);
  assert.equal(feed('empty', 15, 98).status, 'exposure');
  assert.equal(feed('empty', 15).occupied, false);
  assert.equal(feed('seated', 30, 43, true).occupied, true);
  assert.equal(feed('empty', 7, 100).occupied, true);
  assert.equal(feed('empty', 20, 100).occupied, false);
  const dark = rig({lowLight: .8}, 10);
  assert.equal(dark('seated', 28).occupied, true);
  assert.equal(dark('empty', 24, 0).status, 'dark');
  assert.equal(dark('empty', 24, 0).occupied, false);
});

test('pose filters standing visitor and selects seated figure among bystanders', () => {
  const pose = (x, seated) => {
    const points = [];
    const set = (i, x, y, z = 0) => { points[i] = {x, y, z, visibility: .9}; };
    set(11, x - .05, .3); set(12, x + .05, .3);
    set(23, x - .05, .58); set(24, x + .05, .58);
    set(25, x - .05, seated ? .61 : .72, seated ? -.2 : 0);
    set(27, x - .05, .86, seated ? -.2 : 0);
    return points;
  };
  const roi = normalizeSettings().roi;
  assert.equal(poseVote([pose(.5, false)], roi, false), false);
  assert.equal(poseVote([pose(.2, true), pose(.5, true)], roi, false), true);
  assert.equal(poseVote([pose(.2, true), pose(.5, false)], roi, false), false);
  const tracked=analyzePoses([pose(.2,true),pose(.5,true)],[],roi,true,.52);
  assert.equal(tracked.people.length,2);
  assert.equal(tracked.primary.seated,true);
  assert.ok(tracked.primary.bounds.x1>.43 && tracked.primary.bounds.x2<.57);
  assert.equal(analyzePoses([pose(.5,true)],[],roi,false,.95).seated,false);
});

test('calibrated low-light fallback is controlled and a reliable standing pose vetoes entry',()=>{
  const poor=rig({poseFilter:true,dimFallback:false},10);
  assert.equal(poor('seated',28).occupied,false);
  const feed=rig({poseFilter:true,dimFallback:true},10);
  const standing={seated:false,reliable:true,present:true,inChair:true,reason:'standing',confidence:.88};
  const sitting={...standing,seated:true,reason:'seated'};
  assert.equal(feed('seated',28,10,standing).occupied,false);
  assert.equal(feed('seated',21,10,sitting).occupied,true);
  assert.equal(feed('seated',20,10).occupied,true);
  const transient=feed('empty',8,0);
  assert.equal(transient.suspended,true);
  assert.equal(transient.occupied,true);
  assert.equal(transient.entryValid,false);
  assert.equal(feed('seated',12,10).occupied,true);
  assert.equal(feed('empty',29,10).departed,false);
  assert.equal(feed('empty',12,10).occupied,false);
});

test('known seated signature with hidden ankles requires chair occupancy evidence in normal lighting',()=>{
  const keypoints=[];
  const set=(i,x,y)=>{keypoints[i]={x,y,z:0,visibility:.88};};
  set(0,.50,.25);set(11,.46,.33);set(12,.54,.33);set(13,.44,.42);
  set(23,.46,.63);set(24,.54,.63);
  const roi=normalizeSettings().roi;
  const trained={x:.50,y:.63,torso:.30};
  const basic=analyzePoses([keypoints],[],roi,false,.52);
  const partial=analyzePoses([keypoints],[],roi,false,.52,trained);
  assert.equal(basic.partialSeat,false);
  assert.equal(partial.partialSeat,true);
  assert.equal(partial.seated,false);
  const feed=rig({poseFilter:true});
  assert.equal(feed('empty',20,43,partial).occupied,false);
  assert.equal(feed('seated',22,43,partial).occupied,true);
});

test('real and simulated timing use the same clip limits, offsets and rates',()=>{
  const clips=readMedia({clips:Object.fromEntries(['mongdal','songaksi'].flatMap(actor=>['reveal','lean','breath_loop'].map(kind=>[`${actor}_${kind}`,{durationMs:7917}])))});
  const timing=normalizeTiming({...timingDefaults,wait:450,appear:900,reveal:1000,revealOffset:250,gaze:0,lean:15000,
    breathLevel:40,breathSpeed:120,exit:700,cooldown:250,previewHold:4000});
  assert.equal(motionTiming(clips,timing,'reveal').duration,4949);
  assert.equal(motionTiming(clips,timing,'lean').duration,12180);
  const timeline=rehearsalTimeline(clips,timing);
  const sequence=new Sequence();
  sequence.seat(0,'once',timing);
  for(const range of timeline.ranges){
    if(range.start===range.end)continue;
    sequence.tick(range.start,clips);
    assert.equal(sequence.state.phase,range.phase);
    assert.equal(rehearsalFrame(timeline,range.start,1).state.phase,range.phase);
  }
  const range=timeline.ranges.find(range=>range.phase==='revealing');
  const cue=rehearsalFrame(timeline,range.start+400,4);
  const a=actorFrame('mongdal',cue.state,cue.time,clips,timing);
  const b=actorFrame('songaksi',cue.state,cue.time,clips,timing);
  assert.equal(a.elapsed-b.elapsed,250);
  assert.ok(a.rate<=1.6&&a.rate>1.59);
  const hold=timeline.ranges.find(range=>range.phase==='holding');
  const h=rehearsalFrame(timeline,hold.start+100,4);
  assert.equal(actorFrame('songaksi',h.state,h.time,clips,timing).breathLevel,.4);
  sequence.tick(timeline.total,clips);
  assert.equal(sequence.state.phase,'idle');
  assert.equal(sequence.seat(timeline.total+249,'auto',timing),false);
});

test('layout never stretches a character and requires an explicit switch to allow clipping',()=>{
  const layout={x:93,y:55,scale:78,opacity:62,safe:true};
  const safe=figureGeometry(layout,'dual',1920,1080);
  const manual=figureGeometry({...layout,safe:false},'dual',1920,1080);
  assert.equal(safe.clipping,true);
  assert.ok(safe.x+safe.size/2<=1920);
  assert.ok(manual.x+manual.size/2>1920);
  const config=normalizeSettings();
  const signature={x:.5,y:.63,torso:.28,aspect:4/3,roi:calibrationKey(config.roi,false),deviceId:'private'};
  assert.equal(normalizeSettings({seatSignature:signature}).seatSignature.deviceId,undefined);
  assert.equal(normalizeSettings({seatSignature:signature,mirror:true}).seatSignature,null);
});

test('upper-body recording permits seated evidence without visible hips, knees, or ankles',()=>{
  const body=[];
  for(const [i,x,y] of [[0,.5,.30],[11,.43,.42],[12,.57,.42],[13,.41,.53],[14,.59,.53]])body[i]={x,y,visibility:.92};
  const roi=normalizeSettings().roi;
  const sample=analyzePoses([body],[],roi,false);
  assert.equal(sample.reason,'upper-unregistered');
  const trained=analyzePoses([body],[],roi,false,.52,sample.primary.signature);
  assert.equal(trained.upperSeat,true);
  const feed=rig();
  assert.equal(feed('empty',20,43,trained).occupied,false);
  assert.equal(feed('seated',26,43,trained).occupied,true);
  assert.equal(feed('seated',18,43).occupied,true);
  assert.equal(feed('empty',22,43).occupied,false);
});

test('AI failure background mode is opt-in and still rejects full-region lighting changes',()=>{
  assert.equal(rig()('seated',30,43,null,true).occupied,false);
  const fallback=rig({aiFallback:true});
  assert.equal(fallback('seated',32,43,null,true).method,'ai-fallback');
  assert.equal(fallback('seated',16,43,null,true).occupied,true);
  const normalized=normalizeSettings({aiFallback:true});
  const detector=new Occupancy(normalized);
  const image=new Uint8Array(100*60).fill(40);
  detector.calibrate();
  for(let i=0;i<20;i++)detector.sample(image,100,60,i*125);
  for(let row=11;row<51;row++)image.fill(80,row*100+33,row*100+67);
  let result;
  for(let i=20;i<50;i++)result=detector.sample(image,100,60,i*125,null,true);
  assert.equal(result.rejection,'uniform-light');
  assert.equal(result.occupied,false);
});

function frontalPose({x=.5,head,shoulder,hip,knee,foot}){
  const points=[];
  for(const [index,px,y] of [[0,x,head],[11,x-.065,shoulder],[12,x+.065,shoulder],
    [23,x-.05,hip],[24,x+.05,hip],[25,x-.05,knee],[26,x+.05,knee],[27,x-.05,foot],[28,x+.05,foot]]){
    points[index]={x:px,y,z:0,visibility:.96};
  }
  return analyzePoses([points],[],normalizeSettings().roi,false);
}

test('bright frontal seated visitor with straight projected knee angles and high hip enters, leaves and returns',()=>{
  const standing=frontalPose({head:.08,shoulder:.18,hip:.38,knee:.58,foot:.85});
  const sitting=frontalPose({head:.14,shoulder:.223,hip:.413,knee:.479,foot:.57});
  assert.equal(standing.standing,true);
  assert.equal(sitting.inChair,true);
  assert.equal(sitting.reason,'compact-seat');
  assert.ok((.413-.19)/.66<.36);
  const feed=rig({},100);
  assert.equal(feed('empty',20,100).occupied,false);
  assert.equal(feed('seated',25,100,standing).rejection,'standing');
  assert.equal(feed('sparse-seated',4,100,sitting).occupied,false);
  const confirmed=feed('sparse-seated',17,100,sitting);
  assert.equal(confirmed.occupied,true);
  assert.ok(confirmed.stableMs>=1000);
  assert.equal(feed('seated',4,100,standing).occupied,true);
  assert.equal(feed('seated',13,100,standing).occupied,false);
  assert.equal(feed('empty',14,100).occupied,false);
  assert.equal(feed('sparse-seated',22,100,sitting).occupied,true);
});

test('bright sparse occupancy can pass without pose verification, while centered standing pose still vetoes temporary mode',()=>{
  const feed=rig({poseFilter:false},100);
  assert.equal(feed('empty',20,100).occupied,false);
  assert.equal(feed('passer',25,100).occupied,false);
  assert.equal(feed('bag',25,100).occupied,false);
  const occupied=feed('sparse-seated',25,100);
  assert.equal(occupied.occupied,true,JSON.stringify(occupied));
  assert.ok(occupied.torso<.15&&occupied.seat<.16);
  assert.ok(occupied.raw<.58);
  assert.equal(feed('empty',24,100).occupied,false);
  const standing=frontalPose({head:.08,shoulder:.18,hip:.38,knee:.58,foot:.85});
  assert.equal(rig({},100)('seated',30,100,standing,false,true).occupied,false);
});

test('measured standing height reduction can confirm an ambiguous seated pose',()=>{
  const standing=frontalPose({head:.08,shoulder:.18,hip:.38,knee:.58,foot:.85});
  const shorter=frontalPose({head:.17,shoulder:.285,hip:.475,knee:.580,foot:.624});
  assert.equal(shorter.seated,false);
  assert.equal(shorter.standing,false);
  const without=rig({},100);
  assert.equal(without('sparse-seated',20,100,shorter).rejection,'posture');
  const feed=rig({},100);
  assert.equal(feed('seated',10,100,standing).occupied,false);
  const result=feed('sparse-seated',21,100,shorter);
  assert.equal(result.method,'height-hybrid');
  assert.ok(result.heightChange.reduction>.30);
  assert.equal(result.occupied,true);
});

const cameraGeometry={width:1280,height:720,roi:calibrationKey(normalizeSettings().roi,false)};
const cameraViews={
  high:{seated:[[0,.49,.34],[11,.44,.45],[12,.54,.44]],standing:[[0,.49,.14],[11,.43,.26],[12,.54,.25]]},
  eye:{seated:[[0,.5,.32],[11,.44,.42],[12,.56,.42],[23,.46,.62],[24,.54,.62],[25,.46,.66]],
    standing:[[0,.50,.12],[11,.44,.25],[12,.56,.25],[23,.46,.47],[24,.54,.47],[25,.46,.68],[27,.46,.87]]},
  low:{seated:[[0,.50,.37],[11,.45,.49],[12,.55,.49],[25,.46,.70],[26,.54,.69],[27,.46,.82]],
    standing:[[0,.5,.13],[11,.45,.24],[12,.55,.24],[25,.46,.62],[26,.54,.62],[27,.46,.86]]},
  side:{seated:[[0,.47,.30],[11,.46,.44],[23,.45,.62],[25,.58,.68],[27,.60,.79]],
    standing:[[0,.46,.11],[11,.45,.23],[23,.44,.49],[25,.44,.66],[27,.43,.84]]},
};
const pointsFrom=fixture=>Object.assign([],Object.fromEntries(fixture.map(([index,x,y])=>[index,{x,y,visibility:.97,z:0}])));
const forCamera=(poses,angle='eye',reference=null,roi=normalizeSettings().roi,mirror=false)=>
  analyzePoses(poses.map(pointsFrom),[],roi,mirror,.52,null,reference,angle);
const samplesFrom=sample=>Array.from({length:10},(_,index)=>({...sample,at:index*250}));
function recordedSeat(angle,feed){
  const poses=cameraViews[angle];
  const pose=forCamera([poses.seated],angle);
  const frame=feed('seated',4,100,pose);
  const sample=seatedSample(pose.primary,frame,normalizeSettings().roi);
  assert.ok(sample,`registration input missing for ${angle}`);
  const reference=buildSeatReference(samplesFrom(sample),cameraGeometry);
  assert.ok(reference,`registration failed for ${angle}`);
  return {reference,pose,poses,frame};
}

for(const angle of Object.keys(cameraViews)){
  test(`adaptive ${angle} camera confirms a seated visitor, rejects standing and confirms departure and return`,()=>{
    const feed=rig({cameraAngle:angle},100);
    const {reference,poses}=recordedSeat(angle,feed);
    feed.useReference(reference);
    const sitting=forCamera([poses.seated],angle,reference);
    const standing=forCamera([poses.standing],angle,reference);
    assert.equal(sitting.inChair,true);
    assert.equal(feed('empty',20,100,standing).occupied,false);
    assert.equal(feed('seated',24,100,standing).occupied,false);
    assert.equal(feed('seated',4,100,sitting).state,'candidate');
    const confirmed=feed('seated',12,100,sitting);
    assert.equal(confirmed.state,'seated');
    assert.equal(confirmed.method,'reference-hybrid');
    assert.ok(confirmed.referenceScore>=.74);
    assert.equal(feed('seated',3,100,standing).state,'departing');
    assert.equal(feed('seated',5,100,sitting).state,'seated');
    assert.equal(feed('bag',6,100,{present:false}).state,'departing');
    assert.equal(feed('bag',17,100,{present:false}).occupied,false);
    assert.equal(feed('seated',12,100,sitting).state,'seated');
  });
}

test('an operator-confirmed reference accepts a pose labeled standing and requires a successful seating trial and departure',()=>{
  const feed=rig({cameraAngle:'eye'},100);
  const {pose,frame}=recordedSeat('eye',feed);
  const oldResult={...pose,standing:true,reason:'standing',seated:false};
  let attached;
  const wizard=new SeatCalibration(value=>{attached=value;feed.useReference(value);});
  const settings=normalizeSettings();
  const observation={frames:true,calibrated:true,roi:settings.roi,geometry:cameraGeometry};
  wizard.observe(observation,0);
  wizard.startRecording(0);
  for(let i=0;i<10;i++)wizard.observe({...observation,pose:{...oldResult,at:i*250},occupancy:frame},i*250);
  assert.ok(attached);
  assert.equal(wizard.phase,'trial');
  assert.equal(wizard.trial,'vacate');
  wizard.observe({...observation,occupancy:feed('empty',8,100,{present:false})},2700);
  assert.equal(wizard.trial,'sit');
  wizard.observe({...observation,pose:oldResult,occupancy:{...frame,entryValid:true,method:'hybrid'}},2800);
  assert.equal(wizard.trial,'sit');
  const confirmed=feed('seated',14,100,oldResult);
  assert.equal(confirmed.method,'reference-hybrid');
  assert.equal(confirmed.entryValid,true);
  wizard.observe({...observation,pose:oldResult,occupancy:confirmed},4400);
  assert.equal(wizard.trial,'leave');
  wizard.observe({...observation,occupancy:feed('empty',16,100,{present:false})},6500);
  assert.equal(wizard.trial,'passed');
  assert.equal(wizard.phase,'trial');
  wizard.observe({calibrated:false},7000);
  assert.equal(wizard.phase,'empty');
  wizard.startRecording(7100);
  wizard.cancel(true);
  assert.equal(wizard.phase,'seated');
  assert.equal(wizard.recordingAt,null);
  assert.equal(wizard.reference,null);
});

test('portable profiles validate geometry and strip extra source data',()=>{
  const {reference}=recordedSeat('side',rig({cameraAngle:'side'},100));
  const portable=JSON.parse(JSON.stringify(normalizeSettings({cameraAngle:'side',
    seatReference:{...reference,deviceId:'private',frame:[1],foreground:{...reference.foreground,mask:[1]}},pixels:[1]})));
  assert.equal(portable.cameraAngle,'side');
  assert.deepEqual(portable.seatReference,reference);
  assert.equal(portable.pixels,undefined);
  assert.equal(matchesCamera(portable.seatReference,cameraGeometry),true);
  assert.equal(matchesCamera(portable.seatReference,{...cameraGeometry,width:1920,height:1080}),false);
  assert.equal(normalizeSettings({...portable,mirror:true}).seatReference,null);
  assert.equal(normalizeSettings({...portable,roi:{...portable.roi,x:.24}}).seatReference,null);
});

test('target selection retains a calibrated sitter beside a closer and overlapping bystander',()=>{
  const {reference,poses}=recordedSeat('side',rig({cameraAngle:'side'},100));
  const bystander=poses.standing.map(([index,x,y])=>[index,x+.08,y]);
  const combined=forCamera([bystander,poses.seated],'side',reference);
  assert.equal(combined.people.length,2);
  assert.ok(combined.primary.referenceMatch>.95);
  const reversed=forCamera([poses.seated,bystander],'side',reference);
  assert.deepEqual(reversed.primary.features,combined.primary.features);
  const feed=rig({cameraAngle:'side'},100);
  feed.useReference(reference);
  assert.equal(feed('seated',12,100,combined).state,'seated');
  const left=forCamera([bystander],'side',reference);
  assert.equal(feed('seated',4,100,left).state,'departing');
  assert.equal(feed('seated',17,100,left).occupied,false);
});

test('adaptive reference tolerates different seated height but rejects bending, bags, shadows and passers',()=>{
  const feed=rig({cameraAngle:'eye'},100);
  const {reference,poses}=recordedSeat('eye',feed);
  feed.useReference(reference);
  const shorter=poses.seated.map(([index,x,y])=>[index,x,index===0||index===11||index===12?y+.07:y]);
  const bent=[[0,.60,.39],[11,.52,.37],[12,.65,.41],[23,.48,.47],[24,.55,.47],[25,.51,.68],[27,.52,.88]];
  const passer=poses.standing.map(([index,x,y])=>[index,x-.27,y]);
  assert.equal(feed('bag',20,100,{present:false}).occupied,false);
  assert.equal(feed('seated',20,100,{present:false}).occupied,false);
  assert.equal(feed('passer',22,100,forCamera([passer],'eye',reference)).occupied,false);
  assert.equal(feed('seated',22,100,forCamera([bent],'eye',reference)).occupied,false);
  assert.equal(feed('seated',22,100,forCamera([shorter],'eye',reference)).occupied,true);
});

test('background learning reports occupied, dark, flicker, movement and invalid regions, then allows a fresh calibration',()=>{
  const detector=new Occupancy(normalizeSettings());
  function end(make,pose){
    detector.calibrate();
    let result;
    for(let frame=0;frame<20;frame++){
      const at=frame*125;
      const {image,width,height}=make(frame);
      result=detector.sample(image,width,height,at,pose?{...pose,at}:null);
      if(result.status!=='calibrating')return result;
    }
    return result;
  }
  assert.equal(end(()=>scene('empty',100),{inChair:true,present:true}).status,'calibration-occupied');
  assert.equal(end(()=>scene('empty',0)).status,'calibration-dark');
  assert.equal(end(frame=>scene('empty',frame%2?100:125)).status,'calibration-light');
  assert.equal(end(frame=>{
    const source=scene('empty',100);
    for(let row=11;row<51;row++)source.image.fill(155,row*100+(frame%2?33:50),row*100+(frame%2?50:67));
    return source;
  }).status,'calibration-motion');
  assert.equal(end(()=>({width:4,height:4,image:new Uint8Array(16).fill(100)})).status,'calibration-roi');
  const clean=end(()=>scene('empty',100));
  assert.equal(clean.status,'calibrated');
  assert.equal(clean.baselineNoise,0);
});

test('a persistent physical camera view change clears calibration, while a brief projector flicker does not',()=>{
  const detector=new Occupancy(normalizeSettings());
  function view(offset){
    const frame=scene('empty',100);
    for(let row=0;row<frame.height;row++)for(let x=0;x<frame.width;x++)frame.image[row*frame.width+x]=(Math.floor(x/8)+offset)%2?80:148;
    return frame.image;
  }
  const take=(image,index)=>detector.sample(image,100,60,index*125,{at:index*125,present:false});
  detector.calibrate();
  let result;
  for(let index=0;index<20;index++)result=take(view(0),index);
  assert.equal(result.status,'calibrated');
  const flash=view(0).map(value=>value+30);
  assert.equal(take(flash,20).status,'exposure');
  assert.notEqual(take(view(0),21).status,'uncalibrated');
  for(let index=22;index<50;index++){
    result=take(view(1),index);
    if(result.status==='calibration-stale')break;
  }
  assert.equal(result.status,'calibration-stale');
  assert.equal(take(view(1),51).status,'uncalibrated');
});
