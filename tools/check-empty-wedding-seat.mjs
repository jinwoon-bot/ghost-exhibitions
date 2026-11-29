import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Sequence,actorForView,actorFrame,calibrationKey,figureGeometry,normalizeSettings,readMedia,seatedWaitMs,validSnapshot} from '../site/works/wedding/empty-seat/core.mjs';
import {Occupancy, poseVote} from '../site/works/wedding/empty-seat/occupancy.mjs';
import {analyzePoses} from '../site/works/wedding/empty-seat/pose.mjs';
import {motionTiming,normalizeTiming,rehearsalFrame,rehearsalTimeline,timingDefaults} from '../site/works/wedding/empty-seat/timeline.mjs';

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
  sequence.leave(finish - 1400);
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
  if (type === 'seated') rect(37, 16, 64, 49, illumination > 20 ? 96 : 37);
  if (type === 'bag') rect(43, 36, 57, 46, 93);
  if (type === 'passer') rect(20, 8, 36, 59, 70);
  return {image, width, height};
}

function rig(overrides = {}, illumination = 43) {
  const detector = new Occupancy(normalizeSettings(overrides));
  let t = 0;
  const feed = (shape, frames, light = illumination, pose, poseFailed=false) => {
    const {image, width, height} = scene(shape, light);
    let result;
    for (let i = 0; i < frames; i++) {
      t += 125;
      const evidence=typeof pose==='object'?{...pose,at:t}:pose===undefined?null:{at:t,seated:pose};
      result=detector.sample(image,width,height,t,evidence,poseFailed);
    }
    return result;
  };
  detector.calibrate();
  assert.equal(feed('empty', 15).status, 'calibrated');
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
  for(let i=0;i<17;i++)detector.sample(image,100,60,i*125);
  for(let row=11;row<51;row++)image.fill(80,row*100+33,row*100+67);
  let result;
  for(let i=17;i<50;i++)result=detector.sample(image,100,60,i*125,null,true);
  assert.equal(result.rejection,'uniform-light');
  assert.equal(result.occupied,false);
});
