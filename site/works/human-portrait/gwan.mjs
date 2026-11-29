export async function prepareGwan(stage, original) {
  const blank = new Image();
  blank.src = new URL('./assets/gwan_blank_eyes.png', import.meta.url);
  const response = await fetch(new URL('./assets/pupils.svg', import.meta.url));
  if (!response.ok) throw Error('고관대면 동공 파일을 열 수 없습니다.');
  const design = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
  await Promise.all([original.decode(), blank.decode()]);
  const w = original.naturalWidth, h = original.naturalHeight;
  if (w !== 1672 || h !== 941 || blank.naturalWidth !== w || blank.naturalHeight !== h) throw Error('고관대면 이미지 크기를 확인하세요.');
  const base = document.createElement('canvas');
  base.width = w; base.height = h;
  const ctx = base.getContext('2d');
  ctx.drawImage(original, 0, 0);
  const patch = document.createElement('canvas');
  patch.width = patch.height = 28;
  const pc = patch.getContext('2d');
  const ns = 'http://www.w3.org/2000/svg';
  const element = name => document.createElementNS(ns, name);
  const svg = element('svg');
  svg.setAttribute('viewBox', '0 0 1672 941');
  const apertures = [
    'M710 404 C716 382 733 377 749 378 C769 378 789 395 794 418 C769 422 730 427 713 414 Z',
    'M882 417 C889 393 906 378 925 377 C945 377 963 389 969 405 C965 425 925 425 882 417 Z',
  ];
  const groups = Array.from(design.querySelectorAll('g')).map((source, i) => {
    const first = source.querySelector('circle');
    const x = +first.getAttribute('cx'), y = +first.getAttribute('cy');
    pc.clearRect(0, 0, 28, 28);
    pc.globalCompositeOperation = 'source-over';
    pc.drawImage(blank, x - 14, y - 14, 28, 28, 0, 0, 28, 28);
    const gradient = pc.createRadialGradient(14, 14, 6, 14, 14, 12);
    gradient.addColorStop(0, 'black'); gradient.addColorStop(1, 'transparent');
    pc.globalCompositeOperation = 'destination-in';
    pc.fillStyle = gradient; pc.fillRect(0, 0, 28, 28);
    ctx.drawImage(patch, x - 14, y - 14);
    const clip = element('clipPath'), aperture = element('path'), fixed = element('g'), moving = element('g');
    clip.id = 'gwan-eye-' + i; aperture.setAttribute('d', apertures[i]); clip.append(aperture);
    fixed.setAttribute('clip-path', 'url(#' + clip.id + ')');
    for (const ring of source.querySelectorAll('circle')) {
      const pupil = element('circle');
      for (const attr of ['cx', 'cy', 'r', 'fill', 'opacity']) if (ring.hasAttribute(attr)) pupil.setAttribute(attr, ring.getAttribute(attr));
      moving.append(pupil);
    }
    fixed.append(moving); svg.append(clip, fixed);
    return moving;
  });
  stage.replaceChildren(base, svg);
  return shift => groups.forEach(group => group.setAttribute('transform', 'translate(' + shift.toFixed(3) + ' 0)'));
}
