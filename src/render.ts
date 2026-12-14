// 左右の目の見え方を WebGL で描く。
// 出す側の点ごとに「手前から奥へ」光線をたどり、最初に当たる所を描く（手前の物が奥を隠す）。
// 当たった所が奥行きの崖（手前の物のふち）なら、そこは動いて見えるようになった「隠れていた所」なので、
// 手前の物を取り除いた背景の絵からもう一度たどって描く（引き伸ばしが出ない）。
import type { Prepared } from './depth';

const VS = `#version 300 es
in vec2 p; out vec2 vUv;
void main(){ vUv = vec2(p.x*0.5+0.5, 0.5-p.y*0.5); gl_Position = vec4(p,0.,1.); }`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D uColor, uDepth, uBg, uBgDepth;
uniform vec2 uA;      // 奥行き1あたりのずれ（uv）
uniform vec2 uB;      // 奥行きによらないずれ（uv）
uniform float uZoom;  // 端の外が見えないように少し拡大
uniform int uSteps;
uniform float uWall;
uniform int uAlpha;   // 1＝透明のある絵（透明度を残して出す）
uniform int uFront;   // 1＝手前の層（切り抜いた人物）を、背景の上に重ねて描く
in vec2 vUv; out vec4 o;
vec2 src(vec2 uv, float z){ return uv - uA*z - uB; }
float march(sampler2D dep, vec2 uv, out vec2 hit){
  float prev = 1.0;
  for (int i = 0; i <= 160; i++) {
    if (i > uSteps) break;
    float z = 1.0 - float(i)/float(uSteps);
    if (texture(dep, src(uv,z)).r >= z) {
      float lo = z, hi = prev;
      for (int k = 0; k < 7; k++) {
        float m = (lo+hi)*0.5;
        if (texture(dep, src(uv,m)).r >= m) lo = m; else hi = m;
      }
      hit = src(uv, lo);
      return lo;
    }
    prev = z;
  }
  hit = src(uv, 0.0);
  return 0.0;
}
void main(){
  vec2 uv = 0.5 + (vUv - 0.5) * uZoom;
  vec2 h;
  float z = march(uDepth, uv, h);
  if (uFront == 1) {
    // 手前の層：奥行きは人物の外まで途切れずに伸ばしてあるので崖が無い＝当たった所の色（透明度つき）をそのまま重ねる。
    // ふちの半透明もそのまま残す（硬い縁にしない）
    vec4 f = texture(uColor, h);
    if (h.x < 0.0 || h.x > 1.0 || h.y < 0.0 || h.y > 1.0) f = vec4(0.0);
    o = f;
    return;
  }
  float d = texture(uDepth, h).r;
  vec4 c;
  if (d - z > uWall) {
    vec2 hb;
    march(uBgDepth, uv, hb);
    // 隠れていた所：色は背景の絵から、透明度は「その場所の元の絵の透明度」（被写体の外なら透明のまま）
    float a = uAlpha == 1 ? texture(uColor, hb).a * step(0.06, texture(uBgDepth, hb).r) : 1.0;
    c = vec4(texture(uBg, hb).rgb * a, a);
    h = hb;
  } else {
    c = texture(uColor, h);
    if (uAlpha == 0) c.a = 1.0;
  }
  // 絵の外は透明（動いても被写体が枠で切れないよう、外側に透明の余白を持たせる）
  if (uAlpha == 1 && (h.x < 0.0 || h.x > 1.0 || h.y < 0.0 || h.y > 1.0)) c = vec4(0.0);
  // ふちに出る薄い半透明の帯（ふちの1点が引き伸ばされた物）を消す：半分以下の透明度は透明に、ほぼ不透明は不透明に
  if (uAlpha == 1) { float s = smoothstep(0.5, 0.95, c.a); c = vec4(c.rgb / max(c.a, 1e-4) * s, s); }
  o = c;
}`;

export type EyeShift = { ax: number; ay: number; bx: number; by: number }; // uv の単位

export type Layer = { tex: { color: WebGLTexture; depth: WebGLTexture; bg: WebGLTexture; bgDepth: WebGLTexture }; front?: { color: WebGLTexture; depth: WebGLTexture }; prep: Prepared };

export class Renderer {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private u: Record<string, WebGLUniformLocation | null> = {};

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, alpha: true, premultipliedAlpha: true }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('このブラウザでは WebGL2 が使えません');
    this.gl = gl;
    const sh = (type: number, srcText: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, srcText);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
    this.prog = p;
    gl.useProgram(p);
    for (const n of ['uColor', 'uDepth', 'uBg', 'uBgDepth', 'uA', 'uB', 'uZoom', 'uSteps', 'uWall', 'uAlpha', 'uFront']) this.u[n] = gl.getUniformLocation(p, n);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(this.u.uColor, 0);
    gl.uniform1i(this.u.uDepth, 1);
    gl.uniform1i(this.u.uBg, 2);
    gl.uniform1i(this.u.uBgDepth, 3);
    gl.uniform1f(this.u.uWall, 0.03);
  }

  private texture(fill: (gl: WebGL2RenderingContext) => void): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    fill(gl);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  upload(prep: Prepared): Layer {
    const { workW: W, workH: H } = prep;
    const r8 = (a: Float32Array) => {
      const u = new Uint8Array(a.length);
      for (let i = 0; i < a.length; i++) u[i] = Math.round(Math.min(1, Math.max(0, a[i])) * 255);
      return u;
    };
    const fr = prep.front;
    return {
      prep,
      tex: {
        color: this.texture((gl) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, prep.color)),
        depth: this.texture((gl) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, r8(prep.depth))),
        bg: this.texture((gl) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(prep.bgColor.buffer))),
        bgDepth: this.texture((gl) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, r8(prep.bgDepth))),
      },
      front: fr && {
        color: this.texture((gl) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fr.color)),
        // 人物の奥行きは 8 ビットだと凹凸の段が見えるので、浮動小数のまま持つ
        depth: this.texture((gl) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, W, H, 0, gl.RED, gl.FLOAT, fr.depth)),
      },
    };
  }

  release(layer: Layer) {
    for (const t of Object.values(layer.tex)) this.gl.deleteTexture(t);
    if (layer.front) for (const t of Object.values(layer.front)) this.gl.deleteTexture(t);
  }

  setSize(w: number, h: number) {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** viewport（x, y, w, h・WebGL の下が0）に、1つの目の見え方を描く */
  drawEye(layer: Layer, vp: [number, number, number, number], s: EyeShift, zoom: number, steps: number) {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.viewport(vp[0], vp[1], vp[2], vp[3]);
    const t = layer.tex;
    [t.color, t.depth, t.bg, t.bgDepth].forEach((tex, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    });
    gl.uniform2f(this.u.uA, s.ax, s.ay);
    gl.uniform2f(this.u.uB, s.bx, s.by);
    gl.uniform1f(this.u.uZoom, zoom);
    gl.uniform1i(this.u.uSteps, steps);
    gl.uniform1i(this.u.uAlpha, layer.prep.hasAlpha ? 1 : 0);
    gl.uniform1i(this.u.uFront, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (layer.front) {
      // 手前の層（人物）を、同じずれ・同じ拡大で、自分の奥行きをたどって重ねる（透明度を掛けた色どうしの重ね方）
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.front.color);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, layer.front.depth);
      gl.uniform1i(this.u.uFront, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
      gl.uniform1i(this.u.uFront, 0);
    }
  }

  clear() {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
}
