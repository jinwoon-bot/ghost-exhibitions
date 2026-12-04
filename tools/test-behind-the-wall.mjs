import assert from "node:assert/strict";
import { Audience, simulatedAudience } from "../site/works/ghost-crowd/src/audience.js";
import { defaults } from "../site/works/ghost-crowd/src/operator-settings.js";

const people = new Audience();
let tracks;
for (let step = 0; step <= 34; step += 1) {
  const x = 0.18 + step * 0.018;
  const a = { x, y: 0.42, size: 0.26 };
  const b = { x: 1 - x, y: 0.55, size: 0.20 };
  const c = { x: 0.84, y: 0.78, size: 0.17 };
  const detections = step % 2 ? [c, b, a] : [a, b, c];
  if (step >= 13 && step <= 15) detections.splice(detections.indexOf(a), 1);
  const now = step * 80;
  people.ingest(detections, now, 3);
  tracks = people.step(now, 0.08, defaults);
}
assert.deepEqual(tracks.map(({ id, slot }) => [id, slot]), [[1, 0], [2, 1], [3, 2]]);
assert.ok(tracks[0].rawX > 0.7 && tracks[1].rawX < 0.3);
assert.ok(tracks[0].trail.some((value) => value > 0));

for (let step = 35; step < 85; step += 1) {
  const now = step * 80;
  people.ingest([{ x: 0.792, y: 0.42 }, { x: 0.208, y: 0.55 }, { x: 0.84, y: 0.78 }], now, 3);
  tracks = people.step(now, 0.08, defaults);
}
assert.ok(tracks.every((track) => track.state === "IDLE"));
assert.notEqual(tracks[0].phase, tracks[1].phase);
assert.equal(people.step(11000, 0.08, defaults).length, 0);
assert.equal(simulatedAudience(0, 3).length, 3);
assert.equal(simulatedAudience(37000, 3).length, 0);
console.log("Three independent IDs, reordered detections, crossing, occlusion, trails, and exit passed.");
