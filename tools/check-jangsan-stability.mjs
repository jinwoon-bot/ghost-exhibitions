import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {AudioOutput,VoiceGraph} from '../site/works/jangsan/audio-routing.mjs';
import {LiftDecision,PersonTracker,PhoneTracker,lightMetrics,makeReference,normalizeProfile,normalizeRoi,
  phoneSample,profileMatches,referenceSeparation} from '../site/works/jangsan/detection.mjs';

const roi=normalizeRoi({x:.30,y:.29,w:.40,h:.42});
const width=96,height=72;
function frame({lifted=false,offset=0,shadow=0,blocked=false,dark=false,flash=false,touched=false,small=false}={}){
  const pixels=new Uint8Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const [u,v]=[x/(width-1),y/(height-1)];
    const inside=u>.38&&u<.62&&v>.34&&v<.65;
    const handset=inside&&(u<.45||u>.55||(v>.43&&v<.56));
    const marked=inside&&(u<.41||u>.59||v>.58);
    let level=105+(x%7)*3+(y%5)*4;
    if(inside)level=40+(x%5)*4;
    if(marked)level=156;
    if(!lifted&&handset)level=210-(y%4)*9;
    if(touched&&u>.51&&u<.57&&v>.43&&v<.60)level=68;
    if(shadow&&u>.31&&u<.63&&v>.31&&v<.68)level-=shadow;
    if(blocked&&u>.30&&u<.70&&v>.29&&v<.71)level=6;
    if(dark)level=3;
    pixels[y*width+x]=Math.max(0,Math.min(255,level+offset+(flash?72:0)));
  }
  return {pixels,width,height,sourceWidth:small?128:640,sourceHeight:small?96:480};
}
const sample=(options={})=>phoneSample(frame(options),roi);
const references=()=>{
  const down=makeReference(Array.from({length:8},(_,i)=>sample({offset:i%3}))).reference;
  const up=makeReference(Array.from({length:8},(_,i)=>sample({lifted:true,offset:i%3}))).reference;
  assert.ok(referenceSeparation(down,up)>=6);
  return {version:1,camera:'device-a:640×480',roi,down,up};
};
const unavailablePhone={available:false,state:'unknown',reason:'영역 없음',since:null};
const phoneState=(state,since=0)=>({available:true,state,since,confidence:.94,reason:state});
const gestureState=(since=null,available=true)=>({available,since,confidence:available?.93:0,reason:available?'손 이동 대기':'관절 가려짐'});
function drive(tracker,profile,start,count,sampleNow) {
  let result;
  for(let i=0;i<count;i++)result=tracker.update(sampleNow(i),profile,start+i*100);
  return result;
}

test('two separate stable cradle references round trip and reject a different camera or crop',()=>{
  const profile=references();
  assert.deepEqual(normalizeProfile(JSON.parse(JSON.stringify(profile))),profile);
  assert.ok(profileMatches(profile,'device-a:640×480',roi));
  assert.equal(profileMatches(profile,'device-b:640×480',roi),false);
  assert.equal(profileMatches(profile,'device-a:1280×720',roi),false);
  assert.equal(profileMatches(profile,profile.camera,{...roi,x:.31}),false);
  assert.equal(normalizeProfile({...profile,down:{patch:[],ring:[]}}),null);
  assert.match(makeReference(Array(8).fill(sample({dark:true}))).reason,/밝기/);
  assert.match(makeReference(Array.from({length:8},(_,i)=>sample({lifted:i===4}))).reason,/변화/);
});

test('phone stays down with touch, shadows and exposure jumps, confirms a lift and stable replacement',()=>{
  const profile=references(),tracker=new PhoneTracker();
  assert.equal(drive(tracker,profile,0,8,()=>sample()).state,'down');
  assert.notEqual(drive(tracker,profile,800,9,()=>sample({touched:true})).state,'up');
  assert.notEqual(drive(tracker,profile,1700,8,()=>sample({shadow:25})).state,'up');
  const flash=tracker.update(sample({flash:true}),profile,2500);
  assert.equal(flash.available,false);
  assert.match(flash.reason,/조명/);
  assert.notEqual(drive(tracker,profile,2600,14,()=>sample()).state,'up');
  const raised=drive(tracker,profile,4000,8,()=>sample({lifted:true,small:true,offset:9}));
  assert.equal(raised.state,'up');
  assert.ok(raised.confidence>.3);
  assert.equal(drive(tracker,profile,4800,8,()=>sample()).state,'down');
  assert.equal(tracker.update(null,profile,5600).state,'unknown');
  assert.notEqual(tracker.update(sample({lifted:true}),profile,5700).state,'up');
});

