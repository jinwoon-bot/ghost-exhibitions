const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const approach = (a, b, dt, lag) => a + (b - a) * (1 - Math.exp(-dt / lag));
const smooth = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const bins = 48;

function match(tracks, detections, now) {
  let best = [];
  let bestCost = Infinity;
  function search(i, mask, cost, path) {
    if (cost >= bestCost) return;
    if (i === tracks.length) {
      bestCost = cost;
      best = path;
      return;
    }
    const t = tracks[i];
    const age = clamp((now - t.seen) / 1000, 0, 0.65);
    search(i + 1, mask, cost + 0.23, [...path, -1]);
    detections.forEach((d, j) => {
      if (mask & (1 << j)) return;
      const expectedX = clamp(t.rawX + t.vx * age);
      const distance = Math.hypot(d.x - expectedX, (d.y - t.rawY) * 0.72);
      if (distance > 0.18 + age * 0.13) return;
      const sizeCost = Math.abs((d.size ?? 0.25) - t.size) * 0.34;
      search(i + 1, mask | (1 << j), cost + distance + sizeCost, [...path, j]);
    });
  }
  search(0, 0, 0, []);
  return best;
}

export class Audience {
  tracks = [];
  nextId = 1;

  ingest(detections, now, limit) {
    const incoming = detections.slice(0, limit);
    const paired = match(this.tracks, incoming, now);
    for (let i = 0; i < this.tracks.length; i += 1) {
      const track = this.tracks[i];
      const d = incoming[paired[i]];
      if (!d) continue;
      const seconds = Math.max(0.03, (now - track.seen) / 1000);
      const v = clamp((d.x - track.rawX) / seconds, -1.25, 1.25);
      const velocity = approach(track.vx, v, seconds, 0.14);
      track.accel = approach(track.accel, (velocity - track.vx) / seconds, seconds, 0.28);
      track.vx = velocity;
      track.rawX = d.x;
      track.rawY = d.y;
      track.size = approach(track.size, d.size ?? 0.25, seconds, 0.38);
      track.confidence = d.confidence ?? 1;
      track.seen = now;
    }
    incoming.forEach((d, i) => {
      if (paired.includes(i) || this.tracks.length >= limit) return;
      const used = this.tracks.map((track) => track.slot);
      const slot = [0, 1, 2].find((value) => !used.includes(value));
      const id = this.nextId++;
      this.tracks.push({
        id, slot, rawX: d.x, rawY: d.y, x: d.x, y: d.y, follow: d.x, spring: 0,
        vx: 0, accel: 0, flow: 0, direction: 1, nextDirection: 1,
        dirFor: 0, movingFor: 0, stillFor: 0, seen: now, born: now, size: d.size ?? 0.25,
        confidence: d.confidence ?? 1, state: "ENTER", opacity: 0, phase: (id * 0.618) % 1,
        trail: new Float32Array(bins),
      });
    });
  }

  step(now, dt, settings) {
    const { enterSeconds, exitSeconds, lagSeconds, trailSeconds, settleSeconds, directionSeconds } = settings;
    for (const t of this.tracks) {
      const age = (now - t.seen) / 1000;
      const exitAge = Math.max(0, age - 0.52);
      t.opacity = smooth((now - t.born) / (enterSeconds * 1000)) * (1 - smooth(exitAge / exitSeconds));
      const velocity = t.vx * Math.exp(-Math.max(0, age - 0.12) * 8);
      const absSpeed = Math.abs(velocity);
      const moving = absSpeed > settings.stillSensitivity * (t.state.startsWith("MOVE") ? 2.2 : 4.3);
      t.movingFor = moving ? t.movingFor + dt : 0;
      t.stillFor = moving ? 0 : t.stillFor + dt;
      const expected = velocity > 0 ? 1 : -1;
      if (expected !== t.nextDirection) t.dirFor = 0;
      t.nextDirection = expected;
      t.dirFor = moving ? t.dirFor + dt : 0;
      if (t.dirFor >= directionSeconds) t.direction = expected;
      if (exitAge > 0) t.state = "EXIT";
      else if (now - t.born < 380) t.state = "ENTER";
      else if (t.movingFor >= 0.13) t.state = t.direction > 0 ? "MOVE_RIGHT" : "MOVE_LEFT";
      else if (t.stillFor < settleSeconds && (t.state.startsWith("MOVE") || t.state === "SETTLE")) t.state = "SETTLE";
      else if (!moving || t.state === "EXIT" || t.state === "ENTER") t.state = "IDLE";
      t.x = approach(t.x, t.rawX, dt, Math.max(0.05, lagSeconds * 0.45 * 0.065 / settings.followSmoothing));
      t.y = approach(t.y, t.rawY, dt, 0.22);
      const omega = 2.2 / Math.max(0.19, lagSeconds);
      t.spring += ((t.x - t.follow) * omega * omega - 2 * settings.damping * omega * t.spring) * dt;
      t.follow = clamp(t.follow + t.spring * dt);
      t.flow = approach(t.flow, velocity, dt, Math.max(0.12, directionSeconds * 1.5));
      const rest = moving ? 1 : 0.29;
      t.phase = (t.phase + dt * rest / settings.waveSeconds) % 1;
      for (let i = 0; i < bins; i += 1) {
        const position = i / (bins - 1);
        t.trail[i] = Math.max(0, t.trail[i] - dt / trailSeconds);
        if (exitAge === 0 && moving && Math.abs(position - t.follow) < 0.032) {
          t.trail[i] = Math.max(t.trail[i], t.opacity * Math.min(1, absSpeed * 4));
        }
      }
    }
    this.tracks = this.tracks.filter((track) => (now - track.seen) / 1000 < 0.52 + exitSeconds);
    return this.tracks;
  }
}

export function simulatedAudience(now, count = 3) {
  const t = now / 1000;
  const phase = (t % 38) / 38;
  if (phase > 0.88) return [];
  const paths = [
    { x: 0.50 + 0.34 * Math.sin(t * 0.42), y: 0.46, size: 0.30 },
    { x: 0.50 - 0.33 * Math.sin(t * 0.37 + 0.14), y: 0.55, size: 0.23 },
    { x: 0.47 + 0.27 * Math.sin(t * 0.58 + 1.3), y: 0.38, size: 0.19 },
  ];
  if (phase > 0.40 && phase < 0.57) paths[0].x = 0.64;
  return paths.slice(0, count).filter((_, index) => index !== 1 || phase < 0.34 || phase > 0.37);
}
