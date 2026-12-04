import assert from "node:assert/strict";
import { CONFIG } from "../site/works/ghost-crowd/src/config.js";
import { ExperienceState } from "../site/works/ghost-crowd/src/state-machine.js";
import { waveOpacity, wavePeriodMs } from "../site/works/ghost-crowd/src/wave.js";

const columns = Array.from({ length: 13 }, (_, index) => index / 12);
const visibility = (time, direction) => columns.map((x) => waveOpacity(time, x, direction));
for (const direction of [-1, 1]) {
  assert.equal(Math.max(...visibility(wavePeriodMs * 0.5, direction)), 0);
  assert.equal(waveOpacity(wavePeriodMs, 0.5, direction), 1);
}
assert.ok(waveOpacity(wavePeriodMs * 0.82, 0, 1) > waveOpacity(wavePeriodMs * 0.82, 1, 1));
assert.ok(waveOpacity(wavePeriodMs * 0.82, 1, -1) > waveOpacity(wavePeriodMs * 0.82, 0, -1));

const state = new ExperienceState(CONFIG.behavior);
for (let frame = 0; frame < 50; frame += 1) {
  state.update({ present: true, movement: 0.004, x: 0.3 + 0.003 * frame }, 100);
}
assert.equal(state.scene, "following");
for (let frame = 0; frame < 21; frame += 1) {
  state.update({ present: true, movement: 0, x: 0.447 }, 100);
}
assert.equal(state.scene, "gathering");
console.log("Ghost Crowd wave and slow follow verified.");
