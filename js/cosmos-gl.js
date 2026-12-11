/*
 * Quasoria cosmos, real-time on the GPU (WebGL2). Same role as js/cosmos.js.
 *
 * Loading stays light: js/cosmos.js draws the 2D sky straight away. Once the page has
 * loaded and the browser is idle, this builds the GPU scene in its own canvas (shaders
 * compile in the background), starts it on the lightest quality rung, fades it in over
 * the 2D sky and stops that. From there QGL.Scene climbs the quality ladder as far as
 * this computer's GPU keeps up (see js/gl.js). If anything fails, the 2D sky stays.
 *
 *  - a quasar ray-traced in 3D every frame: the light of every pixel is integrated
 *    through the black hole's curved space, so the disk's far side arches over and
 *    under the shadow, a photon ring forms and the stars behind are lensed; turbulent
 *    disk with Doppler beaming; twin relativistic jets with travelling knots
 *  - volumetric-looking nebulae (domain-warped fBm on the sky sphere) that drift
 *  - a three-layer procedural star field with twinkle
 *  - the camera turns with the mouse and the page scroll, so everything has depth
 */
(() => {
  "use strict";
  const flat = document.getElementById("cosmos");
  if (!flat || !window.QGL || typeof WebGL2RenderingContext === "undefined") return;
  const opts = Object.assign({ quasar: true, anchor: "hero" }, window.QUASORIA_COSMOS || {});

  const FRAG = `
uniform vec2 uRes;
uniform float uTime;
uniform vec4 uBH;          // hole centre on screen (buffer px, y up), radius px, on/off
uniform float uF;          // focal length, buffer px
uniform float uHoleD;      // camera distance to the hole (in hole masses)
uniform vec3 uHoleN;       // disk normal, camera space
uniform mat3 uCam;         // camera -> sky rotation (mouse + scroll parallax)
uniform float uPx;         // buffer px per CSS px (low on the light quality rungs)

vec3 camRay(vec2 px) { return normalize(vec3((px - 0.5 * uRes) / uF, 1.0)); }

float blob(vec3 d, vec3 c, float s) { float a = acos(clamp(dot(d, normalize(c)), -1.0, 1.0)); return exp(-a * a / (s * s)); }

vec3 starLayer(vec3 d, float scale, float density, float seed) {
  vec3 a = abs(d);
  vec2 uv; float face;
  if (a.x > a.y && a.x > a.z) { uv = d.yz / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y > a.z) { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }
  vec2 g = uv * scale, id = floor(g), f = fract(g);
  vec3 key = vec3(id, face * 131.0 + seed);
  float h = hash13(key);
  if (h > density) return vec3(0);
  vec2 pos = 0.2 + 0.6 * vec2(hash13(key + 17.0), hash13(key + 41.0));
  float pxPerCell = uF / scale;                      // about how many pixels one cell spans
  float r = length(f - pos) * pxPerCell;              // distance in pixels
  float b = pow(hash13(key + 7.0), 9.0) * 4.0 + 0.12;
  float tw = 0.65 + 0.35 * sin(uTime * (0.7 + 2.5 * hash13(key + 3.0)) + h * 50.0);
  float temp = mix(3200.0, 14000.0, pow(hash13(key + 11.0), 1.4));
  float core = exp(-r * r / 0.9) + 0.025 * exp(-r / 2.0) * b;
  float spike = b > 2.6 ? (exp(-abs(f.x - pos.x) * pxPerCell * 1.6) + exp(-abs(f.y - pos.y) * pxPerCell * 1.6)) * exp(-r / 9.0) * 0.25 : 0.0;
  return blackbody(temp) * (core + spike) * b * tw;
}

vec3 sky(vec3 d) {
  float t = uTime;
  vec3 c = mix(vec3(0.0042, 0.0028, 0.016), vec3(0.0026, 0.002, 0.009), d.y * 0.5 + 0.5);
  // nebulae: domain-warped clouds that slowly evolve
  vec3 q = d * 2.2;
  float w = fbmf(q * 1.2 + vec3(0.0, t * 0.006, t * 0.004), mix(2.0, 4.0, uQ));
  float n = fbmf(q * 2.0 + w * 1.9 + vec3(t * 0.004, 0.0, 0.0), mix(3.0, 6.0, uQ));
  float hue = fbm(q * 1.4 + 11.0, 3);
  float dens = pow(smoothstep(0.34, 0.86, n), 1.5);
  vec3 violet = mix(vec3(0.11, 0.035, 0.26), vec3(0.26, 0.08, 0.30), hue);
  vec3 teal = vec3(0.012, 0.11, 0.17);
  vec3 rose = vec3(0.22, 0.03, 0.13);
  vec3 ember = vec3(0.19, 0.045, 0.03);
  float m1 = blob(d, vec3(0.55, 0.38, 1.0), 0.62), m2 = blob(d, vec3(-0.95, 0.02, 1.0), 0.5);
  float m3 = blob(d, vec3(0.05, -0.85, 1.0), 0.55), m4 = blob(d, vec3(1.1, -0.35, 0.8), 0.4);
  c += dens * (violet * m1 * 1.25 + teal * m2 + rose * m3 * 0.8 + ember * m4 * 0.7);
  // bright rims where the cloud is densest
  c += pow(smoothstep(0.62, 0.92, n), 3.0) * (vec3(0.55, 0.32, 0.9) * m1 + vec3(0.25, 0.8, 0.95) * m2 * 0.6) * 0.35;
  // dark dust lanes cut across them
  float dust = ridgedf(q * 3.0 + 5.0, mix(2.0, 4.0, uQ));
  c *= 1.0 - 0.75 * smoothstep(0.62, 0.92, dust) * clamp(m1 + m3 + m2 * 0.6, 0.0, 1.0);
  // a faint Milky Way
  float lat = asin(clamp(dot(d, normalize(vec3(0.35, 0.86, -0.38))), -1.0, 1.0));
  c += exp(-lat * lat / 0.03) * (0.4 + 0.9 * fbmf(d * 7.0, mix(2.0, 4.0, uQ))) * vec3(0.022, 0.019, 0.026);
  // stars (the faintest layer joins in as quality rises). At low resolution a star spans
  // several screen pixels, so it is dimmed to keep it reading as a point
  float sd = clamp(uPx, 0.3, 1.0);
  c += starLayer(d, 40.0, 0.10, 1.0) * 0.9 * sd;
  c += starLayer(d, 110.0, 0.09, 2.0) * 0.5 * sd;
  if (uQ > 0.3) c += starLayer(d, 260.0, 0.08, 3.0) * 0.28 * smoothstep(0.3, 0.6, uQ);
  return c;
}

// relativistic jets along the disk axis, integrated analytically across their width
vec3 jets(vec3 ro, vec3 rd, vec3 n, float trans, float tc) {
  vec3 w0 = ro;
  float b = dot(rd, n), dd = dot(rd, w0), e = dot(n, w0);
  float den = 1.0 - b * b;
  if (den < 1e-4) return vec3(0);
  float tRay = (b * e - dd) / den;          // closest point on the ray
  float hgt = (e - b * dd) / den;           // ... and on the axis (signed height)
  if (tRay < 0.0) return vec3(0);
  vec3 pr = ro + rd * tRay, pa = n * hgt;
  float rad = length(pr - pa);
  float ah = abs(hgt);
  float wdt = 0.22 + 0.05 * ah;
  float len = uDiskOut * 2.6;
  float dens = exp(-rad * rad / (wdt * wdt)) * smoothstep(2.2, 6.0, ah) * exp(-ah / len) * (1.0 - smoothstep(len * 1.6, len * 2.2, ah));
  float path = 1.772 * wdt / sqrt(den);
  float k = pow(0.5 + 0.5 * sin(ah * 0.42 - uTime * 2.6 * sign(hgt + 1e-3)), 8.0);
  float knots = 0.45 + 1.6 * k + 0.6 * noise(vec3(ah * 0.25 - uTime * 0.9, 0.0, hgt > 0.0 ? 3.0 : 9.0));
  vec3 col = mix(vec3(0.75, 0.95, 1.6), vec3(0.75, 0.45, 1.4), smoothstep(0.0, len, ah));
  float occl = tRay < tc ? 1.0 : trans;     // the far jet hides behind the shadow
  return col * dens * path * knots * 0.12 * occl;
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec3 rd = camRay(px);
  vec3 col = vec3(0);
  float trans = 1.0;
  vec3 dir = rd;
  if (uBH.w > 0.5) {
    vec3 hd = camRay(uBH.xy);
    vec3 ro = -hd * uHoleD;
    col = traceHole(ro, rd, uHoleN, uTime, dir, trans);
    col += jets(ro, rd, uHoleN, trans, uHoleD);
    // scattered light around the quasar
    vec3 cr = cross(ro, rd);
    float b = sqrt(dot(cr, cr));
    col += vec3(0.55, 0.42, 1.0) * 0.05 / (1.0 + pow(b / (uDiskOut * 0.8), 2.0)) * smoothstep(-1.0, 0.0, dot(-ro, rd));
  }
  col += trans * sky(normalize(uCam * dir));
  o = vec4(col, 1.0);
}
`;

  let mouseX = 0, mouseY = 0, mx = 0, my = 0;
  window.addEventListener("pointermove", (e) => {
    mouseX = e.clientX / window.innerWidth - 0.5;
    mouseY = e.clientY / window.innerHeight - 0.5;
  }, { passive: true });

  const DISK_OUT = 20;
  function uniforms(set, t, s) {
    mx += (mouseX - mx) * 0.05;
    my += (mouseY - my) * 0.05;
    const k = s.w / s.cssW;
    set("uPx", k);
    const F = s.h / (2 * Math.tan((58 * Math.PI) / 360));
    set("uF", F);
    set("uDiskIn", 3.4);
    set("uDiskOut", DISK_OUT);
    set("uHoleStyle", 0);
    set("uDiskGain", 1.7);
    // camera: turns a little with the mouse, pitches as the page scrolls
    const yaw = mx * 0.07, pitch = my * 0.05 + Math.min(window.scrollY, 4000) * 0.00018;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    set("uCam", [cy, 0, -sy, sy * sp, cp, cy * sp, sy * cp, -sp, cy * cp]);
    const anchor = opts.quasar && opts.anchor === "hero" ? document.querySelector("[data-quasar-anchor]") : null;
    if (!anchor) return set("uBH", 0, 0, 0, 0);
    const b = anchor.getBoundingClientRect();
    const R = Math.min(b.width, b.height) * (s.cssW < 700 ? 0.34 : 0.42) * k;
    const cx = (b.left + b.width / 2 + mx * 10) * k;
    const cyPx = (s.cssH - (b.top + b.height / 2 + my * 8)) * k;
    if (cyPx < -R * 5 || cyPx > s.h + R * 5) return set("uBH", 0, 0, 0, 0);
    set("uBH", cx, cyPx, R, 1);
    set("uHoleD", (DISK_OUT * F) / (1.05 * R));
    // disk normal: inclined ~17 deg to the line of sight, rolled to match the CSS orbits
    const hd = norm([(cx - s.w / 2) / F, (cyPx - s.h / 2) / F, 1]);
    let up = norm(sub([0, 1, 0], mul(hd, hd[1])));
    const right = cross(up, hd);
    const roll = ((24 + mx * 6) * Math.PI) / 180, inc = ((17 + my * 6) * Math.PI) / 180;
    up = add(mul(up, Math.cos(roll)), mul(right, -Math.sin(roll)));
    set("uHoleN", norm(sub(mul(up, Math.cos(inc)), mul(hd, Math.sin(inc)))));
  }
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => mul(a, 1 / Math.hypot(a[0], a[1], a[2]));

  // the GPU scene gets its own canvas, faded in over the 2D one
  const canvas = document.createElement("canvas");
  canvas.id = "cosmosGL";
  canvas.setAttribute("aria-hidden", "true");
  flat.after(canvas);
  let scene = null;

  // if the GPU goes away, bring the 2D sky back
  function fallback(err) {
    if (err) console.warn("[quasoria] GPU cosmos unavailable, keeping 2D:", err.message);
    scene?.stop();
    window.QCosmosGL = null;
    canvas.remove();
    if (flat.hidden) {
      flat.hidden = false;
      window.QCosmos2DRun = window.QCosmos2D?.();
    }
    document.documentElement.classList.remove("gpu-cosmos");
  }

  async function boot() {
    try {
      scene = await QGL.Scene.load({
        canvas,
        hole: true,
        fragment: FRAG,
        watch: null,
        maxScale: 1.5,
        post: { exposure: 1.0, bloom: 0.55, vignette: 0.25 },
        uniforms,
        onFail: fallback,
        onSlow: () => {
          gpuTip(true);
          fallback(new Error("too slow on this GPU"));
        },
      });
      scene.start();
    } catch (e) {
      return fallback(e);
    }
    window.QCosmosGL = scene;
    document.documentElement.classList.add("gpu-cosmos");
    // ?cosmosq=N holds quality rung N (0..8), for testing
    const pin = new URLSearchParams(location.search).get("cosmosq");
    if (pin != null) scene.pin(+pin);
    setTimeout(() => gpuTip(false), 8000);
    // fade in once a frame is on screen, then stop the 2D sky underneath
    requestAnimationFrame(() => requestAnimationFrame(() => {
      canvas.classList.add("on");
      setTimeout(() => {
        if (!window.QCosmosGL) return;
        window.QCosmos2DRun?.stop();
        flat.hidden = true;
      }, scene.reduce ? 0 : 1300);
    }));
  }

  // Browsers pick the GPU, not pages: powerPreference "high-performance" is only a hint,
  // and on Windows the system decides. If the sky is stuck on integrated or software
  // graphics below full quality, say how to switch (once; dismissing is remembered).
  function gpuTip(slow) {
    const KEY = "quasoria.gpuTip";
    if (!slow && (!window.QCosmosGL || scene.rung >= QGL.RUNGS - 1)) return;
    if (document.querySelector(".gpu-tip")) return;
    try { if (localStorage.getItem(KEY)) return; } catch {}
    const name = scene.renderer() || "";
    const soft = /SwiftShader|llvmpipe|softpipe|Basic Render/i.test(name);
    const intel = /Intel|Iris|UHD Graphics|HD Graphics/i.test(name);
    if (!soft && !intel) return;
    const win = /Windows/.test(navigator.userAgent);
    const tip = document.createElement("aside");
    tip.className = "gpu-tip";
    tip.setAttribute("role", "note");
    tip.innerHTML = soft
      ? `<b>The sky is drawn without your graphics card.</b> Turn on <i>Use graphics acceleration when available</i> in your browser's settings, then restart it.`
      : `<b>The sky is drawn on Intel graphics.</b> ` + (win
        ? `Got an NVIDIA or AMD card? Open Windows <i>Settings › System › Display › Graphics</i>, pick your browser, choose <i>High performance</i>, then restart the browser.`
        : `Got a faster graphics card? Set your browser to use it in your system's graphics settings, then restart the browser.`);
    const x = document.createElement("button");
    x.type = "button";
    x.setAttribute("aria-label", "Dismiss");
    x.textContent = "×";
    x.onclick = () => { tip.remove(); try { localStorage.setItem(KEY, "1"); } catch {} };
    tip.append(x);
    document.body.append(tip);
    requestAnimationFrame(() => tip.classList.add("show"));
  }

  // start once the page has loaded and the browser has a quiet moment
  const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 200));
  if (document.readyState === "complete") idle(boot);
  else window.addEventListener("load", () => idle(boot), { once: true });
})();