test('a dark or covered cradle is unavailable instead of a negative handset vote',()=>{
  const profile=references();
  assert.equal(new PhoneTracker().update(sample({dark:true}),profile,200).available,false);
  assert.equal(new PhoneTracker().update(sample({blocked:true}),profile,200).available,false);
  assert.equal(new PhoneTracker().update(sample(),null,200).available,false);
  assert.ok(lightMetrics(frame().pixels).brightness>50);
  assert.equal(lightMetrics(frame({dark:true}).pixels).confidence,0);
});

function landmarks({x=.50,y=.30,scale=1,hand='down',upper=false,occluded=false,confidence=.96}={}){
  const lower=hand==='down', scratch=hand==='scratch', face=hand==='face';
  const points=Array.from({length:33},()=>({x,y,visibility:0}));
  const point=(index,dx,dy,visibility=confidence)=>{points[index]={x:x+dx*scale,y:y+dy*scale,visibility};};
  point(0,0,-.013);point(2,-.026,-.03);point(5,.026,-.03);
  point(7,-.043,0);point(8,.043,0);
  point(11,-.085,.145);point(12,.085,.145);
  point(13,-.106,.235);point(14,.115,.245);
  const handLoc=lower?[-.115,.330]:scratch?[-.045,-.15]:face?[.008,.035]:[-.052,.035];
  const vis=occluded?.08:confidence;
  point(15,...handLoc,vis);point(17,handLoc[0]-.004,handLoc[1]-.006,vis);
  point(19,handLoc[0]+.005,handLoc[1]-.005,vis);
  point(16,.125,.30);
  if(!upper){point(23,-.055,.39);point(24,.055,.39);point(25,-.06,.52);point(26,.06,.52);point(27,-.06,.64);point(28,.06,.64);}
  return points;
}
function feedPose(tracker,list,at,options={}){
  return tracker.update(list,{at,aspect:4/3,quality:.8,...options});
}

test('bright full body, low and high camera framing, dim upper body and partial landmark loss',()=>{
  for(const [label,geometry,quality] of [
    ['bright full body',{y:.23,scale:1.04},.93],['high camera',{y:.36,scale:.86},.68],
    ['low camera',{y:.20,scale:1.15},.72],['dim upper body',{y:.33,upper:true,scale:.89},.27],
  ]){
    const t=new PersonTracker();
    assert.ok(feedPose(t,[landmarks(geometry)],0,{quality}).detected,label);
    const raised=feedPose(t,[landmarks({...geometry,hand:'ear'})],240,{quality}).gesture;
    assert.equal(raised.since,240,label);
    assert.ok(raised.available,label);
    assert.ok(feedPose(t,[landmarks({...geometry,occluded:true})],340,{quality}).detected,label);
    assert.equal(feedPose(t,[],440,{quality}).detected,false,label);
  }
  assert.equal(feedPose(new PersonTracker(),[landmarks({scale:.18,upper:true})],100).detected,false);
  assert.equal(feedPose(new PersonTracker(),[landmarks({confidence:.23})],100).detected,false);
});

test('head scratch, hand across face and a hand already at the ear do not count',()=>{
  const t=new PersonTracker();
  feedPose(t,[landmarks()],0);
  assert.equal(feedPose(t,[landmarks({hand:'scratch'})],200).gesture.since,null);
  assert.equal(feedPose(t,[landmarks({hand:'face'})],300).gesture.since,null);
  const fresh=new PersonTracker();
  assert.equal(feedPose(fresh,[landmarks({hand:'ear'})],500).gesture.since,null);
  feedPose(fresh,[landmarks()],600);
  assert.equal(feedPose(fresh,[landmarks({hand:'ear'})],1500).gesture.since,null,'frames cannot bridge a camera disconnect');
});

