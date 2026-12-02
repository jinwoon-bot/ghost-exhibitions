const eyes = [
  { x:752, y:433, path:'M703 416 C725 408 765 411 797 435 L808 455 C784 462 734 458 715 444 Z' },
  { x:933, y:433, path:'M884 448 C903 417 949 410 982 414 C983 434 965 448 939 455 C921 458 897 459 884 461 Z' },
];

export async function prepareGwan(stage, original) {
  await original.decode();
  const w = original.naturalWidth, h = original.naturalHeight;
  if (w !== 1672 || h !== 941) throw Error('고관대면 정면 이미지 크기를 확인하세요.');
  const base = document.createElement('canvas');
  base.width = w; base.height = h;
  const ctx = base.getContext('2d');
  ctx.drawImage(original, 0, 0);
  const ns = 'http://www.w3.org/2000/svg';
  const element = name => document.createElementNS(ns, name);
  const svg = element('svg');
  svg.setAttribute('viewBox', '0 0 1672 941');
  const groups = eyes.map(({x,y,path}, i) => {
    // Replace the old pupil with neighboring sclera values inside the eye opening.
    const aperture = new Path2D(path);
    const patch = ctx.getImageData(x-28,y-24,56,48);
    const source = new Uint8ClampedArray(patch.data);
    for (let row=0; row<48; row++) {
      for (let col=0; col<56; col++) {
        const distance = Math.hypot(col-28,(row-24)*1.06);
        if (distance >= 23 || !ctx.isPointInPath(aperture,x-28+col,y-24+row)) continue;
        const mix = Math.min(1,(23-distance)/5), across = col/55;
        for (let channel=0; channel<3; channel++) {
          const px=(row*56+col)*4+channel;
          const left=source[row*56*4+channel], right=source[(row*56+55)*4+channel];
          patch.data[px] = source[px]*(1-mix)+(left*(1-across)+right*across)*mix;
        }
      }
    }
    ctx.putImageData(patch,x-28,y-24);
    const clip=element('clipPath'), mask=element('path'), fixed=element('g'), moving=element('g');
    clip.id='gwan-eye-'+i;
    mask.setAttribute('d',path); clip.append(mask);
    fixed.setAttribute('clip-path','url(#'+clip.id+')');
    for (const [radius,color] of [[17.5,'#28241b'],[14.4,'#100f0b']]) {
      const ring=element('circle');
      ring.setAttribute('cx',x); ring.setAttribute('cy',y); ring.setAttribute('r',radius);
      ring.setAttribute('fill',color); moving.append(ring);
    }
    fixed.append(moving); svg.append(clip,fixed); return moving;
  });
  const motion = document.createElement('canvas');
  motion.className = 'gwan-motion';
  motion.width = w; motion.height = h;
  const mc = motion.getContext('2d');
  const atlases = {};
  for (const side of ['left', 'right']) {
    const frames = new Image();
    frames.src = new URL('./assets/gwan-flow-' + side + '.webp', import.meta.url);
    frames.decode().then(() => { atlases[side] = frames; }).catch(() => {});
  }
  stage.replaceChildren(base, svg, motion);
  let lastFrame = '';
  const draw = (shift, rise = 0, offsets = [0,0,0,0]) => groups.forEach((group, i) => {
    const x = shift + offsets[i*2], y = rise + offsets[i*2+1];
    group.setAttribute('transform', 'translate(' + x.toFixed(3) + ' ' + y.toFixed(3) + ')');
  });
  draw.pose = yaw => {
    const side = yaw < 0 ? 'left' : 'right';
    const atlas = atlases[side], magnitude = Math.abs(yaw);
    const alpha = Math.min(1, magnitude / .15);
    motion.style.opacity = atlas ? alpha : 0;
    if (!atlas || alpha < .01) return;
    const frame = Math.min(23, Math.round(magnitude * 23));
    const key = side + frame;
    if (key === lastFrame) return;
    lastFrame = key;
    mc.drawImage(atlas, (frame % 4) * 768, Math.floor(frame / 4) * 432, 768, 432, 0, 0, w, h);
  };
  draw.hasMotion = () => Boolean(atlases.left && atlases.right);
  return draw;
}
