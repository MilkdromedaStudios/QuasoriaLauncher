/*
 * Quasoria GPU kit: what the real-time WebGL2 scenes share.
 *
 *  - QGL.create(canvas): a WebGL2 context on the high-performance GPU, or null
 *  - QGL.Scene: HDR render target -> bloom (mip chain) -> ACES tone map. Shaders compile
 *    in the background; quality starts light and climbs as the GPU keeps up (see the
 *    ladder below); paused while off screen
 *  - QGL.glsl: shared shader code. Noise from a 3D texture, black-body colour, and
 *    traceHole(), which ray-traces a Schwarzschild black hole with a turbulent,
 *    Doppler-beamed accretion disk by integrating every light ray through curved space.
 *
 * Every scene falls back to its 2D version or still image when WebGL2 is missing,
 * a shader fails to compile, or the context is lost.
 */
(() => {
  "use strict";

  const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  /* ------------------------------------------------------------------ GLSL */
  const COMMON = `
precision highp float;
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uQ;          // quality, 0 (light) .. 1 (full); see the ladder in Scene
const float PI = 3.14159265359;

uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float hash13(vec3 p) {
  uvec3 q = uvec3(ivec3(floor(p)) + 65536);
  return float(pcg(q.x + pcg(q.y + pcg(q.z)))) * (1.0 / 4294967295.0);
}
// smooth value noise from a tiling 64^3 texture (hardware trilinear)
float noise(vec3 p) { return texture(uNoise, p * (1.0 / 64.0)).r; }
float fbm(vec3 p, int oct) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    s += a * noise(p); n += a;
    p = p * 2.03 + vec3(17.1, -9.3, 4.7); a *= 0.5;
  }
  return s / n;
}
// fBm with a fractional octave count: the last octave fades in, so detail grows smoothly
float fbmf(vec3 p, float oct) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 8; i++) {
    float w = clamp(oct - float(i), 0.0, 1.0);
    if (w <= 0.0) break;
    s += a * w * noise(p); n += a * w;
    p = p * 2.03 + vec3(17.1, -9.3, 4.7); a *= 0.5;
  }
  return s / n;
}
float ridgedf(vec3 p, float oct) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 8; i++) {
    float w = clamp(oct - float(i), 0.0, 1.0);
    if (w <= 0.0) break;
    float r = 1.0 - abs(2.0 * noise(p) - 1.0);
    s += a * w * r * r; n += a * w;
    p = p * 2.1 + vec3(3.1, 1.7, -2.3); a *= 0.5;
  }
  return s / n;
}
float ridged(vec3 p, int oct) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    float r = 1.0 - abs(2.0 * noise(p) - 1.0);
    s += a * r * r; n += a;
    p = p * 2.1 + vec3(3.1, 1.7, -2.3); a *= 0.5;
  }
  return s / n;
}
// black-body colour, linear RGB with max channel ~1 (Tanner Helland's fit)
vec3 blackbody(float T) {
  float t = clamp(T / 100.0, 10.0, 400.0);
  vec3 c;
  c.r = t <= 66.0 ? 1.0 : clamp(1.29293618 * pow(t - 60.0, -0.1332047592), 0.0, 1.0);
  c.g = t <= 66.0 ? clamp(0.39008157 * log(t) - 0.63184144, 0.0, 1.0) : clamp(1.12989086 * pow(t - 60.0, -0.0755148492), 0.0, 1.0);
  c.b = t >= 66.0 ? 1.0 : (t <= 19.0 ? 0.0 : clamp(0.54320678 * log(t - 10.0) - 1.19625408, 0.0, 1.0));
  return pow(c, vec3(2.2));
}
mat3 basis(vec3 f) {
  vec3 r = normalize(cross(abs(f.y) < 0.99 ? vec3(0, 1, 0) : vec3(1, 0, 0), f));
  return mat3(r, cross(f, r), f);
}
`;

  /* Black hole. Geometric units (G = c = M = 1): horizon r = 2, photon sphere r = 3.
     Light obeys x'' = -3/2 h^2 x / r^5 (h = |x cross x'|), which reproduces the Schwarzschild
     orbit equation for photons exactly, integrated here with velocity Verlet. The disk is
     a thin, slightly translucent sheet in the plane normal to n. */
  const HOLE = `
uniform float uDiskIn, uDiskOut;   // inner/outer radius of the disk
uniform float uHoleStyle;          // 0 = violet quasar palette, 1 = gold
uniform float uDiskGain;           // overall disk brightness
vec4 diskEmit(vec3 pc, float rc, vec3 v, vec3 n, vec3 e1, float time) {
  vec3 e2 = cross(n, e1);
  float phi = atan(dot(pc, e2), dot(pc, e1));
  float x = uDiskIn / rc;
  float F = max(x * x * x * (1.0 - sqrt(min(x, 1.0))), 0.0) / 0.0565;
  // Doppler beaming and gravitational redshift
  vec3 vhat = normalize(cross(n, pc));
  float beta = 0.56 * sqrt(min(x, 1.0));
  float cosT = dot(vhat, -normalize(v));
  float g = 1.0 / (sqrt(1.0 - beta * beta) * (1.0 - beta * cosT)) * pow(clamp(1.0 - 2.0 / rc, 0.05, 1.0), 0.3);
  // turbulence carried round by Keplerian shear; two phases blended (a flow map) so the
  // pattern never winds up into rings
  float omega = 1.6 * pow(rc, -1.5);
  float lr = log(rc);
  float P = 9.0;
  float pa = fract(time / P), pb = fract(time / P + 0.5);
  float wa = 1.0 - abs(2.0 * pa - 1.0);
  float ta = phi - omega * pa * P - 2.3 * lr, tb = phi - omega * pb * P - 2.3 * lr + 1.7;
  float oct = mix(2.0, 5.0, uQ);
  float na = fbmf(vec3(cos(ta) * 2.2, sin(ta) * 2.2, lr * 13.0), oct);
  float nb = fbmf(vec3(cos(tb) * 2.2 + 9.0, sin(tb) * 2.2, lr * 13.0), oct);
  float turb = mix(nb, na, wa);
  float streak = 0.25 + 1.35 * pow(turb, 1.7);
  float edge = smoothstep(uDiskIn * 0.92, uDiskIn * 1.15, rc) * (1.0 - smoothstep(uDiskOut * 0.5, uDiskOut, rc));
  float T = (uHoleStyle > 0.5 ? 4900.0 : 6200.0) * pow(max(F, 1e-4), 0.25) * g;
  float I = (pow(F, 0.75) * 0.85 + 0.12 * exp(-(rc - uDiskIn) / 4.0)) * pow(g, 3.0) * streak * edge * uDiskGain;
  vec3 c = blackbody(T);
  if (uHoleStyle < 0.5) {
    // the launcher's palette: white-hot core fading through rose to violet
    c = mix(c, c * vec3(1.05, 0.55, 1.35), smoothstep(uDiskIn * 1.3, uDiskOut * 0.7, rc));
  }
  float alpha = clamp(0.93 * edge * (0.55 + 0.45 * turb), 0.0, 0.97);
  return vec4(c * I, alpha);
}

// ro: camera position relative to the hole, rd: unit view ray, n: disk normal.
// Returns the disk light gathered on the way; trans = how much of the sky still shows
// through; dirOut = where the ray ends up pointing (sample the sky there).
vec3 traceHole(vec3 ro, vec3 rd, vec3 n, float time, out vec3 dirOut, out float trans) {
  trans = 1.0;
  dirOut = rd;
  float R0 = max(30.0, uDiskOut * 1.7);
  float tc = -dot(ro, rd);
  float b2 = dot(ro, ro) - tc * tc;          // squared impact parameter (straight line)
  if (b2 > R0 * R0 || tc < -R0) {
    // weak field: bend toward the hole by 4M/b
    float b = sqrt(max(b2, 1.0));
    vec3 toward = normalize(-ro - rd * dot(-ro, rd) + 1e-6);
    float a = 4.0 / b * smoothstep(-R0, 0.0, tc);
    dirOut = normalize(rd * cos(a) + toward * sin(a));
    return vec3(0);
  }
  vec3 p = ro + rd * max(tc - sqrt(R0 * R0 - b2), 0.0);
  vec3 v = rd;
  vec3 e1 = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0)));
  float h2 = dot(cross(p, v), cross(p, v));
  vec3 col = vec3(0);
  float r2 = dot(p, p);
  vec3 acc = -1.5 * h2 * p / (r2 * r2 * sqrt(r2));
  // light: ~80 long steps; full: up to 260 short ones
  int maxSteps = int(mix(80.0, 260.0, uQ));
  bool escaped = false;
  float stepK = mix(1.9, 1.0, uQ);
  for (int i = 0; i < 260; i++) {
    if (i >= maxSteps) break;
    float r = sqrt(dot(p, p));
    float dt = (r < 9.0 ? 0.045 : 0.09) * r * stepK;
    float s0 = dot(p, n);
    vec3 p0 = p;
    v += 0.5 * acc * dt;
    p += v * dt;
    r2 = dot(p, p);
    acc = -1.5 * h2 * p / (r2 * r2 * sqrt(r2));
    v += 0.5 * acc * dt;
    float s1 = dot(p, n);
    if (s0 * s1 < 0.0) {
      vec3 pc = mix(p0, p, s0 / (s0 - s1));
      float rc = length(pc);
      if (rc > uDiskIn * 0.9 && rc < uDiskOut) {
        vec4 d = diskEmit(pc, rc, v, n, e1, time);
        col += trans * d.rgb;
        trans *= 1.0 - d.a;
      }
    }
    if (r2 < 4.08) { trans = 0.0; break; }                         // fell in
    if (r2 > (R0 + 2.0) * (R0 + 2.0) && dot(p, v) > 0.0) { escaped = true; break; }
    if (trans < 0.004) break;
  }
  // out of steps while still close in: on the light rungs these are the rays winding
  // round the photon sphere, which (nearly) all end in the hole
  if (!escaped && r2 < 64.0) trans = 0.0;
  dirOut = normalize(v);
  if (trans > 0.0) {
    // add the bending that happens outside the integration sphere (weak field, both
    // sides), so lensing is continuous with the analytic branch above
    float b = sqrt(h2);
    float extra = 4.0 / b * (1.0 - sqrt(max(0.0, 1.0 - b * b / (R0 * R0))));
    vec3 toward = -p - dirOut * dot(-p, dirOut);
    float tl = length(toward);
    if (tl > 1e-5) dirOut = normalize(dirOut * cos(extra) + toward / tl * sin(extra));
  }
  return col;
}
`;

  /* Post: bloom from a mip chain (13-tap down, tent up), then ACES, vignette, dither. */
  const POST_DOWN = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uTexel; uniform float uFirst;
vec3 s(vec2 d) { return texture(uSrc, vUv + d * uTexel).rgb; }
void main() {
  vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2));
  vec3 d = s(vec2(-2, 0)), e = s(vec2(0, 0)), f = s(vec2(2, 0));
  vec3 g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2));
  vec3 j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  if (uFirst > 0.5) {
    float lum = max(col.r, max(col.g, col.b));
    col *= smoothstep(0.6, 2.2, lum) / max(lum, 1e-4) * lum;   // soft threshold
    col = min(col, vec3(60.0));
  }
  o = vec4(col, 1);
}`;
  const POST_UP = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uTexel;
vec3 s(vec2 d) { return texture(uSrc, vUv + d * uTexel).rgb; }
void main() {
  vec3 c = s(vec2(0)) * 4.0 + (s(vec2(-1, 0)) + s(vec2(1, 0)) + s(vec2(0, -1)) + s(vec2(0, 1))) * 2.0
         + s(vec2(-1, -1)) + s(vec2(1, -1)) + s(vec2(-1, 1)) + s(vec2(1, 1));
  o = vec4(c / 16.0, 1);
}`;
  const POST_FINAL = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uScene, uBloom;