test('a larger second visitor cannot donate their hand gesture during the first visitor’s ring',()=>{
  const tracker=new PersonTracker(),target={x:.34,y:.28,scale:.83,upper:true},other={x:.71,y:.20,scale:1.1};
  const initial=feedPose(tracker,[landmarks(target),landmarks(other)],0,{zone:{x:.35}});
  assert.ok(initial.landmarks[0].x<.5);
  const after=feedPose(tracker,[landmarks({...other,hand:'ear'}),landmarks(target)],140,{locked:true});
  assert.equal(after.gesture.id,initial.gesture.id);
  assert.equal(after.gesture.since,null);
  assert.equal(feedPose(tracker,[landmarks({...other,hand:'ear'})],340,{locked:true}).detected,false);
  assert.equal(feedPose(tracker,[landmarks({...target,hand:'ear'})],490,{locked:true}).gesture.since,490);
});

const decide=(d,at,phone,gesture,mode='auto',extra={})=>d.update({at,active:true,phone,gesture,mode,hold:650,...extra});
test('automatic and combined modes require a real pickup with an ordered, held call pose',()=>{
  for(const mode of ['auto','both']){
    const d=new LiftDecision(),down=phoneState('down');
    decide(d,0,down,gestureState(),mode);
    assert.equal(decide(d,700,down,gestureState(200),mode).confirmed,false);
    assert.equal(decide(d,1400,phoneState('up',1200),gestureState(),mode).confirmed,false);
    assert.equal(decide(d,2100,phoneState('up',1200),gestureState(1820),mode).confirmed,false);
    assert.equal(decide(d,2500,phoneState('up',1200),gestureState(1820),mode).confirmed,true);
    assert.match(decide(d,2900,phoneState('up',1200),gestureState(1820),mode).reason,/1회/);
    d.update({at:3000,active:false});
    assert.equal(decide(d,5000,phoneState('up',1200),gestureState(1820),mode).confirmed,false);
  }
  const late=new LiftDecision();
  decide(late,0,phoneState('down'),gestureState(),'both');
  decide(late,400,phoneState('up',200),gestureState(),'both');
  assert.equal(decide(late,6500,phoneState('up',200),gestureState(5300),'both').confirmed,false);
});

test('single evidence takes longer in auto, strict modes never borrow an unavailable signal',()=>{
  const roiOnly=new LiftDecision();
  decide(roiOnly,0,phoneState('down'),gestureState(null,false));
  assert.equal(decide(roiOnly,900,phoneState('up',200),gestureState(null,false)).confirmed,false);
  assert.equal(decide(roiOnly,1550,phoneState('up',200),gestureState(null,false)).confirmed,true);
  const poseOnly=new LiftDecision();
  decide(poseOnly,0,unavailablePhone,gestureState());
  assert.equal(decide(poseOnly,900,unavailablePhone,gestureState(200)).confirmed,false);
  assert.equal(decide(poseOnly,1700,unavailablePhone,gestureState(200)).confirmed,true);
  const transient=new LiftDecision();
  decide(transient,0,phoneState('down'),gestureState());
  decide(transient,1400,phoneState('down'),gestureState(200));
  assert.equal(decide(transient,1700,unavailablePhone,gestureState(200)).confirmed,false);
  assert.equal(decide(transient,1800,phoneState('down'),gestureState(200)).confirmed,false);
  const both=new LiftDecision();
  decide(both,0,phoneState('down'),gestureState(null,false),'both');
  assert.equal(decide(both,1800,phoneState('up',200),gestureState(null,false),'both').confirmed,false);
  assert.equal(decide(new LiftDecision(),2500,unavailablePhone,gestureState(null,false)).confirmed,false);
  const explicitRoi=new LiftDecision();
  decide(explicitRoi,0,phoneState('down'),gestureState(),'roi');
  assert.equal(decide(explicitRoi,1100,phoneState('up',200),gestureState(),'roi').confirmed,true);
  const explicitPose=new LiftDecision();
  decide(explicitPose,0,phoneState('down'),gestureState(),'gesture');
  assert.equal(decide(explicitPose,1250,phoneState('down'),gestureState(200),'gesture').confirmed,true);
  const disconnected=new LiftDecision();
  decide(disconnected,0,phoneState('down'),gestureState(),'roi');
  decide(disconnected,500,{...unavailablePhone,disconnected:true},gestureState(),'roi');
  assert.equal(decide(disconnected,2200,phoneState('up',900),gestureState(),'roi').confirmed,false);
});

