import assert from 'node:assert/strict';
import {test} from 'node:test';
import model from '../site/works/wedding/empty-seat/animation-review/review-sequence.js';

const {actors,defaults,normalize,labels,stages,frameAt,exitOpacity,endOfMotion} = model;

test('both characters start concealed and appear without changing stage alpha outside the fade',()=>{
  assert.equal(frameAt(1.999,defaults,'mongdal').opacity,0);
  assert.equal(frameAt(2.5,defaults,'mongdal').phase,'appear');
  assert.ok(Math.abs(frameAt(defaults.wait+defaults.appear/2,defaults,'mongdal').opacity-.5)<1e-7);
  assert.equal(frameAt(defaults.wait+defaults.appear,defaults,'mongdal').phase,'reveal');
  assert.equal(frameAt(defaults.wait+defaults.appear,defaults,'mongdal').opacity,1);
  assert.equal(frameAt(2.25,defaults,'songaksi').phase,'wait');
});

test('frontal gaze precedes leaning and a single inward second look with a deliberate offset',()=>{
  for(const actor of actors) {
    const chart=stages(defaults,actor);
    assert.deepEqual(chart.map(stage=>stage.phase),['wait','appear','reveal','front','gaze','lean','inspect','hold']);
    for(const {phase,begin} of chart.slice(1)) assert.equal(frameAt(begin,defaults,actor).phase,phase);
    const secondLook=chart.find(stage=>stage.phase==='inspect');
    assert.equal(frameAt(secondLook.end-.02,defaults,actor).phase,'inspect');
    assert.equal(frameAt(secondLook.end+.02,defaults,actor).phase,'hold');
  }
  const first=stages(defaults,'mongdal').find(stage=>stage.phase==='gaze');
  const second=stages(defaults,'songaksi').find(stage=>stage.phase==='gaze');
  assert.ok(Math.abs(second.begin-first.begin-defaults.offset)<1e-7);
});

test('there is no automatic ending and departure preserves current opacity before fading',()=>{
  for(const actor of actors) {
    assert.equal(frameAt(6000,defaults,actor).phase,'hold');
    for(const stage of stages(defaults,actor)) {
      const at=stage.begin+.10;
      const {opacity}=frameAt(at,defaults,actor);
      assert.equal(exitOpacity(0,defaults.exit,opacity),opacity);
      assert.equal(exitOpacity(defaults.exit,defaults.exit,opacity),0);
    }
  }
  assert.equal(exitOpacity(defaults.exit/2,defaults.exit),.5);
  assert.equal(labels.exit,'이탈 페이드');
});

test('timing controls are bounded and change only the intended ranges',()=>{
  const timing=normalize({...defaults,offset:8,front:3,breath:-2,wait:NaN});
  assert.equal(timing.offset,1.5);
  assert.equal(timing.front,3);
  assert.equal(timing.breath,0);
  assert.equal(timing.wait,2);
  assert.ok(endOfMotion(timing)>endOfMotion(defaults));
});
