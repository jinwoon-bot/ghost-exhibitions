# 〈빈자리의 혼례〉 캐릭터 애니메이션 검토

`animation_review.html`을 Chrome 또는 Edge에서 직접 엽니다. 네트워크 연결 없이 동작하며 `motion` 폴더를 HTML 파일과 같은 곳에 둡니다. 검토 중 카메라 권한은 필요 없습니다.

- **관객 착석**을 누르면 몽달은 2초 뒤에, 손각시는 약 2.3초 뒤에 나타납니다. 두 인물은 얼굴을 공개하고 잠깐 정면을 유지한 뒤 가운데 의자 쪽으로 응시하고 기울입니다.
- **관객 이탈**은 화면에 보이던 프레임을 그대로 유지하며 페이드합니다. 이탈을 누르기 전까지 호흡을 반복합니다.
- **미리보기**에서 몽달과 손각시를 개별로 확인할 수 있습니다. 세로 화면 가운데에 인물의 전신을 배치합니다. **합성**은 두 인물 사이를 비워 둡니다.
- **이전 프레임**, **다음 프레임**, 타임라인과 속도 메뉴로 전환을 확인합니다. **투사만 전체 화면**에서 조작은 보이지 않습니다.

## 로컬 재생성

재생성은 편집 환경에서만 수행합니다. Python 3, NumPy, OpenCV, FFmpeg, Node.js가 필요합니다. 작업자는 `--input` 폴더에 `mongdal_covered.png`, `mongdal_front.png`, `mongdal_lean.png`, `songaksi_covered.png`, `songaksi_front.png`, `songaksi_down.png`, `songaksi_lean.png`, `mongdal_head_extra.mp4`와 `published/video_final/{mongdal,songaksi}_reveal.mp4`를 둡니다. 이 파일들의 원본 대응은 함께 제공한 `source_analysis.md`에 기록했습니다.

```powershell
python tools/build-empty-seat-animation.py --ffmpeg ffmpeg --input source --output render/motion
python tools/build-empty-seat-animation.py --ffmpeg ffmpeg --input source --output render/motion --hold-only
python tools/render-empty-seat-previews.py --ffmpeg ffmpeg --motion render/motion --review-sequence site/works/wedding/empty-seat/animation-review/review-sequence.js --output render/previews
node --test tools/check-empty-seat-animation.mjs tools/check-empty-wedding-seat.mjs
```

ZIP 내부에서는 세 번째 명령의 `--review-sequence`에 루트의 `review-sequence.js`를 지정합니다. 브라우저로 검토할 때는 재생성된 `motion` 폴더를 검토 화면 옆에 둡니다. 소스 생성 명령은 브라우저나 기존 작품의 카메라 감지에 영향을 주지 않습니다.
