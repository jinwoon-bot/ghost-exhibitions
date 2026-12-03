import { sourceX } from "../dokkaebi/lib/eye-composite.mjs?v=scene-polish";

const eyes = [
  { x:753, y:434, path:'M703 416 C725 408 765 411 797 435 L808 455 C784 462 734 458 715 444 Z' },
  { x:933, y:434, path:'M884 448 C903 417 949 410 982 414 C983 434 965 448 939 455 C921 458 897 459 884 461 Z' },
];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const quarterPixel = value => Math.round(value * 4) / 4;
const taper = value => value * value * (3 - 2 * value);

function prepareEye(ctx, {x, y, path}) {
  const width = 116, height = 60;
  const left = x - width / 2, top = y - height / 2;
  const original = ctx.getImageData(left, top, width, height);
  const warped = ctx.createImageData(width, height);
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = width;
  maskCanvas.height = height;
  const maskContext = maskCanvas.getContext('2d');
  maskContext.translate(-left, -top);
  maskContext.fill(new Path2D(path));
  const mask = maskContext.getImageData(0, 0, width, height).data;
  const bounds = (count, steps, stride, offset) => Array.from({length:count}, (_, index) => {
    let first = 0, last = steps - 1;
    const alpha = i => mask[(index * offset + i * stride) * 4 + 3];
    while (first < last && alpha(first) < 128) first++;
    while (last > first && alpha(last) < 128) last--;
    return [first, last];
  });
  const rows = bounds(height, width, 1, width);
  const columns = bounds(width, height, width, 1);
  const cx = x - left, cy = y - top;

  // Warp the original eye within its aperture so the aperture edge and the carved lids stay fixed.
  return (dx, dy) => {
    if (dx === 0 && dy === 0) {
      ctx.putImageData(original, left, top);
      return;
    }
    const texture = original.data;
    const pixels = warped.data;
    pixels.set(texture);
    for (let row = 0; row < height; row++) {
      const [first, last] = rows[row];
      const irisWidth = Math.sqrt(Math.max(4, 18 ** 2 - (row - cy) ** 2));
      const hWeight = clamp((27 - Math.abs(row - cy)) / 9, 0, 1);
      for (let col = first + 1; col < last; col++) {
        const at = (row * width + col) * 4;
        if (mask[at + 3] < 128) continue;
        const [originalUpper, originalLower] = columns[col];
        const edge = Math.min(row - originalUpper, originalLower - row);
        const softness = taper(clamp(edge / 5, 0, 1));
        const sx = sourceX(col, first, last, cx, irisWidth, dx * hWeight * softness);
        const fromColumn = Math.round(sx);
        const [upper, lower] = columns[fromColumn];
        const irisHeight = Math.sqrt(Math.max(4, 14 ** 2 - (sx - cx) ** 2));
        const vWeight = clamp((25 - Math.abs(sx - cx)) / 8, 0, 1);
        const sy = row > upper && row < lower
          ? sourceX(row, upper, lower, cy, irisHeight, dy * vWeight * softness) : row;
        const a = Math.floor(sx), b = Math.ceil(sx);
        const u = Math.floor(sy), v = Math.ceil(sy);
        const fx = sx - a, fy = sy - u;
        for (let channel = 0; channel < 3; channel++) {
          const i = (u * width + a) * 4 + channel;
          const j = (v * width + a) * 4 + channel;
          const step = (b - a) * 4;
          const upperColor = texture[i] * (1 - fx) + texture[i + step] * fx;
          const lowerColor = texture[j] * (1 - fx) + texture[j + step] * fx;
          pixels[at + channel] = upperColor * (1 - fy) + lowerColor * fy;
        }
      }
    }
    ctx.putImageData(warped, left, top);
  };
}

export async function prepareGwan(stage, original) {
  await original.decode();
  const w = original.naturalWidth, h = original.naturalHeight;
  if (w !== 1672 || h !== 941) throw Error('고관대면 정면 이미지 크기를 확인하세요.');

  const canvas = document.createElement('canvas');
  canvas.className = 'gwan-motion';
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha:false });
  ctx.drawImage(original, 0, 0);
  const drawEyes = eyes.map(eye => prepareEye(ctx, eye));
  const atlases = {};
  for (const side of ['left', 'right']) {
    const frames = new Image();
    frames.src = new URL('./assets/gwan-flow-' + side + '.webp', import.meta.url);
    frames.decode().then(() => { atlases[side] = frames; }).catch(() => {});
  }
  stage.replaceChildren(canvas);

  // The right-hand take starts with a slight left turn. Its fifth frame matches the frontal still.
  const firstFrame = { left:0, right:4 };
  let lastPose = 'front';
  let previousGaze = '';
  const draw = (yaw, shift, rise, offsets) => {
    const side = yaw < 0 ? 'left' : 'right';
    const atlas = atlases[side];
    const frame = firstFrame[side] + Math.round(clamp(Math.abs(yaw), 0, 1) * (23 - firstFrame[side]));
    const turning = atlas && frame > firstFrame[side];
    const pose = turning ? side + frame : 'front';
    if (pose !== lastPose) {
      if (turning) {
        ctx.drawImage(atlas, (frame % 4) * 768, Math.floor(frame / 4) * 432, 768, 432, 0, 0, w, h);
      } else {
        ctx.drawImage(original, 0, 0);
      }
      lastPose = pose;
      previousGaze = '';
      stage.dataset.pose = turning ? side : 'front';
    }
    if (turning) return;

    const x = quarterPixel(clamp(shift, -19, 19)), y = quarterPixel(clamp(rise, -5, 5));
    const gaze = [x, y, ...offsets].join(',');
    if (gaze === previousGaze) return;
    previousGaze = gaze;
    drawEyes.forEach((render, index) => {
      render(clamp(x + offsets[index * 2], -22, 22), clamp(y + offsets[index * 2 + 1], -6, 6));
    });
  };
  stage.dataset.pose = 'front';
  draw.hasMotion = () => Boolean(atlases.left && atlases.right);
  return draw;
}
