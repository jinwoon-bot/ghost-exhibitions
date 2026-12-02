import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Score, STATES, NUMBERS, REACTIONS, COUNT_GRACE_MS, thresholds } from '../site/works/yagwanggwi/score.mjs';
import { ClapDetector, DEFAULT_CLAP_INTERVAL } from '../site/works/yagwanggwi/clap.mjs';
import { Microphone } from '../site/works/yagwanggwi/microphone.mjs';

const make = () => {
  const events = [];
  const score = new Score((...event) => events.push(event));
  score.reset(100);
  return { score, events };
};
function nextCount(score) {
  const time = score.next + COUNT_GRACE_MS;
  score.step(time);
  return time;
}

const { score, events } = make();
assert.equal(score.view(100).eyes, 0);
score.step(score.next);
assert.equal(score.view(score.next).count, 0, 'scheduled count allows in-flight microphone input to win');
const first = nextCount(score);
assert.equal(score.view(first).eyes, 1);
assert.deepEqual(events.at(-1), ['count', 1, 1]);
const second = nextCount(score);
assert.equal(score.view(second).eyes, 2);
const hit = score.next + 30;
score.step(hit);
assert.equal(score.view(hit).eyes, 2);
assert.equal(score.interrupt(hit), true);
assert.equal(score.state, STATES.INTERRUPTED);
assert.equal(score.view(hit).eyes, 1);
assert.deepEqual(events.at(-1), ['interruption', 'startled']);
assert.equal(score.interrupt(hit + DEFAULT_CLAP_INTERVAL - 1), false);
score.step(score.next);
assert.equal(score.state, STATES.ANNOYED);
score.step(hit + 760);
assert.deepEqual(events.at(-1), ['mutter']);
score.step(score.next);
assert.equal(score.state, STATES.RESUMING);
assert.equal(nextCount(score), hit + score.settings.resumeMs);
assert.equal(score.eyes, 2);
assert.equal(score.view(hit+2200).appearances, 3);

const { score: double, events: doubleEvents } = make();
nextCount(double);
nextCount(double);
let time = nextCount(double) + 20;
assert.ok(double.interrupt(time));
assert.ok(double.interrupt(time += 230));
assert.equal(double.eyes, 1);
assert.equal(double.state, STATES.INTERRUPTED);
assert.deepEqual(doubleEvents.slice(-2), [['interruption','startled'],['interruption','stop']]);
assert.ok(double.interrupt(time += 230));
assert.equal(double.state, STATES.BANISHED);
assert.equal(double.eyes, 0);
assert.equal(double.interrupt(time+650),false);
double.step(time+700);
double.step(time+900);
assert.equal(doubleEvents.filter(([type]) => type==='farewell').length,1);
double.step(double.next);
assert.equal(double.state, STATES.RECOVERING);
double.step(double.next);
assert.equal(double.state, STATES.RESET);
double.step(double.next);
assert.equal(double.state, STATES.COUNTING);
assert.equal(double.peak,0);
assert.equal(double.valid,0);
assert.equal(double.validTotal,3);
nextCount(double);
assert.equal(double.eyes,1);

const { score: one } = make();
one.configure({maxEyes:3,closeEyes:4,minClaps:1});
const attempt = nextCount(one) + 20;
assert.ok(one.interrupt(attempt));
assert.equal(one.eyes,0);
assert.equal(one.state,STATES.INTERRUPTED);
assert.ok(one.interrupt(attempt+240));
assert.equal(one.valid,1,'an empty clap is not valid toward banishment');
assert.equal(one.state,STATES.INTERRUPTED);
assert.equal(thresholds({minClaps:1}).minClaps,2);

const { score: cap, events: capEvents } = make();
cap.configure({maxEyes:4});
for (let i=0;i<35;i++) nextCount(cap);
assert.equal(cap.eyes,4);
assert.equal(cap.appearances,4);
assert.equal(capEvents.filter(([type])=>type==='count').length,35);
assert.ok(cap.count <=4);

const { score: abandoned } = make();
const partial = nextCount(abandoned) + 25;
abandoned.interrupt(partial);
abandoned.step(abandoned.next);
abandoned.step(abandoned.next);
nextCount(abandoned);
abandoned.step(partial+abandoned.settings.idleResetMs);
assert.equal(abandoned.state,STATES.RESET);
abandoned.step(abandoned.next);
assert.equal(abandoned.state,STATES.COUNTING);
assert.equal(abandoned.valid,0);

