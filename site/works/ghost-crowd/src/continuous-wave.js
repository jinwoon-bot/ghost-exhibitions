const vertex = `
attribute vec2 point;
varying vec2 uv;
void main() {
  uv = vec2(point.x * 0.5 + 0.5, 0.5 - point.y * 0.5);
  gl_Position = vec4(point, 0.0, 1.0);
}`;

const fragment = `
precision mediump float;
varying vec2 uv;
uniform sampler2D plate;
uniform vec4 flow;
uniform vec4 rhythm;
void main() {
  float side = uv.x - 0.5;
  float edge = sin(uv.x * 3.141593) * sin(uv.y * 3.141593);
  float phase = flow.x - side * flow.y * 0.8;
  float curl = sin(6.283185 * (phase + uv.y * 0.68));
  float ripple = sin(rhythm.x * 2.1 + uv.x * 7.0 + uv.y * 6.5 + rhythm.y);
  float shear = edge * flow.z * (0.031 * curl + 0.010 * ripple);
  float lift = edge * flow.z * (cos(6.283185 * (phase + uv.y * 0.29)) * 0.014 + ripple * 0.006);
  vec4 pixel = texture2D(plate, uv + vec2(shear, lift));
  float crest = cos(6.283185 * phase);
  float local = sin(6.283185 * (phase * 2.0 + side * 0.87) + rhythm.y);
  float pressure = 0.65 + crest * (0.12 + flow.w * 0.19) + 0.15 * local + rhythm.z;
  pixel.a *= clamp(pressure * (1.0 + side * flow.y * 0.34), 0.0, 1.0);
  gl_FragColor = pixel;
}`;

export class ContinuousWave {
  constructor() {
    this.canvas = Object.assign(document.createElement("canvas"), { width: 512, height: 288 });
    const gl = this.canvas.getContext("webgl", {
      alpha: true, premultipliedAlpha: false, antialias: false, preserveDrawingBuffer: true,
    });
    if (!gl) return;
    this.gl = gl;
    try {
      this.program = gl.createProgram();
      for (const [source, type] of [[vertex, gl.VERTEX_SHADER], [fragment, gl.FRAGMENT_SHADER]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        gl.attachShader(this.program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(this.program);
      if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(this.program));
      gl.useProgram(this.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const point = gl.getAttribLocation(this.program, "point");
      gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(point);
      this.flow = gl.getUniformLocation(this.program, "flow");
      this.rhythm = gl.getUniformLocation(this.program, "rhythm");
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } catch {
      this.gl = null;
    }
  }

  render(source, track, amp, speed, time, gathering) {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return null;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.uniform4f(this.flow, track.phase, track.flow, amp, speed);
    gl.uniform4f(this.rhythm, time % 600, track.id * 2.37, gathering, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}
