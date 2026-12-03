const eyes = [
  { x:753, y:433, path:'M703 416 C725 408 765 411 797 435 L808 455 C784 462 734 458 715 444 Z' },
  { x:933, y:433, path:'M884 448 C903 417 949 410 982 414 C983 434 965 448 939 455 C921 458 897 459 884 461 Z' },
];
const turn = { width:512, height:408, columns:8, count:72, x:128, plateWidth:768, plateHeight:432 };

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smooth = value => { const t = clamp(value, 0, 1); return t * t * (3 - 2 * t); };
const quarterPixel = value => Math.round(value * 4) / 4;

function prepareEye(ctx, {x, y, path}) {
  const aperture = new Path2D(path);
  const size = 54, half = size / 2;
  const patch = ctx.getImageData(x - half, y - half, size, size);
  const sample = ctx.getImageData(x - 34, y - half, 69, size).data;

  // Restore the sclera behind the iris using the illumination of the same source row.
  for (let row = 0; row < size; row++) {
    const fy = y - half + row;
    const a = (row * 69 + 8) * 4;
    const b = (row * 69 + 60) * 4;
    for (let col = 0; col < size; col++) {
      const fx = x - half + col;
      const distance = Math.hypot(col - half, (row - half) * .96);
      if (distance >= 24 || !ctx.isPointInPath(aperture, fx, fy)) continue;
      const weight = 1 - smooth((distance - 19) / 5);
      const balance = (col - 1) / (size - 2);
      const at = (row * size + col) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const sclera = sample[a + channel] * (1 - balance) + sample[b + channel] * balance;
        patch.data[at + channel] += (sclera - patch.data[at + channel]) * weight;
      }
    }
  }

  return (dx, dy) => {
    ctx.putImageData(patch, x - half, y - half);
    ctx.save();
    ctx.clip(aperture);
    ctx.translate(x + dx, y + dy);
    ctx.scale(.96, 1);
    const iris = ctx.createRadialGradient(0, 0, 2, 0, 0, 20);
    iris.addColorStop(0, '#0b0c0a');
    iris.addColorStop(.67, '#0b0c0a');
    iris.addColorStop(.81, '#1e1c15');
    iris.addColorStop(.93, '#18160f');
    iris.addColorStop(1, '#18160f00');
    ctx.fillStyle = iris;
    ctx.beginPath();
    ctx.arc(0, 0, 20, 0, Math.PI * 2);
    ctx.fill();

    const reflection = ctx.createRadialGradient(-4.6, -9, 0, -4.6, -9, 4.6);
    reflection.addColorStop(0, '#9382673b');
    reflection.addColorStop(1, '#93826700');
    ctx.fillStyle = reflection;
    ctx.fillRect(-10, -14, 11, 11);
    ctx.restore();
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
  const scaleX = w / turn.plateWidth, scaleY = h / turn.plateHeight;
  const left = turn.x * scaleX, width = turn.width * scaleX;
  const height = turn.height * scaleY, edge = 34;
  const background = '#050505';
  const fades = [
    [left, 0, left + edge, 0, left, 0, edge, height],
    [left + width, 0, left + width - edge, 0, left + width - edge, 0, edge, height],
    [0, height, 0, height - edge, left, height - edge, width, edge],
  ].map(([x0, y0, x1, y1, ...rect]) => {
    const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
    gradient.addColorStop(0, background);
    gradient.addColorStop(1, background + '00');
    return {gradient, rect};
  });
  const atlases = {};
  for (const side of ['left', 'right']) {
    const frames = new Image();
    frames.src = new URL('./assets/gwan-turn-' + side + '.webp', import.meta.url);
    frames.decode().then(() => { atlases[side] = frames; }).catch(() => {});
  }
  stage.replaceChildren(canvas);

  let lastPose = 'front';
  let previousGaze = null;
  const draw = (yaw, shift, rise, offsets) => {
    const side = yaw < 0 ? 'left' : 'right';
    const atlas = atlases[side];
    const frame = Math.round(clamp(Math.abs(yaw), 0, 1) * (turn.count - 1));
    const turning = atlas && frame > 0;
    const pose = turning ? side + frame : 'front';
    if (pose !== lastPose) {
      if (turning) {
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, w, h);
        const sx = (frame % turn.columns) * turn.width;
        const sy = Math.floor(frame / turn.columns) * turn.height;
        ctx.drawImage(atlas, sx, sy, turn.width, turn.height,
          left, 0, width, height);
        for (const {gradient, rect} of fades) {
          ctx.fillStyle = gradient;
          ctx.fillRect(...rect);
        }
      } else {
        ctx.drawImage(original, 0, 0);
      }
      lastPose = pose;
      previousGaze = null;
      stage.dataset.pose = turning ? side : 'front';
    }
    if (turning) return;

    const targetX = quarterPixel(clamp(shift * .75, -14, 14));
    const targetY = quarterPixel(clamp(rise * .65, -3.5, 3.5));
    const gaze = [targetX, targetY, ...offsets].join(',');
    if (gaze === previousGaze) return;
    previousGaze = gaze;
    drawEyes.forEach((render, index) => {
      render(clamp(targetX + offsets[index * 2], -16, 16),
        clamp(targetY + offsets[index * 2 + 1], -5, 5));
    });
  };
  stage.dataset.pose = 'front';
  draw.hasMotion = () => Boolean(atlases.left && atlases.right);
  return draw;
}
