const TAU = Math.PI * 2;
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export class ProceduralWall {
  constructor() {
    this.noise = document.createElement("canvas");
    this.noise.width = 320;
    this.noise.height = 180;
    const nctx = this.noise.getContext("2d");
    const image = nctx.createImageData(this.noise.width, this.noise.height);
    for (let i = 0; i < image.data.length; i += 4) {
      const value = Math.random() * 255;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
    nctx.putImageData(image, 0, 0);
  }

  render(ctx, width, height, state, now, visual, includeForms = true) {
    this.drawFabric(ctx, width, height, now, visual);
    if (!includeForms) return;
    const strength = state.intensity * (state.scene === "departing" ? 0.72 : 1);
    if (strength <= 0.003) return;

    const centerX = state.x * width;
    const centerY = height * (0.52 + Math.sin(now * 0.00023) * 0.012);
    const gather = state.gather;
    const faceCount = state.scene === "detected" ? 0 : 1 + Math.floor(gather * 4);
    const handCount = 1 + Math.floor(strength * 2 + gather * 7);

    this.drawMembraneTension(ctx, centerX, centerY, width, height, strength, gather, now);
    for (let i = 0; i < faceCount; i += 1) {
      const ring = i === 0 ? 0 : 0.9 + i * 0.17;
      const angle = i * 2.28 + now * 0.000035 * (i % 2 ? -1 : 1);
      const spread = Math.min(width, height) * 0.12 * gather * ring;
      const x = centerX + Math.cos(angle) * spread;
      const y = centerY + Math.sin(angle) * spread * 0.72;
      const scale = (i === 0 ? 1.05 : 0.5 + (i % 2) * 0.13) * (0.74 + strength * 0.45);
      this.drawFace(ctx, x, y, Math.min(width, height) * 0.18 * scale, strength, now + i * 1300);
    }
    for (let i = 0; i < handCount; i += 1) {
      const angle = i * 2.399 + 0.8;
      const radius = Math.min(width, height) * (0.11 + (i % 3) * 0.045) * (0.75 + gather);
      const x = centerX + Math.cos(angle) * radius;
      const y = centerY + Math.sin(angle) * radius * 0.72;
      const scale = Math.min(width, height) * (0.062 + (i % 2) * 0.014) * (0.8 + strength * 0.3);
      this.drawHand(ctx, x, y, scale, angle + Math.PI / 2, strength * (0.76 + (i % 3) * 0.1), now + i * 480);
    }
  }

  drawFabric(ctx, width, height, now, visual) {
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#050505");
    gradient.addColorStop(0.48, "#0a0a0a");
    gradient.addColorStop(1, "#020202");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    const breathe = (Math.sin(now * 0.00072) * 0.5 + 0.5) * visual.breatheAmount;
    const glow = ctx.createRadialGradient(width * 0.5, height * 0.46, 0, width * 0.5, height * 0.46, width * 0.62);
    glow.addColorStop(0, `rgba(42, 42, 42, ${0.12 + breathe})`);
    glow.addColorStop(0.5, "rgba(14, 14, 14, .05)");
    glow.addColorStop(1, "rgba(0, 0, 0, .45)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.globalAlpha = visual.grainOpacity;
    ctx.globalCompositeOperation = "soft-light";
    const driftX = (now * 0.008) % this.noise.width;
    ctx.translate(-driftX, 0);
    for (let x = 0; x < width + this.noise.width * 2; x += this.noise.width) {
      for (let y = 0; y < height; y += this.noise.height) ctx.drawImage(this.noise, x, y);
    }
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.strokeStyle = "#606060";
    ctx.lineWidth = 0.7;
    for (let y = 0; y < height; y += 6) {
      ctx.beginPath();
      ctx.moveTo(0, y + Math.sin(now * 0.0003 + y * 0.04));
      ctx.lineTo(width, y + Math.cos(now * 0.00025 + y * 0.03));
      ctx.stroke();
    }
    ctx.restore();
  }

  drawMembraneTension(ctx, x, y, width, height, strength, gather, now) {
    ctx.save();
    ctx.translate(x, y);
    const maxRadius = Math.min(width, height) * (0.24 + gather * 0.18);
    for (let ring = 0; ring < 7; ring += 1) {
      const t = ring / 6;
      ctx.beginPath();
      for (let p = 0; p <= 48; p += 1) {
        const angle = p / 48 * TAU;
        const wobble = 1 + Math.sin(angle * 3 + now * 0.0007 + ring) * 0.025;
        const rx = maxRadius * t * 1.7 * wobble;
        const ry = maxRadius * t * 0.82 * wobble;
        const px = Math.cos(angle) * rx;
        const py = Math.sin(angle) * ry;
        if (p === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(105,105,105,${(1 - t) * 0.045 * strength})`;
      ctx.lineWidth = 1 + (1 - t) * 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawFace(ctx, x, y, size, strength, now) {
    const pulse = 1 + Math.sin(now * 0.0018) * 0.018;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(pulse, 1 / pulse);

    const halo = ctx.createRadialGradient(-size * 0.16, -size * 0.22, size * 0.02, 0, 0, size * 0.95);
    halo.addColorStop(0, `rgba(146,146,141,${0.36 * strength})`);
    halo.addColorStop(0.46, `rgba(72,72,69,${0.30 * strength})`);
    halo.addColorStop(0.76, `rgba(17,17,17,${0.18 * strength})`);
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.ellipse(0, 0, size * 0.64, size, -0.04, 0, TAU);
    ctx.fill();

    this.shadowEllipse(ctx, -size * 0.23, -size * 0.17, size * 0.16, size * 0.085, strength * 0.75);
    this.shadowEllipse(ctx, size * 0.23, -size * 0.17, size * 0.16, size * 0.085, strength * 0.75);
    this.shadowEllipse(ctx, 0, size * 0.47, size * 0.19, size * (0.12 + strength * 0.07), strength * 0.92);

    const ridge = ctx.createLinearGradient(-size * 0.12, 0, size * 0.12, 0);
    ridge.addColorStop(0, "rgba(0,0,0,.08)");
    ridge.addColorStop(0.52, `rgba(190,190,184,${0.28 * strength})`);
    ridge.addColorStop(1, "rgba(0,0,0,.24)");
    ctx.fillStyle = ridge;
    ctx.beginPath();
    ctx.moveTo(-size * 0.1, -size * 0.2);
    ctx.quadraticCurveTo(-size * 0.02, size * 0.2, -size * 0.16, size * 0.28);
    ctx.quadraticCurveTo(0, size * 0.35, size * 0.15, size * 0.27);
    ctx.quadraticCurveTo(size * 0.03, size * 0.1, size * 0.1, -size * 0.2);
    ctx.fill();

    ctx.strokeStyle = `rgba(170,170,164,${0.14 * strength})`;
    ctx.lineWidth = Math.max(1, size * 0.01);
    ctx.beginPath();
    ctx.ellipse(0, 0, size * 0.63, size, -0.04, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  shadowEllipse(ctx, x, y, rx, ry, alpha) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, Math.max(rx, ry));
    gradient.addColorStop(0, `rgba(0,0,0,${clamp(alpha)})`);
    gradient.addColorStop(0.54, `rgba(0,0,0,${clamp(alpha * 0.7)})`);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }

  drawHand(ctx, x, y, size, rotation, strength, now) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation + Math.sin(now * 0.0011) * 0.055);
    const handGradient = ctx.createRadialGradient(-size * 0.25, -size * 0.2, size * 0.05, 0, 0, size * 1.2);
    handGradient.addColorStop(0, `rgba(148,148,143,${0.34 * strength})`);
    handGradient.addColorStop(0.52, `rgba(65,65,62,${0.28 * strength})`);
    handGradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = handGradient;
    ctx.beginPath();
    ctx.ellipse(0, size * 0.15, size * 0.58, size * 0.72, 0, 0, TAU);
    ctx.fill();

    const fingerData = [
      [-0.43, -0.73, 0.18, 0.72, -0.16],
      [-0.2, -0.93, 0.18, 0.91, -0.07],
      [0.05, -1.02, 0.18, 0.98, 0.02],
      [0.29, -0.88, 0.17, 0.82, 0.10],
      [0.52, -0.58, 0.16, 0.62, 0.26],
    ];
    for (const [fx, fy, fw, fh, angle] of fingerData) {
      ctx.save();
      ctx.translate(fx * size, fy * size);
      ctx.rotate(angle);
      ctx.fillStyle = handGradient;
      ctx.beginPath();
      ctx.roundRect(-fw * size / 2, 0, fw * size, fh * size, fw * size / 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.strokeStyle = `rgba(190,190,184,${0.13 * strength})`;
    ctx.lineWidth = Math.max(1, size * 0.018);
    ctx.beginPath();
    ctx.ellipse(0, size * 0.12, size * 0.54, size * 0.68, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }
}
