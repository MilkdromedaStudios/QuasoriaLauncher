/*
 * Aerospace section: a real-time, ray-traced 3D scene on the GPU (WebGL2).
 *
 *  - voxel terrain traced cell by cell (DDA) through a block heightfield: per-texel rock
 *    texture, strata, glowing ore, ambient occlusion and ray-traced shadows
 *  - a modelled rocket, launch pad and gantry (signed distance fields) that run a launch
 *    loop: the rocket materialises, the arm swings away, engines ignite, it lifts off
 *  - volumetric exhaust (shock diamonds) and billowing, fire-lit smoke
 *  - the sky: a black hole ray-traced through curved space (shared with the launcher's
 *    quasar), which also lights the whole scene; a ringed ice moon with ring shadows,
 *    a rust planet, a lava world, nebulae and stars
 *  - bloom and ACES tone mapping; the resolution adapts to hold the frame rate
 *
 * Falls back to the still render (assets/aerospace/hero.jpg) without WebGL2.
 */
(() => {
  "use strict";
  const canvas = document.getElementById("aeroCanvas");
  const stage = document.getElementById("aeroStage");
  if (!canvas || !stage || !window.QGL) return;

  const FRAG = `
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uCamPos;
uniform mat3 uCamMat;           // columns: right, up, forward
uniform float uF;               // focal length, buffer px
uniform vec3 uSun;              // direction to the black hole = key light
uniform vec3 uMoonDir, uMarsDir, uLavaDir;
uniform vec3 uHoleN;
uniform float uHoleD;
uniform vec4 uRocket;           // xyz = base of the body, w = tilt
uniform float uFlame, uArm, uReveal, uSmoke, uTrail, uIgn, uVent;

const vec3 PAD = vec3(0.0, 6.0, 12.0);
const float DECK = 6.7;
const vec3 KEY = vec3(2.5, 1.55, 0.85);

/* ------------------------------------------------------------- terrain */
float colHeight(vec2 c) {
  vec2 p = c + 0.5;
  float n = noise(vec3(p * 0.09, 3.7)) - 0.5;
  float n2 = noise(vec3(p * 0.23, 9.1)) - 0.5;
  float h;
  if (p.x > -5.0) h = 6.0 + max(p.x - 5.0, 0.0) * 0.62 + n * 7.0 + n2 * 2.5;      // cliff mass
  else h = 6.0 - (-5.0 - p.x) * 1.15 + n * 3.0;                                    // the drop
  float dPad = max(abs(p.x - PAD.x), abs(p.y - PAD.z));
  if (dPad < 5.5) h = 6.0;
  else if (dPad < 7.5) h = max(h, 6.0 + n2 * 2.0);
  // distant blocky ridges across the valley
  float far = smoothstep(46.0, 80.0, p.y);
  h = max(h, far * (5.0 + 30.0 * ridged(vec3(p * 0.035, 1.3), 3)));
  // keep the ground near the camera low
  h = min(h, 4.0 + length(p - uCamPos.xz) * 0.6);
  return floor(clamp(h, 0.0, 48.0));
}

bool traceTerrain(vec3 ro, vec3 rd, float tMax, out float tHit, out vec3 nrm) {
  vec2 c = floor(ro.xz);
  vec2 st = sign(rd.xz);
  vec2 inv = 1.0 / max(abs(rd.xz), vec2(1e-6));
  vec2 tNext = (st * (c - ro.xz) + st * 0.5 + 0.5) * inv;
  vec2 tDelta = inv;
  float t = 0.0;
  nrm = vec3(0, 1, 0);
  for (int i = 0; i < 240; i++) {
    float h = colHeight(c);
    float tExit = min(tNext.x, tNext.y);
    float yIn = ro.y + rd.y * t, yOut = ro.y + rd.y * tExit;
    if (yIn < h) { tHit = t; return true; }
    if (yOut < h) { tHit = (h - ro.y) / rd.y; nrm = vec3(0, 1, 0); return true; }
    t = tExit;
    if (t > tMax) break;
    if (tNext.x < tNext.y) { tNext.x += tDelta.x; c.x += st.x; nrm = vec3(-st.x, 0, 0); }
    else { tNext.y += tDelta.y; c.y += st.y; nrm = vec3(0, 0, -st.y); }
    if (rd.y > 0.0 && ro.y + rd.y * t > 49.0) break;
  }
  return false;
}

/* ----------------------------------------------------- rocket, pad, gantry */
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
float sdCyl(vec3 p, float r, float h) { vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h); return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)); }
float sdCone(vec3 p, float h, float r1, float r2) {
  vec2 q = vec2(length(p.xz), p.y);
  vec2 k1 = vec2(r2, h), k2 = vec2(r2 - r1, 2.0 * h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / dot(k2, k2), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}
vec3 toRocket(vec3 p) {
  vec3 q = p - uRocket.xyz;
  float c = cos(uRocket.w), s = sin(uRocket.w);
  return vec3(c * q.x + s * q.y, -s * q.x + c * q.y, q.z);
}
float sdRocket(vec3 q, out float m) {
  float body = sdCyl(q - vec3(0, 3.5, 0), 0.95, 3.5);
  float nose = sdCone(q - vec3(0, 8.6, 0), 1.6, 0.95, 0.05) - 0.03;
  vec2 a = abs(q.xz); if (a.y > a.x) a = a.yx;
  vec3 f = vec3(a.x, q.y, a.y);
  float fin = sdBox(f - vec3(1.5, 1.05, 0.0), vec3(0.62, 1.25, 0.07));
  fin = max(fin, dot(f - vec3(1.1, 2.35, 0.0), normalize(vec3(0.7, 1.0, 0.0))));
  float bell = sdCone(q - vec3(0, -0.42, 0), 0.42, 0.66, 0.42);
  float d = min(body, nose); m = q.y > 7.0 ? 2.0 : 1.0;
  if (fin < d) { d = fin; m = 3.0; }
  if (bell < d) { d = bell; m = 4.0; }
  // materialising: only the part below the reveal plane exists
  d = max(d, q.y - uReveal);
  return d;
}
float sdTower(vec3 p) {
  vec3 q = p - vec3(4.9, DECK, 12.0);
  if (q.y < -0.2 || q.y > 14.6) return max(abs(q.y - 7.2) - 7.4, sdBox(q - vec3(0, 7.2, 0), vec3(0.62, 7.4, 0.62)));
  vec3 a = vec3(abs(q.x), q.y, abs(q.z));
  float posts = sdBox(vec3(a.x - 0.55, q.y - 7.2, a.z - 0.55), vec3(0.07, 7.2, 0.07));
  float yy = mod(q.y, 1.3) - 0.65;
  float rings = min(sdBox(vec3(a.x - 0.55, yy, q.z), vec3(0.05, 0.05, 0.6)), sdBox(vec3(q.x, yy, a.z - 0.55), vec3(0.6, 0.05, 0.05)));
  float diag = sdBox(vec3(a.x - 0.55, yy + q.z * 0.95 * sign(mod(floor(q.y / 1.3), 2.0) - 0.5), 0.0) * vec3(1, 0.7, 1), vec3(0.04, 0.04, 9.0));
  diag = max(diag, abs(q.z) - 0.55);
  float d = min(posts, min(rings, diag));
  d = max(d, abs(q.y - 7.2) - 7.4);
  // service arm, swings back before ignition
  float armEnd = mix(-3.85, -0.9, uArm);
  float arm = sdBox(q - vec3(armEnd * 0.5 - 0.3, 9.0, 0.0), vec3(abs(armEnd) * 0.5 - 0.25, 0.14, 0.22));
  return min(d, arm);
}
float mapObj(vec3 p, out float m) {
  float d = sdRocket(toRocket(p), m);
  float deck = sdBox(p - vec3(PAD.x, 6.35, PAD.z), vec3(3.4, 0.35, 3.4));
  vec3 cp = vec3(abs(p.x - PAD.x) - 1.55, p.y - DECK - 0.45, abs(p.z - PAD.z) - 1.55);
  deck = min(deck, sdBox(cp, vec3(0.16, 0.45, 0.16)));           // hold-down clamps
  if (deck < d) { d = deck; m = 5.0; }
  float tw = sdTower(p);
  if (tw < d) { d = tw; m = 6.0; }
  return d;
}
float mapD(vec3 p) { float m; return mapObj(p, m); }
vec3 objNormal(vec3 p) {
  const vec2 k = vec2(1, -1);
  float e = 0.002;
  return normalize(k.xyy * mapD(p + k.xyy * e) + k.yyx * mapD(p + k.yyx * e) + k.yxy * mapD(p + k.yxy * e) + k.xxx * mapD(p + k.xxx * e));
}
vec2 boxHit(vec3 ro, vec3 rd, vec3 lo, vec3 hi) {
  vec3 inv = 1.0 / rd;
  vec3 a = (lo - ro) * inv, b = (hi - ro) * inv;
  vec3 tmin = min(a, b), tmax = max(a, b);
  return vec2(max(max(tmin.x, tmin.y), max(tmin.z, 0.0)), min(tmax.x, min(tmax.y, tmax.z)));
}
float objTop() { return max(21.5, uRocket.y + 11.0); }
bool traceObj(vec3 ro, vec3 rd, float tMax, out float tHit, out float mat) {
  vec2 bb = boxHit(ro, rd, vec3(-4.0, 5.9, 8.0), vec3(6.0, objTop(), 16.0));
  if (bb.x > bb.y || bb.x > tMax) return false;
  float t = bb.x;
  for (int i = 0; i < 110; i++) {
    float d = mapObj(ro + rd * t, mat);
    if (d < 0.0015 * t) { tHit = t; return true; }
    t += d * 0.9;
    if (t > min(bb.y, tMax)) break;
  }
  return false;
}
float objShadow(vec3 ro, vec3 rd) {
  vec2 bb = boxHit(ro, rd, vec3(-4.0, 5.9, 8.0), vec3(6.0, objTop(), 16.0));
  if (bb.x > bb.y) return 1.0;
  float t = max(bb.x, 0.05), s = 1.0;
  for (int i = 0; i < 40; i++) {
    float d = mapD(ro + rd * t);
    s = min(s, 10.0 * d / t);
    if (s < 0.01) return 0.0;
    t += clamp(d, 0.05, 0.8);
    if (t > bb.y) break;
  }
  return clamp(s, 0.0, 1.0);
}

/* ------------------------------------------------------------------- sky */
float blob(vec3 d, vec3 c, float s) { float a = acos(clamp(dot(d, normalize(c)), -1.0, 1.0)); return exp(-a * a / (s * s)); }
vec3 stars(vec3 d, float scale, float density, float seed) {
  vec3 a = abs(d); vec2 uv; float face;
  if (a.x > a.y && a.x > a.z) { uv = d.yz / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y > a.z) { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }
  vec2 g = uv * scale, id = floor(g), f = fract(g);
  vec3 key = vec3(id, face * 131.0 + seed);
  float h = hash13(key);
  if (h > density) return vec3(0);
  vec2 pos = 0.2 + 0.6 * vec2(hash13(key + 17.0), hash13(key + 41.0));
  float r = length(f - pos) * uF / scale;
  float b = pow(hash13(key + 7.0), 9.0) * 4.0 + 0.12;
  float tw = 0.7 + 0.3 * sin(uTime * (0.7 + 2.5 * hash13(key + 3.0)) + h * 50.0);
  return blackbody(mix(3200.0, 14000.0, pow(hash13(key + 11.0), 1.4))) * (exp(-r * r / 0.9) + 0.025 * exp(-r / 2.0) * b) * b * tw;
}
vec3 skyBase(vec3 d) {
  vec3 c = vec3(0.0022, 0.002, 0.0065);
  vec3 q = d * 2.2;
  float w = fbm(q * 1.2 + vec3(0.0, uTime * 0.004, 0.0), 4);
  float n = fbm(q * 2.0 + w * 1.9, 6);
  float hue = fbm(q * 1.4 + 11.0, 3);
  float dens = pow(smoothstep(0.36, 0.86, n), 1.5);
  vec3 violet = mix(vec3(0.10, 0.03, 0.24), vec3(0.24, 0.06, 0.26), hue);
  vec3 teal = vec3(0.01, 0.09, 0.14);
  vec3 r = uCamMat[0], u = uCamMat[1], f = uCamMat[2];
  float m1 = blob(d, f + r * 0.2 + u * 0.35, 0.65), m2 = blob(d, f - r * 0.9 + u * 0.1, 0.5), m3 = blob(d, f + r * 1.1 - u * 0.1, 0.5);
  c += dens * (violet * m1 + teal * m2 + violet * m3 * 0.6 + teal * m3 * 0.4);
  c += pow(smoothstep(0.62, 0.92, n), 3.0) * vec3(0.5, 0.3, 0.85) * m1 * 0.3;
  c *= 1.0 - 0.75 * smoothstep(0.62, 0.92, ridged(q * 3.0 + 5.0, 4)) * clamp(m1 + m2, 0.0, 1.0);
  float lat = asin(clamp(dot(d, normalize(vec3(0.42, 0.80, -0.43))), -1.0, 1.0));
  c += exp(-lat * lat / 0.025) * (0.4 + 0.9 * fbm(d * 7.0, 4)) * vec3(0.025, 0.021, 0.028);
  c += stars(d, 40.0, 0.11, 1.0) * 0.9 + stars(d, 110.0, 0.09, 2.0) * 0.5 + stars(d, 260.0, 0.08, 3.0) * 0.26;
  return c;
}
// a sphere in the sky: angular radius ang, centre direction c; returns colour + coverage
vec4 skyPlanet(vec3 rd, vec3 c, float ang, int kind, out float tP) {
  float r = sin(ang);
  float b = dot(rd, c), disc = b * b - (1.0 - r * r);
  tP = 1e9;
  vec3 L = normalize(uSun * 1.2 + (uSun - c) * 0.9);
  vec4 res = vec4(0);
  // thin atmosphere halo just outside the limb
  float dang = acos(clamp(b, -1.0, 1.0));
  if (kind != 2) {
    float hl = exp(-max(dang - ang, 0.0) / (ang * 0.06)) * step(ang, dang) * smoothstep(-0.3, 0.6, dot(normalize(rd - c * b), L));
    res.rgb += hl * (kind == 0 ? vec3(0.25, 0.55, 1.0) : vec3(0.6, 0.25, 0.1)) * 0.5;
  }
  if (disc < 0.0) return res;
  float t = b - sqrt(disc);
  tP = t;
  vec3 n = (rd * t - c) / r;
  float ndl = dot(n, L);
  float diff = smoothstep(-0.08, 0.6, ndl) * pow(clamp(ndl + 0.1, 0.0, 1.0), 0.6);
  // body-fixed frame
  mat3 B = basis(c);
  vec3 tn = vec3(dot(n, B[0]), dot(n, B[1]), dot(n, B[2]));
  float sp = uTime * 0.012;
  tn.xz = mat2(cos(sp), -sin(sp), sin(sp), cos(sp)) * tn.xz;
  vec3 alb, emi = vec3(0);
  if (kind == 0) {         // ice moon
    float lat2 = tn.y + 0.12 * fbm(tn * 3.0, 4);
    float bands = noise(vec3(lat2 * 9.0, 0.0, 0.0));
    float cracks = smoothstep(0.86, 0.97, ridged(tn * 4.0, 5));
    alb = vec3(0.62, 0.78, 0.92) * (0.75 + 0.3 * bands);
    alb = mix(alb, vec3(0.05, 0.22, 0.45), cracks * 0.7);
  } else if (kind == 1) {  // rust planet
    float nn = fbm(tn * 4.0, 5);
    alb = vec3(0.55, 0.2, 0.09) * (0.6 + 0.6 * nn);
    alb *= 1.0 - 0.5 * smoothstep(0.85, 0.95, ridged(tn * 3.0 + 1.0, 4));
    alb = mix(alb, vec3(0.78, 0.74, 0.72), smoothstep(0.82, 0.92, abs(tn.y)));
  } else {                 // lava world
    alb = vec3(0.1, 0.07, 0.07) * (0.6 + 0.5 * fbm(tn * 5.0, 4));
    float cr = smoothstep(0.78, 0.95, ridged(tn * 3.5, 5));
    emi = cr * vec3(3.4, 0.95, 0.12) * (0.8 + 0.2 * sin(uTime * 1.3 + tn.x * 9.0));
  }
  vec3 col = alb * (diff * KEY * 0.9 + vec3(0.03, 0.035, 0.07)) + emi * (1.0 - 0.6 * diff);
  if (kind != 2) col += pow(clamp(1.0 - dot(n, -rd), 0.0, 1.0), 2.5) * smoothstep(-0.3, 0.5, ndl) * (kind == 0 ? vec3(0.25, 0.55, 0.95) : vec3(0.35, 0.12, 0.06));
  float edge = clamp((r - length(rd * dot(rd, c) - c)) / (r * 0.01 + 1e-4), 0.0, 1.0);
  return vec4(col, edge);
}

vec3 sky(vec3 rd, out float holeTrans) {
  // black hole: lensed sky behind it, the disk in front
  vec3 dir;
  float tr;
  vec3 col = traceHole(-uSun * uHoleD, rd, uHoleN, uTime, dir, tr);
  holeTrans = tr;
  vec3 c = skyBase(dir) * tr + col;
  // planets (nearer than the hole: drawn over it)
  float tP;
  vec4 mars = skyPlanet(rd, uMarsDir, 0.032, 1, tP);
  c = mix(c + mars.rgb * (1.0 - mars.a), mars.rgb, mars.a);
  vec4 lava = skyPlanet(rd, uLavaDir, 0.045, 2, tP);
  c = mix(c, lava.rgb, lava.a);
  // the ringed ice moon
  float angM = 0.115, rM = sin(angM);
  vec3 ringN = normalize(uCamMat[1] * 0.96 + uCamMat[2] * 0.26 + uCamMat[0] * 0.28);
  float tR = dot(uMoonDir, ringN) / dot(rd, ringN);
  vec3 q = rd * tR - uMoonDir;
  float rho = length(q) / rM;
  float bands = noise(vec3(rho * 18.0, 0.0, 0.0)) * 0.6 + noise(vec3(rho * 55.0, 1.0, 0.0)) * 0.4;
  float rd_ = smoothstep(1.32, 1.42, rho) * (1.0 - smoothstep(2.25, 2.42, rho)) * (0.35 + 0.75 * bands);
  rd_ *= 1.0 - 0.85 * exp(-pow((rho - 1.86) / 0.035, 2.0));
  rd_ = tR > 0.0 ? clamp(rd_ * 0.85, 0.0, 0.92) : 0.0;
  vec3 L = normalize(uSun * 1.2 + (uSun - uMoonDir) * 0.9);
  // planet shadow on the ring
  vec3 pr = q;
  float bb = dot(pr, L), cc = dot(pr, pr) - rM * rM;
  float sh = (bb < 0.0 && bb * bb - cc > 0.0) ? 0.15 : 1.0;
  vec3 ringCol = vec3(1.25, 0.95, 0.75) * (0.55 + 0.45 * bands) * (0.15 + 0.85 * max(dot(ringN, L) * sign(dot(ringN, -rd)) * 0.5 + 0.5, 0.3)) * KEY * 0.32 * sh;
  vec4 moon = skyPlanet(rd, uMoonDir, angM, 0, tP);
  if (moon.a > 0.0) {
    // the ring's shadow on the moon
    vec3 ps = rd * tP - uMoonDir;
    float ts = -dot(ps, ringN) / dot(L, ringN);
    float rs = length(ps + L * ts) / rM;
    float rsd = smoothstep(1.32, 1.42, rs) * (1.0 - smoothstep(2.25, 2.42, rs));
    if (ts > 0.0) moon.rgb *= 1.0 - 0.7 * rsd;
  }
  bool ringFront = tR < tP;
  if (!ringFront) c = mix(c, ringCol, rd_);
  c = mix(c + moon.rgb * (1.0 - moon.a), moon.rgb, moon.a);
  if (ringFront) c = mix(c, ringCol, rd_);
  return c;
}
// cheap environment for reflections
vec3 env(vec3 r) {
  vec3 c = mix(vec3(0.015, 0.012, 0.03), vec3(0.03, 0.02, 0.06), r.y * 0.5 + 0.5);
  c += KEY * (pow(max(dot(r, uSun), 0.0), 18.0) * 1.6 + pow(max(dot(r, uSun), 0.0), 3.0) * 0.12);
  return c;
}

/* ---------------------------------------------------------------- lights */
vec3 nozzle() { return uRocket.xyz + vec3(-sin(uRocket.w), cos(uRocket.w), 0.0) * -1.6; }
vec3 flameLight(vec3 p, vec3 n) {
  vec3 lp = nozzle();
  vec3 l = lp - p;
  float d2 = dot(l, l);
  float fl = uFlame * (0.85 + 0.15 * noise(vec3(uTime * 12.0, 0.0, 0.0)));
  return vec3(6.5, 2.7, 0.75) * fl * max(dot(n, normalize(l)), 0.0) * 14.0 / (14.0 + d2);
}
vec3 beacons(vec3 p, vec3 n) {
  float on = step(0.5, fract(uTime * 0.7));
  vec3 a = vec3(3.0, DECK + 0.25, 8.8) - p, b = vec3(-3.0, DECK + 0.25, 8.8) - p, c = vec3(4.9, DECK + 14.7, 12.0) - p;
  vec3 s = vec3(0);
  s += max(dot(n, normalize(a)), 0.0) / (1.0 + dot(a, a) * 2.0);
  s += max(dot(n, normalize(b)), 0.0) / (1.0 + dot(b, b) * 2.0);
  s += max(dot(n, normalize(c)), 0.0) / (1.0 + dot(c, c) * 2.0);
  return s * vec3(3.0, 0.15, 0.08) * on;
}

/* ---------------------------------------------------------------- shading */
vec3 shadeTerrain(vec3 p, vec3 n, vec3 rd) {
  vec3 vox = floor(p - n * 0.01);
  vec2 uv = n.y != 0.0 ? p.xz : (n.x != 0.0 ? p.zy : p.xy);
  vec2 tx = floor(fract(uv) * 8.0);
  float H = colHeight(vox.xz);
  float depth = H - 1.0 - vox.y;
  float h1 = hash13(vox);
  float h2 = hash13(vox * 8.0 + vec3(tx, n.x * 3.0 + n.z * 5.0 + 1.0));
  float strata = noise(vec3(vox.y * 0.35, vox.x * 0.03, vox.z * 0.03));
  vec3 rock = mix(vec3(0.085, 0.075, 0.10), vec3(0.15, 0.11, 0.12), strata);
  vec3 alb = rock * (0.75 + 0.35 * h1) * (0.8 + 0.32 * h2);
  if (depth < 0.5) {
    alb = mix(alb, vec3(0.30, 0.27, 0.34) * (0.8 + 0.3 * h2), n.y > 0.5 ? 1.0 : smoothstep(0.62, 0.9, fract(uv.y)));
  }
  vec3 emi = vec3(0);
  if (h1 > 0.962 && h2 > 0.7 && depth > 0.5) {
    emi = (hash13(vox + 5.0) > 0.5 ? vec3(0.2, 1.6, 2.0) : vec3(1.6, 0.35, 2.0)) * (0.7 + 0.3 * sin(uTime * 2.0 + h1 * 40.0));
    alb = vec3(0.5);
  }
  // seams between blocks
  vec2 fu = fract(uv);
  float seam = smoothstep(0.0, 0.035, min(min(fu.x, 1.0 - fu.x), min(fu.y, 1.0 - fu.y)));
  alb *= 0.6 + 0.4 * seam;
  // ambient occlusion: deep faces and corners next to taller columns are darker
  float ao = 1.0;
  if (n.y > 0.5) {
    vec2 c = vox.xz;
    ao -= 0.35 * step(H, colHeight(c + vec2(1, 0))) * smoothstep(0.5, 1.0, fu.x);
    ao -= 0.35 * step(H, colHeight(c - vec2(1, 0))) * smoothstep(0.5, 0.0, fu.x);
    ao -= 0.35 * step(H, colHeight(c + vec2(0, 1))) * smoothstep(0.5, 1.0, fu.y);
    ao -= 0.35 * step(H, colHeight(c - vec2(0, 1))) * smoothstep(0.5, 0.0, fu.y);
  } else {
    ao = mix(0.4, 1.0, smoothstep(H - 8.0, H, p.y));
  }
  ao = clamp(ao, 0.25, 1.0);
  // key light from the disk, with ray-traced shadows (terrain + objects)
  float ndl = max(dot(n, uSun), 0.0);
  float sh = 0.0;
  if (ndl > 0.0) {
    float ts; vec3 tn;
    vec3 so = p + n * 0.02;
    sh = traceTerrain(so, uSun, 70.0, ts, tn) ? 0.0 : 1.0;
    if (sh > 0.0) sh = objShadow(so, uSun);
  }
  vec3 fillDir = normalize(-uCamMat[2] + uCamMat[1] * 0.7 - uCamMat[0] * 0.35);
  vec3 light = KEY * ndl * sh * 0.8 + vec3(0.05, 0.045, 0.11) * ao * (0.55 + 0.45 * n.y) + flameLight(p, n) * ao + beacons(p, n)
             + vec3(0.30, 0.28, 0.52) * max(dot(n, fillDir), 0.0) * ao * 0.45;
  return alb * light + emi;
}

vec3 shadeObj(vec3 p, vec3 n, vec3 rd, float mat) {
  vec3 q = toRocket(p);
  vec3 alb = vec3(0.5);
  float rough = 0.5, metal = 0.0;
  vec3 emi = vec3(0);
  if (mat < 2.5) {                          // body / nose
    alb = vec3(0.86, 0.87, 0.9);
    float ang = atan(q.z, q.x);
    if (q.y > 6.3 && q.y < 7.0) alb = mod(floor(ang / (PI * 0.5)), 2.0) < 0.5 ? vec3(0.03) : alb;   // roll pattern
    if ((q.y > 5.85 && q.y < 6.1) || (q.y > 1.3 && q.y < 1.5)) alb = vec3(0.03);
    if (mat > 1.5) alb = vec3(0.62, 0.05, 0.08);
    // porthole facing the camera
    vec2 w = vec2(q.x, q.y - 4.9);
    float wr = length(w);
    if (q.z < 0.0 && wr < 0.42) {
      if (wr < 0.32) { alb = vec3(0.02); emi = vec3(0.15, 0.8, 1.2) * (1.2 - wr * 2.0); rough = 0.05; }
      else { alb = vec3(0.12); metal = 1.0; rough = 0.3; }
    }
    rough = mat > 1.5 ? 0.35 : 0.28;
  } else if (mat < 3.5) { alb = vec3(0.55, 0.04, 0.07); rough = 0.4; }
  else if (mat < 4.5) {                     // engine bell
    alb = vec3(0.09, 0.085, 0.09); metal = 1.0; rough = 0.35;
    emi = vec3(3.0, 1.0, 0.25) * uFlame * smoothstep(-0.2, -0.85, q.y);
  } else if (mat < 5.5) {                   // pad
    alb = vec3(0.30, 0.31, 0.34) * (0.85 + 0.15 * noise(p * 3.0));
    if (abs(n.y) < 0.5 && p.y < DECK - 0.05) {
      float s = mod(floor((p.x + p.z + p.y) * 1.6), 2.0);
      alb = s < 0.5 ? vec3(0.8, 0.55, 0.04) : vec3(0.03);
    }
    rough = 0.6;
  } else {                                  // gantry
    alb = vec3(0.16, 0.06, 0.04); metal = 0.6; rough = 0.55;
    if (p.y > DECK + 14.4) emi = vec3(4.0, 0.2, 0.1) * step(0.5, fract(uTime * 0.7));
  }
  // materialising glow
  emi += vec3(0.3, 1.6, 2.4) * exp(-abs(q.y - uReveal) * 7.0) * step(uReveal, 11.0) * step(mat, 4.5);
  // lighting
  float ndl = max(dot(n, uSun), 0.0);
  float sh = 1.0;
  if (ndl > 0.0) {
    float ts; vec3 tn;
    sh = traceTerrain(p + n * 0.03, uSun, 70.0, ts, tn) ? 0.0 : 1.0;
    if (mat > 4.5 && sh > 0.0) sh = objShadow(p + n * 0.05, uSun);
  }
  vec3 v = -rd, h = normalize(uSun + v);
  float spec = pow(max(dot(n, h), 0.0), mix(8.0, 180.0, 1.0 - rough)) * (1.0 - rough) * 1.4;
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 f0 = mix(vec3(0.04), alb, metal);
  vec3 diffC = alb * (1.0 - metal);
  vec3 refl = env(reflect(rd, n)) * mix(f0, vec3(1), fres) * (1.0 - rough * 0.7);
  vec3 fillDir = normalize(-uCamMat[2] + uCamMat[1] * 0.7 - uCamMat[0] * 0.35);
  float fill = max(dot(n, fillDir), 0.0);
  float ndv = max(dot(n, v), 0.0);
  vec3 rim = KEY * pow(1.0 - ndv, 3.0) * smoothstep(-0.2, 0.9, dot(rd, uSun)) * 1.1 * sh;
  vec3 col = diffC * (KEY * ndl * sh * 0.8 + vec3(0.06, 0.05, 0.12) * (0.6 + 0.4 * n.y) + vec3(0.42, 0.40, 0.72) * fill * 0.55) + KEY * spec * sh * mix(vec3(1), alb, metal) + rim * mix(vec3(1), alb, 0.3);
  col += diffC * (flameLight(p, n) + beacons(p, n)) + refl + emi;
  return col;
}

/* ------------------------------------------------------------- volumetrics */
float smokeDensity(vec3 p) {
  vec2 d = p.xz - PAD.xz;
  float rh = length(d);
  float R = 3.0 + 15.0 * smoothstep(0.0, 9.0, uIgn);
  float env = smoothstep(R + 4.0, R - 3.0, rh) * exp(-max(p.y - DECK, 0.0) / (0.9 + 0.17 * rh)) * smoothstep(5.8, 6.8, p.y);
  env *= smoothstep(1.2, 3.2, rh);                       // the exhaust blows a clear hole under the rocket
  vec3 flow = vec3(normalize(d + 1e-3) * uTime * 0.8, -uTime * 0.5).xzy;
  float n = fbm(p * 0.45 - flow * 0.35 + vec3(0.0, -uTime * 0.25, 0.0), 5);
  float dens = env * smoothstep(0.44, 0.8, n) * 1.15 * uSmoke;
  // exhaust trail below the climbing rocket
  float rb = uRocket.y - 1.6;
  float wdt = 0.5 + 0.11 * max(rb - p.y, 0.0);
  float rr = length(p.xz - uRocket.xz - vec2(-sin(uRocket.w), 0.0) * max(p.y - DECK, 0.0) * 0.0);
  dens += exp(-rr * rr / (wdt * wdt)) * step(p.y, rb) * smoothstep(0.3, 0.7, n) * 1.6 * uTrail;
  // idle venting near the base
  float vent = exp(-dot(p - vec3(1.2, 8.5, 11.0), p - vec3(1.2, 8.5, 11.0)) / 2.0) * smoothstep(0.4, 0.7, n) * uVent;
  return dens + vent;
}
vec4 marchSmoke(vec3 ro, vec3 rd, float tMax, float jitter) {
  float top = max(DECK + 16.0, uRocket.y);
  vec2 bb = boxHit(ro, rd, vec3(-24.0, 5.8, -8.0), vec3(24.0, top, 32.0));
  if (bb.x > bb.y || uSmoke + uTrail + uVent < 0.01) return vec4(0, 0, 0, 1);
  float t0 = bb.x, t1 = min(bb.y, tMax);
  if (t1 <= t0) return vec4(0, 0, 0, 1);
  const int N = 36;
  float dt = (t1 - t0) / float(N);
  float T = 1.0;
  vec3 L = vec3(0);
  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + jitter) * dt);
    float d = smokeDensity(p);
    if (d < 0.004) continue;
    vec3 lp = nozzle() - p;
    float fl = uFlame * 16.0 / (16.0 + dot(lp, lp));
    // self-shadowing: how much smoke lies between this point and the fire / the disk
    float occF = exp(-smokeDensity(p + normalize(lp) * 1.4) * 2.2);
    float occK = exp(-smokeDensity(p + uSun * 1.6) * 1.8);
    vec3 lit = vec3(0.02, 0.02, 0.035) + vec3(5.0, 2.2, 0.6) * fl * 0.3 * occF + KEY * 0.16 * occK;
    float a = 1.0 - exp(-d * dt * 1.1);
    L += T * a * lit;
    T *= 1.0 - a;
    if (T < 0.02) break;
  }
  return vec4(L, T);
}
vec3 marchFlame(vec3 ro, vec3 rd, float tMax, float jitter) {
  if (uFlame < 0.01) return vec3(0);
  vec3 lro = toRocket(ro);
  float c = cos(uRocket.w), s = sin(uRocket.w);
  vec3 lrd = vec3(c * rd.x + s * rd.y, -s * rd.x + c * rd.y, rd.z);
  float L = 13.0;
  vec2 bb = boxHit(lro, lrd, vec3(-3.2, -0.8 - L, -3.2), vec3(3.2, -0.6, 3.2));
  if (bb.x > bb.y) return vec3(0);
  float t1 = min(bb.y, tMax);
  if (t1 <= bb.x) return vec3(0);
  const int N = 28;
  float dt = (t1 - bb.x) / float(N);
  vec3 e = vec3(0);
  for (int i = 0; i < N; i++) {
    float t = bb.x + (float(i) + jitter) * dt;
    vec3 q = lro + lrd * t;
    vec3 wp = ro + rd * t;
    if (wp.y < DECK + 0.02) continue;
    float yy = -(q.y + 0.8);
    if (yy < 0.0) continue;
    float rr = length(q.xz);
    float w = 0.42 + 0.16 * yy;
    float tb = fbm(vec3(q.xz * 1.6, yy * 0.9 - uTime * 9.0), 3);
    float core = exp(-pow(rr / (w * 0.42), 2.0)) * exp(-yy / 3.2);
    float dia = pow(0.5 + 0.5 * cos(yy * 3.3), 6.0) * exp(-yy / 2.5);
    float mid = exp(-pow(rr / w, 2.0)) * exp(-yy / 5.5) * (0.4 + 0.9 * tb);
    float outer = exp(-pow(rr / (w * 1.6), 2.0)) * exp(-yy / 7.0) * (0.3 + 0.9 * tb);
    e += (core * (1.0 + dia) * vec3(3.0, 3.2, 4.2) + mid * vec3(4.2, 1.7, 0.4) + outer * vec3(1.2, 0.3, 0.06)) * dt;
  }
  // exhaust hitting the deck spreads out in a sheet of fire
  float lift = uRocket.y - (DECK + 0.8);
  float splash = smoothstep(9.0, 1.5, lift);
  if (splash > 0.0) {
    vec2 sb = boxHit(ro, rd, vec3(-12.0, DECK, PAD.z - 12.0), vec3(12.0, DECK + 1.6, PAD.z + 12.0));
    if (sb.x < sb.y && sb.x < tMax) {
      float te = min(sb.y, tMax);
      float sdt = (te - sb.x) / 8.0;
      for (int i = 0; i < 8; i++) {
        vec3 p = ro + rd * (sb.x + (float(i) + jitter) * sdt);
        float rh = length(p.xz - PAD.xz);
        float tb = fbm(vec3(p.xz * 0.7 - normalize(p.xz - PAD.xz + 1e-3) * uTime * 3.0, uTime), 3);
        float d = exp(-pow((p.y - DECK - 0.35) / 0.4, 2.0)) * exp(-rh / 4.0) * (0.3 + tb);
        e += d * vec3(4.0, 1.6, 0.35) * sdt * splash;
      }
    }
  }
  float fl = 0.85 + 0.15 * noise(vec3(uTime * 14.0, 3.0, 0.0));
  return e * uFlame * fl;
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec3 rd = normalize(uCamMat * vec3((px - 0.5 * uRes) / uF, 1.0));
  vec3 ro = uCamPos;
  float jitter = hash13(vec3(px, floor(uTime * 60.0)));
  float tT, tO = 1e9, mat;
  vec3 nT;
  bool hitT = traceTerrain(ro, rd, 260.0, tT, nT);
  if (!hitT) tT = 1e9;
  bool hitO = traceObj(ro, rd, tT, tO, mat);
  vec3 col;
  float tHit;
  if (hitO) {
    vec3 p = ro + rd * tO;
    col = shadeObj(p, objNormal(p), rd, mat);
    tHit = tO;
  } else if (hitT) {
    vec3 p = ro + rd * tT;
    col = shadeTerrain(p, nT, rd);
    // aerial perspective: distant ridges fade into a violet haze
    float fog = 1.0 - exp(-max(tT - 25.0, 0.0) * 0.012);
    col = mix(col, vec3(0.03, 0.022, 0.06), fog);
    tHit = tT;
  } else {
    float ht;
    col = sky(rd, ht);
    tHit = 1e9;
  }
  vec4 sm = marchSmoke(ro, rd, tHit, jitter);
  vec3 fl = marchFlame(ro, rd, tHit, jitter);
  col = col * sm.a + sm.rgb + fl * (0.35 + 0.65 * sm.a);
  o = vec4(col, 1.0);
}
`;

  /* ------------------------------------------------------------- JS side */
  const v3 = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; },
  };
  const { add, sub, mul, cross, norm } = v3;
  function camBasis(pos, target) {
    const f = norm(sub(target, pos));
    const r = norm(cross([0, 1, 0], f));
    const u = cross(f, r);
    return { r, u, f };
  }
  // fixed sky layout, set from the resting camera so the composition holds
  const CAM0 = [-6.5, 9.6, -16.5], TGT0 = [-6.8, 15.2, 12];
  const B0 = camBasis(CAM0, TGT0);
  const skyDir = (x, y) => norm(add(B0.f, add(mul(B0.r, x), mul(B0.u, y))));
  const SUN = skyDir(0.40, 0.21);
  const MOON = skyDir(0.98, 0.40), MARS = skyDir(-0.12, 0.47), LAVA = skyDir(0.56, 0.63);
  // disk normal: about 7 degrees off edge-on, rolled a little
  const holeN = (() => {
    let up = norm(sub(B0.u, mul(SUN, SUN[1] * 0)));
    up = norm(sub(up, mul(SUN, up[0] * SUN[0] + up[1] * SUN[1] + up[2] * SUN[2])));
    const right = cross(up, SUN);
    const roll = (-11 * Math.PI) / 180, inc = (7 * Math.PI) / 180;
    const u2 = add(mul(up, Math.cos(roll)), mul(right, Math.sin(roll)));
    return norm(sub(mul(u2, Math.cos(inc)), mul(SUN, Math.sin(inc))));
  })();

  const P = 30; // launch cycle, seconds
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function launchState(t) {
    const c = ((t % P) + P) % P;
    const lift = c > 11 ? 0.55 * (c - 11) ** 2 : 0;
    const shake = c > 9 && c < 14 ? (1 - ss(11, 14, c)) * 0.04 : 0;
    return {
      reveal: c < 2.2 ? -1.2 + 12.2 * ss(0, 2.2, c) : 99,
      arm: ss(7.5, 9.2, c),
      flame: lift > 170 ? 0 : ss(9, 10.6, c),
      lift: Math.min(lift, 400),
      tilt: 0.07 * ss(15, 26, c),
      smoke: ss(9, 12, c) * (1 - ss(19, 29.5, c)),
      trail: ss(11, 13, c) * (1 - ss(21, 29.5, c)),
      ign: Math.max(c - 9, 0),
      vent: ss(2, 3, c) * (1 - ss(8.5, 9.5, c)),
      shake,
    };
  }

  let mouseX = 0, mouseY = 0, mx = 0, my = 0;
  stage.addEventListener("pointermove", (e) => {
    const r = stage.getBoundingClientRect();
    mouseX = (e.clientX - r.left) / r.width - 0.5;
    mouseY = (e.clientY - r.top) / r.height - 0.5;
  }, { passive: true });
  stage.addEventListener("pointerleave", () => { mouseX = 0; mouseY = 0; }, { passive: true });

  const hud = document.getElementById("aeroHud");
  let fpsT = 0, fpsN = 0;

  // ?aerot=12 holds the launch loop at that second (for checking a moment of the loop)
  const hold = new URLSearchParams(location.search).get("aerot");
  function uniforms(set, t, s) {
    if (hold !== null && !isNaN(+hold)) set("uTime", (t = +hold));
    mx += (mouseX - mx) * 0.05;
    my += (mouseY - my) * 0.05;
    const L = launchState(t);
    const rocketY = 6.7 + 0.8 + L.lift;
    // camera drifts slowly, follows the climb, and shakes at ignition
    const sh = L.shake ? [Math.sin(t * 61) * L.shake, Math.sin(t * 47 + 1) * L.shake, 0] : [0, 0, 0];
    const pos = add(add(CAM0, [Math.sin(t * 0.07) * 1.2 - mx * 2.2, Math.sin(t * 0.05) * 0.35 - my * 0.8, Math.sin(t * 0.04) * 0.8]), sh);
    const tgt = add(TGT0, [-mx * 1.5, Math.min(L.lift * 0.1, 4.5) - my * 1.2, 0]);
    const B = camBasis(pos, tgt);
    set("uCamPos", pos);
    set("uCamMat", [...B.r, ...B.u, ...B.f]);
    set("uF", s.h / (2 * Math.tan((52 * Math.PI) / 360)));
    set("uSun", SUN);
    set("uMoonDir", MOON);
    set("uMarsDir", MARS);
    set("uLavaDir", LAVA);
    set("uHoleN", holeN);
    set("uHoleD", 24);
    set("uDiskIn", 3.6);
    set("uDiskOut", 15);
    set("uHoleStyle", 1);
    set("uDiskGain", 1.35);
    set("uRocket", 0, rocketY, 12, L.tilt);
    set("uFlame", L.flame);
    set("uArm", L.arm);
    set("uReveal", L.reveal);
    set("uSmoke", L.smoke);
    set("uTrail", L.trail);
    set("uIgn", L.ign);
    set("uVent", L.vent);
    if (hud) {
      fpsN++;
      if (t - fpsT > 1) {
        hud.textContent = `REAL-TIME · ${s.w}×${s.h} · ${Math.round(fpsN / (t - fpsT))} FPS`;
        fpsT = t;
        fpsN = 0;
      }
    }
  }

  let scene;
  try {
    scene = new QGL.Scene({
      canvas,
      hole: true,
      fragment: FRAG,
      watch: stage,
      maxScale: 2,
      startScale: 0.6,
      minScale: 0.3,
      timeOffset: 10.4,     // also the frame shown with reduced motion: just after liftoff
      post: { exposure: 1.3, bloom: 0.5, vignette: 0.32 },
      uniforms,
      onFail: fail,
    });
  } catch (e) {
    console.warn("[quasoria] live Aerospace scene unavailable, showing the still:", e.message);
    return;
  }
  function fail() {
    stage.classList.remove("live");
    if (hud) hud.textContent = "";
  }
  try {
    scene.start();
  } catch (e) {
    console.warn("[quasoria] live Aerospace scene failed, showing the still:", e.message);
    return fail();
  }
  window.QAeroGL = scene;
  stage.classList.add("live");
})();
