import { headRegion, scanTile, trackedFaceRegion } from '../site/works/forbidden-broadcast/exhibit/detector.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Episode, PHOTO_DELAY, COPY } from '../site/works/forbidden-broadcast/exhibit/episode.mjs';

const dt = .01;
function advance(episode, seconds, intensity, present, settings, observed = true) {
  for (let tick = 0; tick < Math.round(seconds / dt); tick++) {
    episode.update(dt, intensity, present, settings, false, observed);
  }
}

test('near approach keeps the normal news for five seconds and returns to normal after the notice', () => {
  const episode = new Episode();
  advance(episode, 35, .18, true);
  assert.equal(episode.phase, 'normal');
  advance(episode, .18, .8, true);
  assert.equal(episode.phase, 'lead');
  const changes = [];
  for (let i = 0; i < 2600; i++) {
    const previous = episode.phase;
    episode.update(dt, .8, true);
    if (episode.phase !== previous) changes.push([episode.phase, (i + 1) * dt]);
  }
  const expected = [
    ['intrusion', 5], ['ident', 7], ['notice', 11], ['cooldown', 17], ['normal', 18.18],
  ];
  assert.deepEqual(changes.map(([phase]) => phase), expected.map(([phase]) => phase));
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(changes[i][1] - expected[i][1]) <= .03, JSON.stringify(changes));
  }
});

test('one active episode survives tracking loss and an occupying visitor cannot replay it', () => {
  const episode = new Episode();
  advance(episode, .18, .87, true);
  advance(episode, 4, 0, false);
  assert.equal(episode.phase, 'lead');
  advance(episode, 8, 0, false);
  assert.equal(episode.phase, 'notice');
  advance(episode, 20, .87, true);
  assert.equal(episode.phase, 'normal');
  assert.equal(episode.armed, false);
  advance(episode, 5, 0, false, {}, false);
  advance(episode, 3, .87, true);
  assert.equal(episode.phase, 'normal');
  advance(episode, .35, 0, false);
  advance(episode, 3, .87, true);
  assert.equal(episode.phase, 'normal');
  advance(episode, 1.05, .09, true);
  advance(episode, .20, .87, true);
  assert.equal(episode.phase, 'lead');
});

test('operator times are frozen when a cycle begins, and legacy settings cannot restore the rush', () => {
  const episode = new Episode();
  const settings = { lead: 2, ident: 3.7, notice: 4.5 };
  episode.update(dt, 0, false, settings, true);
  const phases = [];
  for (let i = 0; i < 2200; i++) {
    const previous = episode.phase;
    episode.update(dt, 0, false, { ...settings, finalScare: true, lead: 12 });
    if (episode.phase !== previous) phases.push(episode.phase);
  }
  assert.deepEqual(phases, ['intrusion', 'ident', 'notice', 'cooldown', 'normal']);
  assert.equal(PHOTO_DELAY, 1);
  assert.ok(COPY.at(-1).at + COPY.at(-1).span < 1);
});

test('camera responds to a detected person, shows the center ident after three seconds, and rearms after departure', () => {
  const episode = new Episode();
  const step = (seconds, present, person) => {
    for (let i = 0; i < Math.round(seconds / dt); i++) {
      episode.update(dt, .1, present, { lead: 12, finalScare: true }, false, true, person);
    }
  };
  step(5, false, false);
  assert.equal(episode.phase, 'normal');
  step(.01, true, true);
  step(2.98, true, true);
  assert.equal(episode.phase, 'intrusion');
  step(.04, true, true);
  assert.equal(episode.phase, 'ident');
  step(20, true, true);
  assert.equal(episode.phase, 'normal');
  assert.equal(episode.armed, false);
  step(1.1, false, false);
  step(3.05, true, true);
  assert.equal(episode.phase, 'ident');
});

test('music box variant shows the center card and holds the completed notice before powering off before the next visitor cycle', () => {
  const episode = new Episode({ musicBox: true });
  const tick = (present = true) => episode.update(dt, 1, present, {}, false, true, present);
  tick();
  assert.equal(episode.durations.ident, 3);
  assert.equal(episode.durations.notice, 9);
  assert.equal(episode.durations.poweroff, 3.2);
  const phases = [];
  for (let i = 0; i < 2100; i++) {
    const previous = episode.phase;
    tick();
    if (episode.phase !== previous) phases.push(episode.phase);
  }
  assert.deepEqual(phases, ['intrusion', 'ident', 'notice', 'poweroff', 'cooldown', 'normal']);
  assert.equal(episode.armed, false);
  for (let i = 0; i < 105; i++) tick(false);
  tick();
  assert.equal(episode.phase, 'lead');
});

test('head crops use source pixels, stay above the shoulders, and clamp at frame edges', () => {
  const center = headRegion({ x: .5, y: .55, w: .15 }, 1920, 1080);
  assert.ok(Math.abs(center.x + center.size / 2 - 960) <= .5);
  assert.ok(center.y < 594 && center.y + center.size > 594);
  const edge = headRegion({ x: .99, y: .1, w: .25 }, 640, 480);
  assert.equal(edge.x + edge.size, 640);
  assert.equal(edge.y, 0);
});

test('operator scan grids overlap and cover both edges in one sweep', () => {
  for (const [mode, cols] of [['2x2', 2], ['3x2', 3]]) {
    const tiles = Array.from({ length: cols * 2 }, (_, i) => scanTile(mode, i, 1280, 720));
    assert.equal(tiles[0].x, 0);
    assert.equal(tiles[cols - 1].x + tiles[cols - 1].w, 1280);
    assert.equal(tiles[cols].y + tiles[cols].h, 720);
    assert.ok(tiles[1].x < tiles[0].w && tiles[cols].y < tiles[0].h);
    assert.deepEqual(scanTile(mode, cols * 2, 1280, 720), tiles[0]);
  }
});

test('tracked-face crops magnify a small face and clamp safely at the image edges', () => {
  const center = trackedFaceRegion({ x: .5, y: .4, w: .05, h: .09 }, 1280, 720);
  assert.equal(center.x + center.size / 2, 640);
  assert.equal(center.y + center.size / 2, 288);
  const edge = trackedFaceRegion({ x: .98, y: .02, w: .05, h: .09 }, 1280, 720);
  assert.equal(edge.x + edge.size, 1280);
  assert.equal(edge.y, 0);
});