const meter = [];
const rate = 48000;
const detector = new ClapDetector(rate, report => {
  if (report.clap) meter.push(detector.samples/rate);
});
let rng=121;
const bursts = [1.43, 1.66, 1.79, 2.57];
const signal = new Float32Array(rate*5);
for (let i=0;i<signal.length;i++) {
  const t=i/rate;
  rng=(Math.imul(rng,1664525)+1013904223)>>>0;
  const noise=rng/2147483648-1;
  const speech=t>3?Math.min(1,(t-3)*6)*(.079*Math.sin(t*2*Math.PI*172)+.023*Math.sin(t*2*Math.PI*490)):0;
  const music=.012*Math.sin(t*2*Math.PI*86)*(.5+.5*Math.sin(t*11));
  let clap=0;
  for (const onset of bursts) {
    const age=t-onset;
    if (age>=0 && age<.038) clap+=noise*.66*Math.exp(-age*93)*Math.min(1,age*1100);
  }
  signal[i]=noise*.004+music+speech+clap;
}
for (let i=0;i<signal.length;i+=128) detector.push(signal.subarray(i,i+128));
assert.equal(meter.length,3);
for (const [i,onset] of [bursts[0],bursts[1],bursts[3]].entries()) {
  assert.ok(meter[i]>=onset && meter[i]-onset<.056,'qualified clap is reported within the count arbitration window');
}
detector.calibrate();
detector.push(signal.subarray(rate*1.4,rate*2.52));
assert.equal(meter.length,3,'noise calibration masks impulses');

Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{
  async getUserMedia(constraints) {
    assert.equal(constraints.video,false);
    assert.equal(constraints.audio.autoGainControl,false);
    throw new DOMException('no microphone','NotFoundError');
  },
}}});
globalThis.window={isSecureContext:true};
const absentMic=new Microphone(()=>assert.fail('No phantom clap'),()=>{});
assert.equal(await absentMic.start({audioWorklet:{}},''),false);
assert.match(absentMic.status,/마이크 장치를 찾을 수 없습니다.*Space/);

let endings=0;
const longRun=new Score(type=>{ if (type==='banished') endings++; });
for (let t=0;t<=3*60*60*1000;t+=50) {
  if (t%30000 >= 20000 && t%30000 <= 23200 && t%200===0) longRun.interrupt(t);
  longRun.step(t);
  assert.ok(longRun.eyes>=0 && longRun.eyes<=longRun.settings.maxEyes);
}
assert.ok(endings>=300,'three virtual hours repeatedly banish and recover');

const asset = name => new URL('../site/works/yagwanggwi/assets/'+name,import.meta.url);
const coordinates = JSON.parse(await readFile(asset('weave-eyes.json'),'utf8'));
assert.ok(coordinates.length >= thresholds({maxEyes:99}).maxEyes);
const manifest=JSON.parse(await readFile(asset('voice/manifest.json'),'utf8'));
assert.equal(manifest.count.length,NUMBERS.length);
assert.equal(manifest.reveal,'last-line.wav','retained legacy audio');
const responses = [...REACTIONS.map(([slot])=>manifest.reactions[slot]),manifest.reactions.wait,manifest.banished];
for (const file of [...manifest.count,...responses,manifest.reveal]) {
  const wave=await readFile(asset('voice/'+file));
  assert.ok(wave.length>2400 && wave.toString('ascii',0,4)==='RIFF');
}
const clip=await readFile(asset('yagwanggwi-approach.mp4'));
assert.equal(clip.toString('ascii',4,8),'ftyp');
for (const name of ['index.html','app.mjs','score.mjs','scene.mjs','sound.mjs','style.css']) {
  const source=await readFile(new URL('../site/works/yagwanggwi/'+name,import.meta.url),'utf8');
  assert.doesNotMatch(source,/LUNGE|yagwanggwi-approach\.mp4|drawLunge|approach-film/i);
}
console.log('PASS automatic count, one eye per count, same-frame clap priority, one-eye closure, resume, banishment thresholds, recovery, 3 PCM claps, three virtual hours, 18 live WAVs and preserved old video.');
