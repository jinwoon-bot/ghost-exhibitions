export const config = {
  image: './ghost.jpg',
  x: 0.50, y: 0.36, width: 0.24, height: 0.32,
  feather: 0.11, inset: 0.045, tone: 0.78, saturation: 0.40,
  exposure: 0, formation: 12, fade: 2.8, delay: 0, proximity: 0.13
};

export const controls = [
  ['x', '얼굴 중심 X', .1, .9, .005], ['y', '얼굴 중심 Y', .1, .9, .005],
  ['width', '얼굴 너비', .08, .6, .005], ['height', '얼굴 높이', .08, .6, .005],
  ['feather', '경계 부드러움', .025, .3, .005], ['inset', '얼굴 윤곽 안쪽 여백', 0, .15, .005],
  ['tone', '캐릭터 색상 혼합', 0, 1, .02], ['saturation', '얼굴 채도', 0, 1, .02],
  ['exposure', '얼굴 밝기', -50, 50, 1],
  ['formation', '형성 시간 (초)', 10, 15, .1], ['fade', '소멸 시간 (초)', .5, 6, .1],
  ['delay', '영상 지연 (초)', 0, 3, .1], ['proximity', '접근 감지 크기', .05, .4, .01]
];
