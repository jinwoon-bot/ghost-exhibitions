const outline = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
const size = 256;

export const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
export const smooth = value => { const t = clamp(value); return t * t * (3 - 2 * t); };
export function surface(side = size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  return canvas;
}

export function facePose(points, width, height) {
  const pixel = i => ({x: (1 - points[i].x) * width, y: points[i].y * height});
  const a = pixel(263), b = pixel(33);
  const roll = Math.atan2(b.y - a.y, b.x - a.x);
  const crown = pixel(10), chin = pixel(152);
  const jawA = pixel(454), jawB = pixel(234);
  const center = {x: (jawA.x + jawB.x) / 2, y: (crown.y + chin.y) / 2};
  const span = Math.hypot(jawA.x - jawB.x, jawA.y - jawB.y);
  const tall = Math.hypot(crown.x - chin.x, crown.y - chin.y);
  return {pixel, center, span, tall, roll};
}

const raw = surface();
const rawContext = raw.getContext('2d', {willReadFrequently: true});
const mask = surface();
const maskContext = mask.getContext('2d');
const sample = surface(32).getContext('2d', {willReadFrequently: true});

export function skinColor(image, settings) {
  if (!image?.naturalWidth) return [155, 151, 145];
  sample.clearRect(0, 0, 32, 32);
  sample.drawImage(image, 0, 0, 32, 32);
  const x = clamp(Math.floor(settings.x * 32), 1, 30);
  const y = clamp(Math.floor(settings.y * 32), 1, 30);
  const pixels = sample.getImageData(x-1, y-1, 3, 3).data;
  return [0, 1, 2].map(channel => {
    let total = 0;
    for (let i = channel; i < pixels.length; i += 4) total += pixels[i];
    return total / 9;
  });
}

export function clearScratch() {
  raw.width = size;
  mask.width = size;
}

export function composite(video, pose, previous, settings, skin, target) {
  const {center, span, tall, roll} = pose;
  const blend = (a, b) => a + (b - a) * .48;
  const stable = previous ? {
    x: blend(previous.x, center.x), y: blend(previous.y, center.y),
    scale: blend(previous.scale, 216 / Math.max(span, tall)), roll: blend(previous.roll, roll)
  } : {x: center.x, y: center.y, scale: 216 / Math.max(span, tall), roll};
  const {x, y, scale, roll: angle} = stable;
  rawContext.clearRect(0, 0, size, size);
  rawContext.save();
  rawContext.translate(size / 2, size / 2);
  rawContext.scale(scale, scale);
  rawContext.rotate(-angle);
  rawContext.translate(-x, -y);
  rawContext.translate(video.videoWidth, 0);
  rawContext.scale(-1, 1);
  rawContext.drawImage(video, 0, 0);
  rawContext.restore();

  function point(index, inset = 0) {
    const p = pose.pixel(index);
    const dx = (p.x - center.x) * (1 - inset) + center.x - x;
    const dy = (p.y - center.y) * (1 - inset) + center.y - y;
    return [128 + scale * (dx * Math.cos(angle) + dy * Math.sin(angle)),
      128 + scale * (dy * Math.cos(angle) - dx * Math.sin(angle))];
  }
  function path(inset) {
    const shape = new Path2D();
    outline.forEach((index, i) => {
      const p = point(index, inset);
      if (i) shape.lineTo(...p);
      else shape.moveTo(...p);
    });
    shape.closePath();
    return shape;
  }

  const frame = rawContext.getImageData(0, 0, size, size);
  const data = frame.data;
  const reference = [0, 0, 0];
  let count = 0;
  for (const index of [50, 280, 101, 330]) {
    const [px, py] = point(index);
    const cx = clamp(Math.round(px), 2, size-3);
    const cy = clamp(Math.round(py), 2, size-3);
    for (let row = cy-2; row <= cy+2; row++) {
      for (let col = cx-2; col <= cx+2; col++) {
        const offset = 4 * (row * size + col);
        if (!data[offset+3]) continue;
        for (let ch = 0; ch < 3; ch++) reference[ch] += data[offset+ch];
        count++;
      }
    }
  }
  const luma = (r, g, b) => .2126*r + .7152*g + .0722*b;
  const mean = reference.map(value => value / (count || 1));
  const refLuma = luma(...mean);
  const skinLuma = luma(...skin);
  const gain = 1 + (clamp(skinLuma / Math.max(24, refLuma), .48, 1.55) - 1) * settings.tone;
  const offset = mean.map((value, ch) => (skin[ch] - skinLuma - (value-refLuma)*settings.saturation) * settings.tone);
  for (let i = 0; i < data.length; i += 4) {
    const luminance = luma(data[i], data[i+1], data[i+2]);
    for (let ch = 0; ch < 3; ch++) {
      data[i+ch] = luminance*gain + (data[i+ch]-luminance)*settings.saturation + offset[ch] + settings.exposure;
    }
  }
  rawContext.putImageData(frame, 0, 0);

  // Blur inward, then clip to the tracked contour so background cannot bleed outward.
  const edge = path(settings.inset);
  maskContext.clearRect(0, 0, size, size);
  maskContext.save();
  maskContext.clip(edge);
  maskContext.filter = `blur(${settings.feather * 50}px)`;
  maskContext.fillStyle = '#fff';
  maskContext.fill(path(settings.inset + settings.feather * .52));
  maskContext.restore();

  const out = target.getContext('2d');
  out.clearRect(0, 0, size, size);
  out.drawImage(raw, 0, 0);
  out.globalCompositeOperation = 'destination-in';
  out.drawImage(mask, 0, 0);
  out.globalCompositeOperation = 'source-over';
  return stable;
}
