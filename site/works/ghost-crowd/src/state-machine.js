const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export class ExperienceState {
  constructor(config) {
    this.config = config;
    this.scene = "idle";
    this.targetX = 0.5;
    this.directionX = 0.5;
    this.direction = "right";
    this.visibleX = 0.5;
    this.presenceMs = 0;
    this.absenceMs = 10000;
    this.stillMs = 0;
    this.intensity = 0;
    this.gather = 0;
  }

  update(tracking, deltaMs) {
    const behavior = this.config;
    const present = Boolean(tracking.present);
    this.targetX = present ? tracking.x : this.targetX;
    const frameFactor = 1 - Math.pow(1 - behavior.followSmoothing, deltaMs / (1000 / 60));
    this.visibleX += (this.targetX - this.visibleX) * frameFactor;

    if (present) {
      if (!this.presenceMs) this.directionX = this.targetX;
      const horizontalStep = this.targetX - this.directionX;
      const crossedWallStep = Math.abs(horizontalStep) >= 0.025;
      if (crossedWallStep) {
        this.direction = horizontalStep < 0 ? "left" : "right";
        this.directionX = this.targetX;
      }
      this.presenceMs += deltaMs;
      this.absenceMs = 0;
      this.intensity = clamp(this.intensity + deltaMs / 1200);
      if (!crossedWallStep && tracking.movement < behavior.stillMovementThreshold) {
        this.stillMs = Math.min(this.stillMs + deltaMs, behavior.gatherAfterStillMs + 1800);
      } else {
        this.stillMs = 0;
      }
      this.gather = clamp((this.stillMs - behavior.gatherAfterStillMs) / 1800);
      if (this.gather > 0.02) this.scene = "gathering";
      else if (this.presenceMs < behavior.detectionMs) this.scene = "detected";
      else this.scene = "following";
    } else {
      this.absenceMs += deltaMs;
      this.presenceMs = 0;
      this.stillMs = 0;
      this.gather = Math.max(0, this.gather - deltaMs / 800);
      if (this.absenceMs < behavior.departureHoldMs + behavior.fadeOutMs && this.intensity > 0.01) {
        this.scene = "departing";
        if (this.absenceMs > behavior.departureHoldMs) this.intensity = clamp(this.intensity - deltaMs / behavior.fadeOutMs);
      } else {
        this.scene = "idle";
        this.intensity = 0;
      }
    }

    return this.snapshot();
  }

  snapshot() {
    return {
      scene: this.scene,
      direction: this.direction,
      x: this.visibleX,
      intensity: this.intensity,
      gather: this.gather,
      stillMs: this.stillMs,
      presenceMs: this.presenceMs,
      absenceMs: this.absenceMs,
    };
  }
}
