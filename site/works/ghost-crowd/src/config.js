export const CONFIG = Object.freeze({
  tracking: {
    analysisWidth: 160,
    analysisHeight: 90,
    analysisFps: 15,
    pixelDifference: 24,
    presenceRatio: 0.018,
    backgroundLearnRate: 0.012,
    foregroundLearnRate: 0.0002,
    confidenceRise: 0.22,
    confidenceFall: 0.045,
    movementSmoothing: 0.18,
    mirrorCamera: true,
  },
  behavior: {
    detectionMs: 800,
    gatherAfterStillMs: 1800,
    stillMovementThreshold: 0.012,
    departureHoldMs: 5600,
    fadeOutMs: 4400,
    followSmoothing: 0.065,
  },
  visual: {
    // "final-video" projects the white-wall clips. Other modes use the earlier dark wall.
    mode: "final-video",
    renderScaleMax: 1.5,
    baseBrightness: 0.72,
    grainOpacity: 0.13,
    breatheAmount: 0.018,
    wallColor: "#e8effb",
  },
  cinematicStills: {
    detected: "./assets/stills/detected.png",
    following: "./assets/stills/following.png",
    gathering: "./assets/stills/gathering.png",
    departing: "./assets/stills/following.png",
  },
  finalVideo: {
    following: {
      src: "./assets/final/following-cycle.mp4",
      poster: "./assets/final/wave-right.png",
      loop: true,
      // The three cut points in the 24 fps continuous clip.
      cues: { turnLeft: 110 / 24, left: 164 / 24, turnRight: 237 / 24 },
    },
    gathering: { src: "./assets/final/gathering.mp4", poster: "./assets/final/gathering.png", holdAt: 5.6 },
    departing: { src: "./assets/final/departing.mp4", poster: "./assets/final/departing.png" },
  },
});