uniform float uExposure, uBloomAmt, uVignette, uTime, uAlpha;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec4 sc = texture(uScene, vUv);
  vec3 c = sc.rgb + texture(uBloom, vUv).rgb * uBloomAmt;
  vec2 q = vUv - 0.5;
  c *= 1.0 - uVignette * pow(dot(q, q) * 2.2, 1.3);
  c = aces(c * uExposure);
  c = mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float n = fract(sin(dot(gl_FragCoord.xy + uTime * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 255.0;
  float a = uAlpha < 0.0 ? 1.0 : clamp(sc.a * uAlpha + max(c.r, max(c.g, c.b)), 0.0, 1.0);
  o = vec4(c * (uAlpha < 0.0 ? 1.0 : 1.0), a);
}`;

  /* ------------------------------------------------------------------ JS */
  function create(canvas, { alpha = false } = {}) {
    if (!canvas || typeof WebGL2RenderingContext === "undefined") return null;
    let gl = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",   // ask for the discrete GPU
      });
    } catch {
      gl = null;
    }
    if (!gl) return null;
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return null;
    gl.getExtension("OES_texture_float_linear");
    return gl;
  }

  // Shaders are compiled without blocking the page: with KHR_parallel_shader_compile
  // the driver works in the background and we just check back every 50 ms.
  function startProgram(gl, fs) {
    const p = gl.createProgram();
    const shaders = [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(p, sh);
      return sh;
    });
    gl.linkProgram(p);
    return { p, shaders };
  }
  function finishProgram(gl, { p, shaders }) {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const bad = shaders.find((sh) => !gl.getShaderParameter(sh, gl.COMPILE_STATUS));
      throw new Error(bad ? "shader: " + gl.getShaderInfoLog(bad) : "link: " + gl.getProgramInfoLog(p));
    }
    const loc = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(p, i);
      loc[u.name.replace(/\[0\]$/, "")] = gl.getUniformLocation(p, u.name);
    }
    return { p, loc };
  }
  const program = (gl, fs) => finishProgram(gl, startProgram(gl, fs));
  function programAsync(gl, fs) {
    const h = startProgram(gl, fs);
    const ext = gl.getExtension("KHR_parallel_shader_compile");
    return new Promise((resolve, reject) => {
      const poll = () => {
        if (gl.isContextLost()) return reject(new Error("context lost"));
        if (ext && !gl.getProgramParameter(h.p, ext.COMPLETION_STATUS_KHR)) return setTimeout(poll, 50);
        try { resolve(finishProgram(gl, h)); } catch (e) { reject(e); }
      };
      setTimeout(poll, 0);
    });
  }

  // tiling 64^3 value-noise texture (same on every machine: fixed seed)
  function noiseTexture(gl) {
    const N = 64;
    const data = new Uint8Array(N * N * N);
    let s = 0x9e3779b9;
    for (let i = 0; i < data.length; i++) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      data[i] = s & 255;
    }
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, N, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }

  function target(gl, w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("RGBA16F target not renderable");
    return { tex, fb, w, h };
  }

  /**
   * One real-time scene in one canvas.
   *   const scene = await QGL.Scene.load({ canvas, fragment, uniforms(set, t, scene), watch, post, maxScale, onFail, onSlow })
   * fragment: GLSL body appended to the shared code; it writes HDR colour to `o`.
   *
   * Quality ladder. Every scene starts on the lightest rung (about a third of the
   * resolution, few ray steps, few noise octaves), so it appears quickly on any machine.
   * About twice a second, while the GPU keeps up, it climbs one rung; the top rung is full
   * resolution with every step and octave. If frames start running late it steps back
   * down and stays below that rung for a while before trying again. If even the lightest
   * rung runs late for about two seconds, it stops and calls onSlow. Shaders read the
   * level as uQ (0..1), eased every frame so detail fades in instead of popping.
   * With EXT_disjoint_timer_query_webgl2 it climbs only when the GPU time per frame
   * leaves headroom, not merely when the display rate holds.
   */
  const RUNGS = 9;
  class Scene {
    static async load(opts) {
      const scene = new Scene(opts);
      await scene.compile();
      return scene;
    }

    constructor(opts) {
      this.o = Object.assign({ post: {}, maxScale: 2, watch: opts.canvas, alpha: false }, opts);
      const gl = (this.gl = create(this.o.canvas, { alpha: this.o.alpha }));
      if (!gl) throw new Error("WebGL2 unavailable");
      this.post = Object.assign({ exposure: 1.0, bloom: 0.6, vignette: 0.3, alpha: -1 }, this.o.post);
      this.down = program(gl, POST_DOWN);
      this.up = program(gl, POST_UP);
      this.final = program(gl, POST_FINAL);
      this.noise = noiseTexture(gl);
      this.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      gl.bindVertexArray(gl.createVertexArray());
      this.reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      // reduced motion draws a single still frame, so it can afford the top rung
      this.rung = this.reduce ? RUNGS - 1 : 0;
      this.q = this.rung / (RUNGS - 1);
      this.ceiling = RUNGS - 1;
      this.ceilingUntil = 0;
      this.settle = 1;
      this.pinned = false;
      this.slow = 0;
      this.gpuMs = null;
      this.frameNo = 0;
      this.visible = true;
      this.running = false;
      this.frames = [];
      this.t0 = performance.now();
      this.timeOffset = opts.timeOffset || 0;
      this.resize();
      this.onResize = () => this.resize();
      window.addEventListener("resize", this.onResize);
      this.o.canvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        this.stop();
        this.o.onFail?.(new Error("context lost"));
      });
      if (this.o.watch && "IntersectionObserver" in window) {
        new IntersectionObserver(([en]) => {
          this.visible = en.isIntersecting;
          if (this.visible) this.start();
        }, { rootMargin: "120px" }).observe(this.o.watch);
      }
      document.addEventListener("visibilitychange", () => !document.hidden && this.start());
    }

    async compile() {
      const head = "#version 300 es\n" + COMMON + (this.o.hole ? HOLE : "") + "\nin vec2 vUv;\nout vec4 o;\n";
      this.main = await programAsync(this.gl, head + this.o.fragment);
    }

    get scale() {
      const max = Math.min(this.o.maxScale, window.devicePixelRatio || 1);
      return max * (0.32 + (0.68 * this.rung) / (RUNGS - 1));
    }

    resize() {
      const c = this.o.canvas;
      const r = c.getBoundingClientRect();
      const cssW = Math.max(1, r.width), cssH = Math.max(1, r.height);
      const w = Math.max(16, Math.round(cssW * this.scale)), h = Math.max(16, Math.round(cssH * this.scale));
      if (this.w === w && this.h === h) return;
      this.w = w; this.h = h; this.cssW = cssW; this.cssH = cssH;
      c.width = w; c.height = h;
      const gl = this.gl;
      for (const t of this.targets || []) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
      this.sceneT = target(gl, w, h);
      this.mips = [];
      let mw = w, mh = h;
      for (let i = 0; i < 7 && mw > 8 && mh > 8; i++) {
        mw = Math.max(1, mw >> 1); mh = Math.max(1, mh >> 1);
        this.mips.push(target(gl, mw, mh));
      }
      this.targets = [this.sceneT, ...this.mips];
      if (this.reduce && this.main) this.frame(performance.now());
    }

    setRung(k) {
      k = Math.max(0, Math.min(RUNGS - 1, k));
      if (k === this.rung) return;
      this.rung = k;
      this.gpuMs = null;
      this.settle = 1;          // the frames right after a change are noisy: skip them
      this.resize();
    }
    /** Hold one rung (for testing); pin(null) lets it adapt again. */
    pin(k) {
      this.pinned = k != null;
      if (this.pinned) { this.setRung(k); this.q = this.rung / (RUNGS - 1); }
    }

    adapt(dt, now) {
      if (this.pinned) return;
      if (dt <= 0 || dt > 250) { this.frames.length = 0; return; }   // tab switch, hitch
      this.frames.push(dt);
      if (this.frames.length < 30) return;
      const f = this.frames.sort((a, b) => a - b)[this.frames.length >> 1];
      this.frames.length = 0;
      const budget = 1000 / 60;   // a background doesn't need more than 60 fps
      if (now > this.ceilingUntil) this.ceiling = RUNGS - 1;
      if (f > budget * 1.45 && this.rung === 0) {
        // late even on the lightest rung: this GPU can't carry the scene
        if (++this.slow >= 4) { this.stop(); this.o.onSlow?.(f); }
      } else if (f > budget * 1.45) {
        // running late (the median ignores one-off hitches): step down, and don't come
        // back to this rung for 15 s
        this.ceiling = this.rung - 1;
        this.ceilingUntil = now + 15000;
        this.setRung(this.rung - (f > budget * 2.4 ? 2 : 1));
      } else if (this.settle > 0) {
        this.settle--;            // give a new rung one full window before climbing again
      } else if (f < budget * 1.15 && this.rung < this.ceiling) {
        const gpuOk = !this.timer || (this.gpuMs != null && this.gpuMs < budget * 0.62);
        if (gpuOk) this.setRung(this.rung + 1);
      }
    }

    start() {
      if (!this.main) return;
      if (this.reduce) return this.frame(performance.now());   // one still frame
      if (this.running || document.hidden || !this.visible) return;
      this.running = true;
      this.last = 0;
      const loop = (now) => {
        if (!this.running) return;
        if (document.hidden || !this.visible) { this.running = false; return; }
        if (this.last) this.adapt(now - this.last, now);
        this.last = now;
        this.frame(now);
        this.raf = requestAnimationFrame(loop);
      };
      this.raf = requestAnimationFrame(loop);
    }
    stop() {
      this.running = false;
      cancelAnimationFrame(this.raf);
    }

    // GPU time of the scene pass, measured every 10th frame when the driver allows it
    timeBegin() {
      const gl = this.gl, T = this.timer;
      if (!T) return false;
      if (this.query) {
        if (!gl.getQueryParameter(this.query, gl.QUERY_RESULT_AVAILABLE)) return false;
        if (!gl.getParameter(T.GPU_DISJOINT_EXT)) this.gpuMs = gl.getQueryParameter(this.query, gl.QUERY_RESULT) / 1e6;
        gl.deleteQuery(this.query);
        this.query = null;
      }
      if (this.frameNo % 10) return false;
      this.query = gl.createQuery();
      gl.beginQuery(T.TIME_ELAPSED_EXT, this.query);
      return true;
    }

    frame(now) {
      const gl = this.gl;
      if (gl.isContextLost()) return;
      const t = this.reduce ? this.timeOffset : (now - this.t0) / 1000 + this.timeOffset;
      // 1. scene (HDR)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneT.fb);
      gl.viewport(0, 0, this.w, this.h);
      gl.disable(gl.BLEND);
      const m = this.main;
      gl.useProgram(m.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, this.noise);
      const set = (name, ...v) => {
        const l = m.loc[name];
        if (l == null) return;
        if (Array.isArray(v[0])) v = v[0];
        if (v.length === 9) gl.uniformMatrix3fv(l, false, v);
        else if (v.length === 1) gl.uniform1f(l, v[0]);
        else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
        else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
        else gl.uniform4f(l, v[0], v[1], v[2], v[3]);
      };
      if (m.loc.uNoise) gl.uniform1i(m.loc.uNoise, 0);
      this.q += (this.rung / (RUNGS - 1) - this.q) * 0.06;   // ease detail in and out
      set("uRes", this.w, this.h);
      set("uTime", t);
      set("uQ", this.q);
      this.o.uniforms?.(set, t, this);
      const timing = this.timeBegin();
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (timing) gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.frameNo++;
      // 2. bloom: down the chain, then back up (additive)
      gl.useProgram(this.down.p);
      gl.uniform1i(this.down.loc.uSrc, 0);
      let src = this.sceneT;
      this.mips.forEach((dst, i) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
        gl.viewport(0, 0, dst.w, dst.h);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform2f(this.down.loc.uTexel, 1 / src.w, 1 / src.h);
        gl.uniform1f(this.down.loc.uFirst, i === 0 ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        src = dst;
      });
      gl.useProgram(this.up.p);
      gl.uniform1i(this.up.loc.uSrc, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = this.mips.length - 1; i > 0; i--) {
        const s = this.mips[i], d = this.mips[i - 1];
        gl.bindFramebuffer(gl.FRAMEBUFFER, d.fb);
        gl.viewport(0, 0, d.w, d.h);
        gl.bindTexture(gl.TEXTURE_2D, s.tex);
        gl.uniform2f(this.up.loc.uTexel, 1 / s.w, 1 / s.h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.disable(gl.BLEND);
      // 3. tone map to the canvas
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.w, this.h);
      const f = this.final;
      gl.useProgram(f.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneT.tex);
      gl.uniform1i(f.loc.uScene, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, (this.mips[0] || this.sceneT).tex);
      gl.uniform1i(f.loc.uBloom, 1);
      gl.uniform1f(f.loc.uExposure, this.post.exposure);
      gl.uniform1f(f.loc.uBloomAmt, this.mips.length ? this.post.bloom : 0);
      gl.uniform1f(f.loc.uVignette, this.post.vignette);
      gl.uniform1f(f.loc.uTime, t);
      gl.uniform1f(f.loc.uAlpha, this.post.alpha);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0);
      this.lastFrameAt = now;
    }

    renderer() {
      const gl = this.gl;
      const d = gl.getExtension("WEBGL_debug_renderer_info");
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    }
  }

  window.QGL = { create, Scene, RUNGS, glsl: { COMMON, HOLE } };
})();
