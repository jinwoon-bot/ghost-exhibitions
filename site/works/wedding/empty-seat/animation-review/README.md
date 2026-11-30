# 〈빈자리의 혼례〉 캐릭터 애니메이션 검토

`animation_review.html`을 Chrome 또는 Edge에서 직접 엽니다. 네트워크 연결 없이 동작하며 `motion` 폴더를 HTML 파일과 같은 곳에 둡니다. 검토 중 카메라 권한은 필요 없습니다.

- **관객 착석**을 누르면 몽달은 2초 뒤에, 손각시는 약 2.3초 뒤에 나타납니다. 두 인물은 얼굴을 공개하고 가운데 의자 쪽으로 기울인 뒤, 그 자세에서 관객을 한 번 더 살핍니다.
- 두 번째 응시 이후에는 어깨와 소매에만 미세한 호흡 움직임이 이어집니다. **관객 이탈**을 누르면 그 순간의 자세에서 페이드합니다.
- **미리보기**에서 몽달과 손각시를 개별로 확인할 수 있습니다. 세로 화면 가운데에 인물의 전신을 배치합니다. **합성**은 두 인물 사이를 비워 둡니다.
- **이전 프레임**, **다음 프레임**, 타임라인과 속도 메뉴로 전환을 확인합니다. **투사만 전체 화면**에서 조작은 보이지 않습니다.

## 로컬 재생성

재생성은 편집 환경에서만 수행합니다. Python 3, NumPy, OpenCV, FFmpeg, Node.js가 필요합니다. `--input` 아래에 `mongdal_front.png`, `songaksi_front.png`, `mongdal_head_extra.mp4`, `published/video_final/{mongdal,songaksi}_reveal.mp4`, `published/video_final/songaksi_lean.mp4`를 둡니다. 얼굴을 가린 등장 프레임은 각각의 공개 영상에서 가져옵니다. 두 정면 PNG는 위치 정렬 기준으로 쓰고 상체는 실제 영상의 움직임을 사용합니다.

```powershell
python tools/build-empty-seat-animation.py --ffmpeg ffmpeg --input source --output render/motion
python tools/build-empty-seat-animation.py --ffmpeg ffmpeg --input source --output render/motion --hold-only
python tools/render-empty-seat-previews.py --ffmpeg ffmpeg --motion render/motion --review-sequence site/works/wedding/empty-seat/animation-review/review-sequence.js --output render/previews
node --test tools/check-empty-seat-animation.mjs tools/check-empty-wedding-seat.mjs
```

ZIP 내부에서는 세 번째 명령의 `--review-sequence`에 루트의 `review-sequence.js`를 지정합니다. 브라우저로 검토할 때는 재생성된 `motion` 폴더를 검토 화면 옆에 둡니다. 소스 생성 명령은 브라우저나 기존 작품의 카메라 감지에 영향을 주지 않습니다.

MP4 미리보기는 인접 프레임 사이의 움직임을 보간해 60fps로 만듭니다. 합성 영상만 출력할 때는 미리보기 명령에 `--combined-only`를 붙입니다.

전시용 영상으로 만들 때는 미리보기 명령에 `--projection-clips`를 붙입니다. 생성된 MP4 10편은 작품의 `assets/final-motion`에, 함께 생성된 `media.json`은 작품 폴더에 둡니다. 동작 사이에 쓰는 정지 프레임은 `animation-review/motion`의 PNG를 사용합니다.
