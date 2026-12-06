// WebGL backdrop for the glass surfaces. One full-screen fragment shader draws a slow,
// very dark ambient field (obsidian with faint blue, emerald and red light) and, under
// every registered pane, the glass itself: refraction that bends the field near the edges,
// a chromatic fringe, a milky frost, an edge light that follows the pointer and a soft
// contact shadow. DOM panels sit on top with translucent fills and a crisp CSS rim.
//
// Cost control: the canvas renders at half resolution (the field is low-frequency), at
// most `fps` frames per second, pauses while the tab is hidden, and renders on demand
// only (no loop) under prefers-reduced-motion or on a software rasterizer.
import { glassRegistry } from './registry';

const MAX_PANES = 12;

const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#define MAX ${MAX_PANES}
uniform vec2 uRes;
uniform vec2 uView;
uniform float uScale;
uniform float uTime;
uniform float uGrain;
uniform vec2 uLight;
uniform vec4 uPane[MAX];
uniform vec2 uPaneP[MAX];
uniform int uCount;

float hash(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// The ambient light field, in CSS pixels. Kept dark so text over it stays legible.
vec3 field(vec2 css) {
  vec2 q = css / uView.y;
  float t = uTime;
  float aspect = uView.x / uView.y;
  vec2 w = vec2(fbm(q * 1.4 + vec2(t * 0.05, -t * 0.04)), fbm(q * 1.4 + vec2(-t * 0.035, t * 0.05) + 7.3));
  vec2 r = q + (w - 0.5) * 0.6;
  vec3 c = vec3(0.034, 0.034, 0.042);
  float b1 = 1.0 - smoothstep(0.0, 0.9, length(r - vec2(0.12 + 0.06 * sin(t * 0.11), 0.04)));
  float b2 = 1.0 - smoothstep(0.0, 1.0, length(r - vec2(aspect - 0.12 + 0.05 * cos(t * 0.09), 0.96)));
  float b3 = 1.0 - smoothstep(0.0, 0.75, length(r - vec2(aspect * 0.55, 1.22 + 0.05 * sin(t * 0.07))));
  c += vec3(0.16, 0.25, 0.46) * b1 * b1 * 0.5;
  c += vec3(0.05, 0.30, 0.24) * b2 * b2 * 0.36;
  c += vec3(0.36, 0.08, 0.12) * b3 * b3 * 0.2;
  float f = fbm(r * 3.2 - t * 0.02);
  c += vec3(0.55, 0.65, 0.85) * f * f * f * f * 0.05;
  return c;
}

float sdBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  vec2 css = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uScale;
  vec2 uv = css / uView;
  vec3 col = field(css);
  float shade = 1.0;
  for (int i = 0; i < MAX; i++) {
    if (i >= uCount) break;
    vec4 pr = uPane[i];
    vec2 hb = pr.zw * 0.5;
    vec2 ctr = pr.xy + hb;
    float rad = min(uPaneP[i].x, min(hb.x, hb.y));
    float k = uPaneP[i].y;
    vec2 p = css - ctr;
    float d = sdBox(p, hb, rad);
    if (d > 0.0) {
      // Contact shadow, offset downward as if lit from above.
      float ds = max(sdBox(p - vec2(0.0, 10.0), hb, rad), 0.0);
      shade *= 1.0 - 0.42 * k * exp(-ds / 26.0);
      continue;
    }
    // Inside the glass: 1 at the edge, 0 from 22px inward.
    float e = 1.0 - smoothstep(0.0, 22.0, -d);
    vec2 ex = vec2(1.0, 0.0);
    vec2 n = normalize(vec2(sdBox(p + ex.xy, hb, rad) - sdBox(p - ex.xy, hb, rad), sdBox(p + ex.yx, hb, rad) - sdBox(p - ex.yx, hb, rad)) + 1e-5);
    vec2 off = -n * e * e * 26.0 * k;
    vec3 g = field(css + off);
    if (e > 0.02) {
      g.r = field(css + off * 1.3).r;
      g.b = field(css + off * 0.7).b;
    }
    float lum = dot(g, vec3(0.299, 0.587, 0.114));
    g = mix(g, vec3(lum), 0.18) * 1.12 + 0.012;
    vec2 L = normalize(uLight - ctr + 1e-5);
    float facing = 0.5 + 0.5 * dot(n, L);
    float rim = (1.0 - smoothstep(0.0, 7.0, -d)) * (0.2 + 0.8 * facing);
    float sheen = (1.0 - smoothstep(0.0, 70.0, -d)) * facing;
    g += vec3(0.85, 0.9, 1.0) * k * (rim * 0.11 + sheen * 0.03);
    col = g;
    shade = 1.0;
  }
  col *= shade;
  float v = length((uv - 0.5) * vec2(1.0, 0.9));
  col *= 1.0 - 0.45 * v * v;
  col += (hash(gl_FragCoord.xy + uGrain) - 0.5) * 0.014;
  gl_FragColor = vec4(col, 1.0);
}
`;

export type GlassMode = 'animated' | 'static';

interface Uniforms {
  res: WebGLUniformLocation | null;
  view: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  grain: WebGLUniformLocation | null;
  light: WebGLUniformLocation | null;
  pane: WebGLUniformLocation | null;
  paneP: WebGLUniformLocation | null;
  count: WebGLUniformLocation | null;
}

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.warn('Glass shader failed to compile', gl.getShaderInfoLog(s));
    gl.deleteShader(s);
    return null;
  }
  return s;
}

/** True when WebGL runs on a CPU rasterizer (SwiftShader, llvmpipe, WARP): render on demand only. */
function isSoftware(gl: WebGLRenderingContext): boolean {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  return /swiftshader|llvmpipe|softpipe|software|basic render|warp/i.test(name);
}

export class GlassScene {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private program: WebGLProgram | null = null;
  private u: Uniforms | null = null;
  private software: boolean;
  private reduced: boolean;
  private fps: number;
  private raf = 0;
  private last = 0;
  private t0 = performance.now();
  private scale = 0.5;
  private light = { x: 0, y: 0 };
  private target = { x: 0, y: 0 };
  private lost = false;
  private pressed = false;
  private signature = '';
  private ro: ResizeObserver | null = null;
  private poll = 0;
  private unsubscribe: () => void;
  private paneData = new Float32Array(MAX_PANES * 4);
  private paneParams = new Float32Array(MAX_PANES * 2);

  static create(host: HTMLElement, opts: { reduced: boolean; fps?: number }): GlassScene | null {
    const canvas = document.createElement('canvas');
    canvas.className = 'cg-backdrop__gl';
    canvas.setAttribute('aria-hidden', 'true');
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl) return null;
    host.appendChild(canvas);
    const scene = new GlassScene(canvas, gl, opts.reduced, opts.fps ?? 30);
    if (!scene.init()) {
      scene.destroy();
      return null;
    }
    return scene;
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext, reduced: boolean, fps: number) {
    this.canvas = canvas;
    this.gl = gl;
    this.reduced = reduced;
    this.fps = fps;
    this.software = isSoftware(gl);
    this.light = { x: window.innerWidth * 0.22, y: -window.innerHeight * 0.25 };
    this.target = { ...this.light };
    this.unsubscribe = glassRegistry.subscribe(() => this.observePanes());
    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointermove', this.onPointer, { passive: true });
    window.addEventListener('pointerdown', this.onPress, { passive: true, capture: true });
    window.addEventListener('pointerup', this.onPress, { passive: true, capture: true });
    window.addEventListener('pointercancel', this.onPress, { passive: true, capture: true });
    document.addEventListener('visibilitychange', this.onVisibility);
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  get mode(): GlassMode {
    return this.reduced || this.software ? 'static' : 'animated';
  }

  private init(): boolean {
    const gl = this.gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return false;
    const p = gl.createProgram();
    if (!p) return false;
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('Glass shader failed to link', gl.getProgramInfoLog(p));
      return false;
    }
    this.program = p;
    gl.useProgram(p);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // One triangle that covers the viewport.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const at = (n: string) => gl.getUniformLocation(p, n);
    this.u = { res: at('uRes'), view: at('uView'), scale: at('uScale'), time: at('uTime'), grain: at('uGrain'), light: at('uLight'), pane: at('uPane'), paneP: at('uPaneP'), count: at('uCount') };
    this.resize();
    this.observePanes();
    this.start();
    return true;
  }

  setReduced(reduced: boolean) {
    if (reduced === this.reduced) return;
    this.reduced = reduced;
    this.stop();
    this.start();
  }

  private start() {
    if (this.lost || document.hidden) return;
    if (this.mode === 'animated') {
      this.raf = requestAnimationFrame(this.loop);
    } else {
      this.invalidate();
      // Static mode has no loop: re-render when a pane's rectangle changes.
      this.poll = window.setInterval(() => this.checkSignature(), 700);
    }
  }

  private stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearInterval(this.poll);
    this.poll = 0;
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    // While a pointer is pressed (dragging a node, panning, resizing) the backdrop holds
    // still, so direct manipulation gets the whole frame budget.
    if (this.pressed || now - this.last < 1000 / this.fps - 1) return;
    this.last = now;
    this.light.x += (this.target.x - this.light.x) * 0.08;
    this.light.y += (this.target.y - this.light.y) * 0.08;
    this.draw((now - this.t0) / 1000);
  };

  /** Renders one frame on the next animation frame (static mode). */
  private invalidate = () => {
    if (this.mode === 'animated' || this.raf || this.lost) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw(18);
    });
  };

  private checkSignature() {
    const sig = this.readPanes().sig;
    if (sig !== this.signature) this.invalidate();
  }

  private observePanes() {
    this.ro?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.invalidate());
      for (const p of glassRegistry.list()) this.ro.observe(p.el);
    }
    this.invalidate();
  }

  private readPanes() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    let n = 0;
    let sig = '';
    for (const p of glassRegistry.list()) {
      if (n >= MAX_PANES) break;
      if (!p.el.isConnected) continue;
      const r = p.el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.right < 0 || r.bottom < 0 || r.left > w || r.top > h) continue;
      this.paneData.set([r.left, r.top, r.width, r.height], n * 4);
      this.paneParams.set([p.radius, p.strength], n * 2);
      sig += `${r.left | 0},${r.top | 0},${r.width | 0},${r.height | 0};`;
      n++;
    }
    return { n, sig };
  }

  private draw(time: number) {
    const gl = this.gl;
    const u = this.u;
    if (!u || !this.program || this.lost) return;
    const { n, sig } = this.readPanes();
    this.signature = sig;
    gl.uniform2f(u.res, this.canvas.width, this.canvas.height);
    gl.uniform2f(u.view, window.innerWidth, window.innerHeight);
    gl.uniform1f(u.scale, this.scale);
    gl.uniform1f(u.time, time);
    gl.uniform1f(u.grain, this.mode === 'animated' ? (time * 7.3) % 97 : 0);
    gl.uniform2f(u.light, this.light.x, this.light.y);
    gl.uniform4fv(u.pane, this.paneData);
    gl.uniform2fv(u.paneP, this.paneParams);
    gl.uniform1i(u.count, n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.scale = Math.max(0.5, Math.min(window.devicePixelRatio || 1, 2) * 0.5);
    this.canvas.width = Math.max(1, Math.round(w * this.scale));
    this.canvas.height = Math.max(1, Math.round(h * this.scale));
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  private onResize = () => {
    this.resize();
    this.invalidate();
  };

  private onPointer = (e: PointerEvent) => {
    if (this.mode !== 'animated') return;
    this.target = { x: e.clientX, y: e.clientY };
  };

  private onPress = (e: PointerEvent) => {
    this.pressed = e.type === 'pointerdown';
  };

  private onVisibility = () => {
    this.stop();
    if (!document.hidden) this.start();
  };

  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
    this.stop();
  };

  private onRestored = () => {
    this.lost = false;
    if (this.init()) return;
    this.stop();
  };

  destroy() {
    this.stop();
    this.unsubscribe();
    this.ro?.disconnect();
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointer);
    window.removeEventListener('pointerdown', this.onPress, true);
    window.removeEventListener('pointerup', this.onPress, true);
    window.removeEventListener('pointercancel', this.onPress, true);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvas.remove();
  }
}