test('graph attaches each media to one source, keeps level and reconnects after a clip replacement',()=>{
  const sources=new Set(),output={},makeNode=()=>({gain:{value:0},connect(){},disconnect(){}});
  const ctx={
    createGain:makeNode,
    createAnalyser:()=>({...makeNode(),getFloatTimeDomainData:data=>data.fill(.12)}),
    createMediaElementSource(media){assert.ok(!sources.has(media));sources.add(media);return makeNode();},
  };
  const graph=new VoiceGraph(ctx,output),first={},second={};
  const gain=graph.attach(first,2);
  assert.equal(graph.attach(first,1),gain);
  assert.equal(gain.gain.value,1);
  assert.ok(graph.level()>.1);
  graph.attach(second,2);graph.attach(first,2);
  assert.equal(sources.size,2);
  graph.detach();assert.equal(graph.level(),0);
});

test('separate outputs serialise reconnects and show unsupported or disconnected devices',async()=>{
  const calls=[];
  const context={
    async setSinkId(id){calls.push(id);if(id==='gone')throw new DOMException('unplugged','NotFoundError');},
  };
  const tv=new AudioOutput(context),aux=new AudioOutput(context);
  await Promise.all([tv.select('tv'),aux.select('aux')]);
  assert.equal(tv.actual,'tv');assert.equal(aux.actual,'aux');
  await aux.select('gone');assert.equal(aux.actual,'');assert.match(aux.message,/기본 출력/);
  await Promise.all([aux.select('one'),aux.select('two')]);
  assert.equal(aux.actual,'two');
  assert.ok(!calls.includes('one'));
  const unsupported=new AudioOutput({});
  await unsupported.select('aux');assert.match(unsupported.message,/미지원/);
});

test('protected original MP4s and final-stage visual and sound functions are byte-identical to the backup',()=>{
  // SHA-256 of the assets and effect sections in backup 8f61e53.
  const work=new URL('../site/works/jangsan/',import.meta.url);
  const sha=value=>createHash('sha256').update(value).digest('hex');
  const sources={
    a1:'a1618792efb9f70988994c0ce38aff5de23eb4397e8bf8d66bb0827be3eff3dc',
    a2:'a64c927d99eba0451d824529989420fe850d720891e97ce4a8e920dd16408226',
    a3:'693720679525e52757523caec0d139ef929a48f75c380329f1309ff3b06a4c0a',
    loop:'5a3d68683b8aecb189f5b88b6d475934d7e78248f7be06516c7ac38f17959b16',
    final:'a0f429f392254aca9f1863af52f28d666142409f0d186eb88234e5ddeaa91fda',
  };
  for(const [name,expected] of Object.entries(sources)){
    assert.equal(sha(readFileSync(new URL(name+'.mp4',work))),expected,name);
  }
  const current=readFileSync(new URL('index.html',work),'utf8').replaceAll('\r\n','\n');
  for(const [start,end,expected] of [
    ['/* strange sound in the handset','/* ================= cameras','1a0229be2e8e0d50f34e8ae1c79b04b22e14a1a78832da166de6bd8525c11c4d'],
    ['/* ================= render frame into the tape canvas','/* Broadcast signal loss','53779233635c5ed627b6119359240c828f0cf862a8e777f9483fbda893d7736d'],
    ['/* Broadcast signal loss','/* ================= panel','a550db6062e6894bd3ba8fe2342681742e3af07d1711a909b80c0ae6293b5a06'],
  ]){
    assert.equal(sha(current.slice(current.indexOf(start),current.indexOf(end))),expected,start);
  }
});
