#!/usr/bin/env python3
"""Art for the launcher's Aerospace section, rendered entirely from code (no image inputs).

Scene: a white rocket lifts off a hazard-striped launch pad on a voxel cliff, under a
Schwarzschild black hole whose accretion disk lights everything orange-gold. Next to it are
a ringed ice moon, a rust-red planet, a lava world, a supernova, a spiral galaxy, the
Milky Way and violet/teal nebulae.

The black hole is ray traced. Every pixel's light ray is integrated through curved space
(x'' = -3/2 h^2 x / r^5, the exact orbit equation for light around a Schwarzschild mass),
so the disk's far side bends up over and under the shadow, a photon ring forms, and the sky
behind is lensed. The disk shows Doppler beaming and gravitational redshift. Everything is in
linear HDR with bloom, an ACES tone curve and sRGB at the end.

    python3 scripts/art/aerospace-hero.py                     # assets/aerospace/hero.jpg + card.jpg
    python3 scripts/art/aerospace-hero.py --width 960 --ss 1  # quick preview

Needs numpy and Pillow.
"""
import argparse
import math
import os
import time

import numpy as np
from PIL import Image

F32 = np.float32


# ------------------------------------------------------------------ noise --
def _lattice(ix, iy, iz, seed):
    h = (ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791) ^ (seed * 2654435761 & 0x7FFFFFFF)
    h = (h ^ (h >> 13)) * 1274126177
    h = h ^ (h >> 16)
    return (h & 0xFFFFFF).astype(F32) / F32(0xFFFFFF)


def noise3(x, y, z, seed=0):
    """Value noise in [0, 1]."""
    xi, yi, zi = np.floor(x), np.floor(y), np.floor(z)
    xf, yf, zf = (x - xi).astype(F32), (y - yi).astype(F32), (z - zi).astype(F32)
    xi, yi, zi = xi.astype(np.int64), yi.astype(np.int64), zi.astype(np.int64)
    u, v, w = xf * xf * (3 - 2 * xf), yf * yf * (3 - 2 * yf), zf * zf * (3 - 2 * zf)
    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                wt = (u if dx else 1 - u) * (v if dy else 1 - v) * (w if dz else 1 - w)
                out = out + wt * _lattice(xi + dx, yi + dy, zi + dz, seed)
    return out


def fbm(x, y, z, octaves=5, seed=0, lac=2.03, gain=0.5):
    total, amp, norm = 0, 1.0, 0.0
    for o in range(octaves):
        total = total + amp * noise3(x, y, z, seed + o * 31)
        norm += amp
        amp *= gain
        x, y, z = x * lac + 17.1, y * lac - 9.3, z * lac + 4.7
    return total / norm


def ridged(x, y, z, octaves=5, seed=0):
    total, amp, norm = 0, 1.0, 0.0
    for o in range(octaves):
        n = 1 - np.abs(2 * noise3(x, y, z, seed + o * 57) - 1)
        total = total + amp * n * n
        norm += amp
        amp *= 0.5
        x, y, z = x * 2.1, y * 2.1, z * 2.1
    return total / norm


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def blackbody(t):
    """Approximate black-body colour (linear RGB, max channel ~1) for temperatures in K."""
    t = np.clip(np.asarray(t, dtype=F32) / 100.0, 10, 400)
    r = np.where(t <= 66, 255.0, 329.698727446 * np.power(np.maximum(t - 60, 1e-3), -0.1332047592))
    g = np.where(t <= 66, 99.4708025861 * np.log(t) - 161.1195681661,
                 288.1221695283 * np.power(np.maximum(t - 60, 1e-3), -0.0755148492))
    b = np.where(t >= 66, 255.0, np.where(t <= 19, 0.0, 138.5177312231 * np.log(np.maximum(t - 10, 1e-3)) - 305.0447927307))
    rgb = np.clip(np.stack([r, g, b], -1) / 255.0, 0, 1)
    return np.power(rgb, 2.2).astype(F32)


# ------------------------------------------------------------------ blur ---
def _box(a, r, axis):
    if r < 1:
        return a
    pad = [(0, 0)] * a.ndim
    pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis, dtype=np.float64)
    n = a.shape[axis]
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
    lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(F32)


def blur(a, sigma):
    """Gaussian-like blur: three box passes per axis."""
    r = max(0, int(round((math.sqrt(4 * sigma * sigma + 1) - 1) / 2)))
    for _ in range(3):
        a = _box(_box(a, r, 0), r, 1)
    return a


def resize(a, w, h):
    """Bilinear resize of an (H, W, C) float image."""
    return np.stack([np.asarray(Image.fromarray(a[..., c]).resize((w, h), Image.BILINEAR)) for c in range(a.shape[2])], -1)


def bilinear(img, x, y):
    h, w = img.shape[:2]
    x = np.clip(x, 0, w - 1.001)
    y = np.clip(y, 0, h - 1.001)
    x0, y0 = x.astype(np.int64), y.astype(np.int64)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def over(dst, color, alpha):
    a = alpha[..., None]
    dst *= 1 - a
    dst += color * a


# ------------------------------------------------------------- the scene ---
class Scene:
    def __init__(self, width, ss):
        self.OW, self.OH = width, round(width * 9 / 16)
        self.ss = ss
        self.W, self.H = self.OW * ss, self.OH * ss
        self.f = self.W / (2 * math.tan(math.radians(74) / 2))       # focal length, render px
        self.bx, self.by = 0.635 * self.W, 0.40 * self.H              # where the black hole sits
        self.rng = np.random.default_rng(263)
        # camera: black hole at the origin, disk in the y = 0 plane
        D, inc, roll = 26.0, math.radians(6.5), math.radians(-11)
        self.C = np.array([0.0, D * math.sin(inc), -D * math.cos(inc)])
        fwd = -self.C / np.linalg.norm(self.C)
        right = np.cross([0.0, 1.0, 0.0], fwd)
        right /= np.linalg.norm(right)
        up = np.cross(fwd, right)
        cr, sr = math.cos(roll), math.sin(roll)
        self.fwd, self.right, self.up = fwd, cr * right + sr * up, -sr * right + cr * up
        self.light_px = np.array([self.bx, self.by])   # the disk lights the foreground

    # angular sky coordinates of a camera-space direction (az right, el down), radians
    def sky_coords(self, d):
        x, y, z = d @ self.right, -(d @ self.up), d @ self.fwd
        return np.arctan2(x, z), np.arctan2(y, np.hypot(x, z))

    # ---------------------------------------------------------------- sky --
    def render_sky(self):
        """Unlensed sky on an angular canvas (one px per output-pixel angle)."""
        fa = self.f / self.ss
        self.az0, self.el0 = math.radians(-62), math.radians(-48)
        az1, el1 = math.radians(50), math.radians(52)
        Wc, Hc = int((az1 - self.az0) * fa), int((el1 - self.el0) * fa)
        self.fa = fa
        print(f"  sky canvas {Wc}x{Hc}")

        def dirs(w, h):
            az = self.az0 + (np.arange(w, dtype=F32) + 0.5) / w * (az1 - self.az0)
            el = self.el0 + (np.arange(h, dtype=F32) + 0.5) / h * (el1 - self.el0)
            A, E = np.meshgrid(az, el)
            return np.stack([np.cos(E) * np.sin(A), np.sin(E), np.cos(E) * np.cos(A)], -1).astype(F32)

        # smooth layers at a quarter resolution
        w4, h4 = Wc // 4, Hc // 4
        d = dirs(w4, h4)
        X, Y, Z = d[..., 0], d[..., 1], d[..., 2]
        sky = np.zeros((h4, w4, 3), F32) + np.array([0.0016, 0.0018, 0.0042], F32)
        # Milky Way: a band across the sky with star clouds, a bulge and dark dust lanes
        n_mw = np.array([0.42, 0.80, -0.43], F32)
        n_mw /= np.linalg.norm(n_mw)
        lat = np.arcsin(np.clip(d @ n_mw, -1, 1))
        along = d @ np.array([0.9, -0.3, 0.3], F32)
        clouds = fbm(X * 6, Y * 6, Z * 6, 6, seed=11)
        band = np.exp(-(lat / 0.16) ** 2) * (0.35 + 1.1 * clouds ** 2) * (0.6 + 0.6 * np.exp(-((along - 0.45) / 0.35) ** 2))
        dust = ridged(X * 5 + 3, Y * 5, Z * 5, 5, seed=12)
        lanes = np.exp(-(lat / 0.05) ** 2) * smoothstep(0.45, 0.85, dust) + 0.5 * np.exp(-(lat / 0.12) ** 2) * smoothstep(0.6, 0.9, dust)
        mw = band[..., None] * np.array([0.050, 0.044, 0.040], F32)
        mw *= np.clip(1 - 0.9 * lanes, 0.05, 1)[..., None] * np.array([1.0, 0.85, 0.7], F32) ** lanes[..., None]
        sky += mw
        # emission nebulae: violet/magenta around the black hole's left, teal lower right
        warp = fbm(X * 3, Y * 3, Z * 3, 4, seed=21)
        neb = fbm(X * 4 + warp * 2, Y * 4 + warp, Z * 4, 6, seed=22)
        hue = fbm(X * 2.5, Y * 2.5, Z * 2.5 + 5, 4, seed=23)
        def blob(c, s):
            c = np.array(c, F32) / np.linalg.norm(c)
            return np.exp(-(np.arccos(np.clip(d @ c, -1, 1)) / s) ** 2)
        m1 = blob([-0.28, -0.22, 1.0], 0.55)
        m2 = blob([0.55, 0.30, 1.0], 0.42)
        m3 = blob([-0.9, 0.35, 1.0], 0.45)
        violet = np.array([0.050, 0.012, 0.090], F32)
        magenta = np.array([0.085, 0.010, 0.050], F32)
        teal = np.array([0.006, 0.050, 0.060], F32)
        dens = smoothstep(0.38, 0.85, neb) ** 1.6
        col = violet * (1 - hue[..., None]) + magenta * hue[..., None]
        sky += (dens * m1)[..., None] * col * 1.8
        sky += (dens * m2)[..., None] * teal * 1.6
        sky += (dens * m3)[..., None] * (violet * 0.6 + teal * 0.5) * 1.4
        # dark dust pillars in the violet nebula
        pill = ridged(X * 7, Y * 7 + 2, Z * 7, 5, seed=24)
        sky *= np.clip(1 - 0.8 * (m1 * smoothstep(0.55, 0.9, pill))[..., None], 0, 1)
        sky = resize(sky, Wc, Hc)

        # stars: power-law brightness, black-body colours
        rng = self.rng
        n = int(Wc * Hc / 230)
        sx, sy = rng.uniform(0, Wc - 1, n), rng.uniform(0, Hc - 1, n)
        flux = (rng.pareto(1.7, n) + 1) * 0.010
        flux = np.minimum(flux, 6.0)
        temp = rng.choice([3200, 4200, 5200, 5800, 6800, 8500, 11000, 16000], n, p=[.16, .2, .18, .14, .12, .09, .07, .04])
        cols = blackbody(temp) * flux[:, None].astype(F32)
        stars = np.zeros((Hc, Wc, 3), F32)
        x0, y0 = sx.astype(np.int64), sy.astype(np.int64)
        fx, fy = (sx - x0)[:, None], (sy - y0)[:, None]
        for ox, oy, wt in ((0, 0, (1 - fx) * (1 - fy)), (1, 0, fx * (1 - fy)), (0, 1, (1 - fx) * fy), (1, 1, fx * fy)):
            np.add.at(stars, (np.minimum(y0 + oy, Hc - 1), np.minimum(x0 + ox, Wc - 1)), (cols * wt).astype(F32))
        sky += blur(stars, 0.6) * 1.6 + stars * 0.5
        # a few bright stars with halos and four-point diffraction spikes
        for i in np.argsort(flux)[-14:]:
            self.star_glint(sky, sx[i], sy[i], cols[i] / max(flux[i], 1e-3) * 1.5, 1.2 + flux[i] * 2.0)

        self.galaxy(sky, *self.canvas_xy(math.radians(25), math.radians(-25)), 70 * fa / 1250)
        self.supernova(sky, *self.canvas_xy(math.radians(-14), math.radians(-29)), fa / 1250)
        self.sky = sky

    def canvas_xy(self, az, el):
        return (az - self.az0) * self.fa, (el - self.el0) * self.fa

    @staticmethod
    def star_glint(img, x, y, color, power):
        h, w = img.shape[:2]
        R = int(40 * power)
        x0, x1, y0, y1 = max(0, int(x) - R), min(w, int(x) + R), max(0, int(y) - R), min(h, int(y) + R)
        if x0 >= x1 or y0 >= y1:
            return
        Y, X = np.mgrid[y0:y1, x0:x1].astype(F32)
        dx, dy = X - x, Y - y
        r2 = dx * dx + dy * dy
        halo = 0.9 * np.exp(-r2 / (2 * (1.2 * power) ** 2)) + 0.05 * np.exp(-np.sqrt(r2) / (5 * power))
        spikes = (np.exp(-np.abs(dy) / 0.7) + np.exp(-np.abs(dx) / 0.7)) * np.exp(-np.sqrt(r2) / (11 * power)) * 0.35
        img[y0:y1, x0:x1] += (halo + spikes)[..., None] * color * power * 0.6

    @staticmethod
    def galaxy(img, cx, cy, size):
        R = int(size * 1.6)
        Y, X = np.mgrid[int(cy) - R:int(cy) + R, int(cx) - R:int(cx) + R].astype(F32)
        a = math.radians(32)
        u = ((X - cx) * math.cos(a) + (Y - cy) * math.sin(a)) / size
        v = (-(X - cx) * math.sin(a) + (Y - cy) * math.cos(a)) / (size * 0.42)
        r = np.sqrt(u * u + v * v) + 1e-4
        th = np.arctan2(v, u)
        arms = 0.5 + 0.5 * np.cos(2 * (th - np.log(r) / math.tan(math.radians(16))))
        knots = fbm(u * 9, v * 9, 3.0, 4, seed=41)
        disk = np.exp(-r / 0.28) * (0.25 + 1.4 * arms ** 3 * knots)
        bulge = np.exp(-(r / 0.09) ** 2) * 2.5
        col = disk[..., None] * np.array([0.30, 0.42, 0.75], F32) + bulge[..., None] * np.array([1.0, 0.78, 0.5], F32)
        img[int(cy) - R:int(cy) + R, int(cx) - R:int(cx) + R] += col * 0.22

    def supernova(self, img, cx, cy, k):
        R = int(260 * k)
        Y, X = np.mgrid[int(cy) - R:int(cy) + R, int(cx) - R:int(cx) + R].astype(F32)
        dx, dy = X - cx, Y - cy
        r = np.sqrt(dx * dx + dy * dy) / k
        th = np.arctan2(dy, dx)
        # older remnant shell: filaments on a broken ring
        fil = ridged(np.cos(th) * 3 + 1, np.sin(th) * 3, r / 60, 5, seed=51)
        shell = np.exp(-((r - 170) / 28) ** 2) * fil ** 3
        col = shell[..., None] * (np.array([0.20, 0.035, 0.05], F32) + np.array([0.02, 0.10, 0.12], F32) * fil[..., None]) * 0.9
        # tilted equatorial ring and two faint outer rings (SN 1987A-like)
        u, v = dx / k, dy / k
        a = math.radians(-20)
        ru, rv = u * math.cos(a) + v * math.sin(a), (-u * math.sin(a) + v * math.cos(a)) / 0.45
        ring = np.exp(-((np.hypot(ru, rv) - 26) / 2.5) ** 2) * (0.6 + 0.8 * noise3(ru * 0.4, rv * 0.4, 0.0, seed=52))
        outer = sum(np.exp(-((np.hypot(ru, (rv - o) / 1.0) - 60) / 2.0) ** 2) for o in (-48, 48)) * 0.12
        col += (ring + outer)[..., None] * np.array([0.9, 0.55, 0.75], F32) * 0.5
        img[int(cy) - R:int(cy) + R, int(cx) - R:int(cx) + R] += col
        self.star_glint(img, cx, cy, np.array([1.0, 0.95, 1.1], F32) * 3.0, 4.5 * k)

    # --------------------------------------------------------- black hole --
    def trace(self):
        W, H, ss = self.W, self.H, self.ss
        r_in, r_out = 3.6, 15.0
        img = np.zeros((H * W, 3), F32)
        ys, xs = np.mgrid[0:H, 0:W]
        u = ((xs.ravel() + 0.5) - self.bx) / self.f
        v = ((ys.ravel() + 0.5) - self.by) / self.f
        D = (self.fwd[None] + u[:, None] * self.right[None] - v[:, None] * self.up[None])
        D /= np.linalg.norm(D, axis=1, keepdims=True)
        chunk = 400_000
        t0 = time.time()
        for s in range(0, len(D), chunk):
            idx = np.arange(s, min(len(D), s + chunk))
            img[idx] = self._trace_chunk(D[idx], r_in, r_out)
            print(f"\r  tracing {min(len(D), s + chunk) / len(D):6.1%}  {time.time() - t0:5.0f}s", end="", flush=True)
        print()
        return img.reshape(H, W, 3)

    def _trace_chunk(self, d, r_in, r_out):
        n = len(d)
        out = np.zeros((n, 3), F32)
        trans = np.ones(n, F32)
        p = np.repeat(self.C[None].astype(np.float64), n, 0)
        vel = d.astype(np.float64)
        h2 = np.sum(np.cross(p, vel) ** 2, axis=1)
        alive = np.arange(n)
        def acc(p, h2):
            r2 = np.sum(p * p, axis=1)
            return -1.5 * (h2 / (r2 * r2 * np.sqrt(r2)))[:, None] * p
        a = acc(p, h2)
        for step in range(3000):
            if not len(alive):
                break
            r = np.sqrt(np.sum(p * p, axis=1))
            dt = np.where(r < 9, 0.03, 0.07) * r
            y_old = p[:, 1].copy()
            p_old = p.copy()
            vel += 0.5 * a * dt[:, None]
            p += vel * dt[:, None]
            a = acc(p, h2)
            vel += 0.5 * a * dt[:, None]
            # crossed the disk plane?
            cross = (y_old * p[:, 1]) < 0
            if cross.any():
                ci = np.nonzero(cross)[0]
                t = y_old[ci] / (y_old[ci] - p[ci, 1])
                pc = p_old[ci] + (p[ci] - p_old[ci]) * t[:, None]
                rc = np.sqrt(pc[:, 0] ** 2 + pc[:, 2] ** 2)
                hit = (rc > r_in * 0.92) & (rc < r_out)
                if hit.any():
                    ci, pc, rc = ci[hit], pc[hit], rc[hit]
                    em, al = self._disk(pc, rc, vel[ci], r_in, r_out)
                    gi = alive[ci]
                    out[gi] += trans[gi, None] * em
                    trans[gi] *= 1 - al
            r = np.sqrt(np.sum(p * p, axis=1))
            captured = r < 2.02
            escaped = (r > 140) & (np.sum(p * vel, axis=1) > 0)
            done = captured | escaped | (trans[alive] < 0.004)
            if escaped.any():
                ei = np.nonzero(escaped)[0]
                dirn = vel[ei] / np.linalg.norm(vel[ei], axis=1, keepdims=True)
                az, el = self.sky_coords(dirn)
                bg = bilinear(self.sky, (az - self.az0) * self.fa, (el - self.el0) * self.fa)
                gi = alive[ei]
                out[gi] += trans[gi, None] * bg
            if done.any():
                keep = ~done
                alive, p, vel, a, h2 = alive[keep], p[keep], vel[keep], a[keep], h2[keep]
        return out

    def _disk(self, pc, rc, vel, r_in, r_out):
        phi = np.arctan2(pc[:, 2], pc[:, 0])
        x = r_in / rc
        F = np.clip(x ** 3 * (1 - np.sqrt(np.minimum(x, 1))), 0, None) / 0.0565
        # Doppler beaming + gravitational redshift
        vhat = np.stack([-np.sin(phi), np.zeros_like(phi), np.cos(phi)], 1)
        k = -vel / np.linalg.norm(vel, axis=1, keepdims=True)
        beta = 0.58 * np.sqrt(np.minimum(r_in / rc, 1))
        cos_t = np.sum(vhat * k, axis=1)
        delta = 1 / (np.sqrt(1 - beta ** 2) * (1 - beta * cos_t))
        g = delta * np.sqrt(np.clip(1 - 2.0 / rc, 0.05, 1)) ** 0.6
        logr = np.log(rc)
        psi = phi - 2.4 * logr
        turb = fbm(np.cos(psi) * 1.6, np.sin(psi) * 1.6, logr * 11.0, 5, seed=61)
        streak = 0.30 + 1.25 * turb ** 1.7
        edge = smoothstep(r_in * 0.92, r_in * 1.12, rc) * (1 - smoothstep(r_out * 0.55, r_out, rc))
        T = 4800 * np.power(np.maximum(F, 1e-4), 0.25) * g
        I = (F * 0.85 + 0.12 * np.exp(-(rc - r_in) / 4)) * g ** 3.0 * streak * edge * 1.05
        em = blackbody(T) * I[:, None].astype(F32)
        al = np.clip(0.93 * edge * (0.55 + 0.45 * turb), 0, 0.97)
        return em.astype(F32), al.astype(F32)

    # ---------------------------------------------------------- foreground --
    def light_at(self, X, Y):
        """Warm light from the disk: direction (screen) and falloff, for foreground shading."""
        dx, dy = self.light_px[0] - X, self.light_px[1] - Y
        dist = np.sqrt(dx * dx + dy * dy) + 1
        return dx / dist, dy / dist

    def sphere(self, img, cx, cy, R, albedo_fn, emissive_fn=None, atmo=None, spin=0.0):
        H, W = img.shape[:2]
        x0, x1 = max(0, int(cx - R - 2)), min(W, int(cx + R + 3))
        y0, y1 = max(0, int(cy - R - 2)), min(H, int(cy + R + 3))
        Y, X = np.mgrid[y0:y1, x0:x1].astype(F32)
        nx, ny = (X - cx) / R, (Y - cy) / R
        rr = np.sqrt(nx * nx + ny * ny)
        cover = np.clip((1 - rr) * R + 0.5, 0, 1)
        nz = np.sqrt(np.clip(1 - rr * rr, 0, 1))
        lx, ly = self.light_at(cx, cy)
        L = np.array([lx * 0.85, ly * 0.85, 0.45], F32)
        L /= np.linalg.norm(L)
        ndl = nx * L[0] + ny * L[1] + nz * L[2]
        diff = smoothstep(-0.08, 0.6, ndl) * np.clip(ndl + 0.1, 0, 1) ** 0.6
        # body-fixed coordinates for textures (spin about the vertical)
        cs, sn = math.cos(spin), math.sin(spin)
        tx, ty, tz = nx * cs + nz * sn, ny, -nx * sn + nz * cs
        alb = albedo_fn(tx, ty, tz)
        warm = np.array([1.9, 1.15, 0.62], F32)
        fill = np.array([0.05, 0.06, 0.12], F32)
        col = alb * (diff[..., None] * warm + fill)
        if emissive_fn is not None:
            col += emissive_fn(tx, ty, tz) * (1 - 0.7 * diff)[..., None]
        if atmo is not None:
            rim = np.clip(1 - nz, 0, 1) ** 2.5 * smoothstep(-0.3, 0.5, ndl)
            col += rim[..., None] * np.array(atmo, F32)
        over(img[y0:y1, x0:x1], col, cover)
        # thin atmosphere glow just outside the limb
        if atmo is not None:
            halo = np.exp(-np.clip(rr - 1, 0, None) * R / (R * 0.035)) * (rr > 1) * smoothstep(-0.4, 0.6, nx * L[0] + ny * L[1])
            img[y0:y1, x0:x1] += halo[..., None] * np.array(atmo, F32) * 0.5

    def ice_moon(self, img):
        H = self.H
        cx, cy, R = 0.165 * self.W, 0.305 * H, 0.118 * H
        tilt, k = math.radians(-17), 0.24
        def ring(front):
            x0, x1 = max(0, int(cx - 2.6 * R)), min(self.W, int(cx + 2.6 * R))
            y0, y1 = max(0, int(cy - 1.1 * R)), min(self.H, int(cy + 1.1 * R))
            Y, X = np.mgrid[y0:y1, x0:x1].astype(F32)
            u = (X - cx) * math.cos(tilt) + (Y - cy) * math.sin(tilt)
            v = -(X - cx) * math.sin(tilt) + (Y - cy) * math.cos(tilt)
            rho = np.sqrt(u * u + (v / k) ** 2) / R
            bands = noise3(rho * 18, 0.0, 0.0, seed=71) * 0.6 + noise3(rho * 55, 1.0, 0.0, seed=72) * 0.4
            dens = smoothstep(1.32, 1.42, rho) * (1 - smoothstep(2.25, 2.4, rho)) * (0.35 + 0.75 * bands)
            dens *= 1 - 0.85 * np.exp(-((rho - 1.86) / 0.035) ** 2)          # a dark gap
            sel = (v > 0) if front else (v <= 0)
            # the planet's shadow falls on the ring behind it, away from the light
            lx, _ = self.light_at(cx, cy)
            shadow = 1 - 0.85 * ((np.abs(v / k) < R) & (u * np.sign(lx) < 0)).astype(F32)
            lit = np.array([1.25, 0.95, 0.75], F32) * (0.55 + 0.45 * bands)[..., None]
            alpha = np.clip(dens * 0.85, 0, 0.92) * sel
            over(img[y0:y1, x0:x1], lit * shadow[..., None] * 0.75, alpha)
        ring(False)
        def albedo(x, y, z):
            lat = y + 0.12 * fbm(x * 3, y * 3, z * 3, 4, seed=73)
            bands = noise3(lat * 9, 0.0, 0.0, seed=74)
            cracks = smoothstep(0.88, 0.97, ridged(x * 4, y * 4, z * 4, 5, seed=75))
            base = np.array([0.62, 0.78, 0.92], F32) * (0.75 + 0.3 * bands[..., None])
            base = base * (1 - 0.55 * cracks[..., None]) + cracks[..., None] * np.array([0.05, 0.22, 0.42], F32)
            return base
        self.sphere(img, cx, cy, R, albedo, atmo=[0.25, 0.55, 0.95], spin=0.6)
        ring(True)

    def planets(self, img):
        H, W = self.H, self.W
        def rust(x, y, z):
            n = fbm(x * 4, y * 4, z * 4, 5, seed=81)
            c = np.array([0.55, 0.20, 0.09], F32) * (0.6 + 0.6 * n[..., None])
            canyon = smoothstep(0.85, 0.95, ridged(x * 3, y * 3 + 1, z * 3, 4, seed=82))
            polar = smoothstep(0.82, 0.92, np.abs(y))
            return c * (1 - 0.5 * canyon[..., None]) + polar[..., None] * np.array([0.75, 0.70, 0.68], F32)
        self.sphere(img, 0.405 * W, 0.155 * H, 0.034 * H, rust, atmo=[0.35, 0.12, 0.06], spin=1.2)
        def crust(x, y, z):
            return np.array([0.10, 0.07, 0.07], F32) * (0.6 + 0.5 * fbm(x * 5, y * 5, z * 5, 4, seed=83)[..., None])
        def lava(x, y, z):
            c = smoothstep(0.80, 0.95, ridged(x * 3.5, y * 3.5, z * 3.5, 5, seed=84))
            return c[..., None] * np.array([3.2, 0.9, 0.12], F32)
        self.sphere(img, 0.905 * W, 0.155 * H, 0.046 * H, crust, lava, atmo=[0.5, 0.15, 0.03], spin=0.3)

    def heights(self, n, base, amp, seed, step):
        """Column heights for blocky terrain (in blocks)."""
        x = np.arange(n, dtype=F32)
        h = base(x / n) + amp * (fbm(x * 0.21, 0.5, 0.0, 3, seed=seed) - 0.5)
        return np.maximum(np.round(h / step), 0).astype(int)

    def far_ridge(self, img):
        """Hazy distant voxel mountains along the bottom of the frame."""
        H, W = self.H, self.W
        B = max(2, int(0.021 * H))
        cols = W // B + 1
        def base(t):
            return H * (0.13 + 0.06 * np.cos(t * 5.2 + 0.6) + 0.04 * np.cos(t * 13.0))
        h = self.heights(cols, base, H * 0.10, 91, B)
        Y, X = np.mgrid[0:H, 0:W]
        top = H - (h[np.minimum(X // B, cols - 1)] * B)
        mask = (Y >= top).astype(F32)
        depth = np.clip((Y - top) / (H * 0.25), 0, 1)
        tex = noise3((X // max(1, B // 4)).astype(F32) * 0.9, (Y // max(1, B // 4)).astype(F32) * 0.9, 2.0, seed=92)
        col = np.array([0.008, 0.007, 0.018], F32) * (0.8 + 0.4 * tex[..., None]) * (1 - 0.5 * depth[..., None])
        rim = ((Y - top) < max(1, B // 5)).astype(F32) * 0.4
        col += rim[..., None] * np.array([0.12, 0.07, 0.07], F32)
        over(img, col + np.array([0.004, 0.004, 0.010], F32), mask * 0.98)

    def cliff(self, img):
        """Foreground voxel cliff with a launch pad; returns pad geometry."""
        H, W = self.H, self.W
        B = int(0.047 * H)
        cols = int(0.56 * W) // B + 2
        pad_c0, pad_c1 = int(0.235 * W) // B, int(0.365 * W) // B
        x = np.arange(cols)
        t = x / cols
        hb = (0.47 - 0.34 * t) * H / B + 1.6 * (fbm(x * 0.37, 1.0, 0.0, 3, seed=101) - 0.5) * 2
        plateau = int(round(0.27 * H / B))
        hb = np.where((x >= pad_c0 - 1) & (x <= pad_c1 + 1), plateau, np.maximum(hb, plateau - 1 + (x < pad_c0)))
        drop = x > pad_c1 + 1
        hb = np.where(drop, plateau - np.maximum(x - pad_c1 - 1, 0) ** 1.6 * 0.9, hb)
        hb = np.round(hb).astype(int)
        Y, X = np.mgrid[0:H, 0:W]
        cx = X // B
        valid = cx < cols
        colh = np.where(valid, hb[np.minimum(cx, cols - 1)], 0)
        top = H - colh * B
        mask = valid & (Y >= top)
        by = (H - 1 - Y) // B                       # block row from the bottom
        # per-block colour, per-texel (8x8 per block) speckle: a voxel-art rock texture
        tex_n = 8
        tx, ty = (X % B) * tex_n // B, (Y % B) * tex_n // B
        blk = noise3(cx.astype(F32) * 7.3, by.astype(F32) * 5.1, 0.5, seed=102)
        texel = _lattice(cx * 8 + tx, by * 8 + ty, np.full_like(cx, 3), 103)
        rock = np.array([0.105, 0.095, 0.120], F32) * (0.7 + 0.45 * blk[..., None]) * (0.78 + 0.35 * texel[..., None])
        # ore specks in a few blocks
        ore = (_lattice(cx, by, np.full_like(cx, 9), 104) > 0.95) & (texel > 0.9)
        rock = np.where(ore[..., None], np.array([0.6, 2.2, 2.6], F32), rock)
        # top surface of each column: a lighter crust lit from above
        is_top = (Y - top) < B
        crust = (Y - top) < max(2, B // 6)
        rock = np.where(is_top[..., None], rock * 1.25, rock)
        rock = np.where(crust[..., None], np.array([0.28, 0.24, 0.30], F32) * (0.8 + 0.3 * texel[..., None]), rock)
        # block seams
        seam = ((X % B) < max(1, B // 24)) | ((Y % B) < max(1, B // 24))
        rock = np.where(seam[..., None], rock * 0.6, rock)
        # lighting: warm disk light on faces whose right side is exposed + flame light (later)
        nxt = np.where(cx + 1 < cols, hb[np.minimum(cx + 1, cols - 1)], -99)
        exposed_right = (by >= nxt) & ((X % B) > B * 0.82)
        ambient = np.array([0.075, 0.075, 0.12], F32)
        light = ambient + exposed_right[..., None] * np.array([1.6, 0.9, 0.45], F32) + crust[..., None] * np.array([0.45, 0.30, 0.25], F32)
        self.cliff_mask, self.cliff_albedo, self.cliff_light = mask, rock, light
        pad_y = H - plateau * B
        return dict(x0=pad_c0 * B, x1=(pad_c1 + 1) * B, y=pad_y, B=B)

    def flame_light(self, X, Y, fx, fy, R):
        d2 = ((X - fx) ** 2 + ((Y - fy) * 1.3) ** 2) / (R * R)
        return np.array([3.2, 1.6, 0.55], F32) / (1 + d2)[..., None]

    def rocket(self, img, pad):
        H = self.H
        B = pad["B"]
        cx = 0.5 * (pad["x0"] + pad["x1"])
        Hr = 0.30 * H
        Rr = 0.030 * H
        base_y = pad["y"] - 0.115 * H            # rocket has lifted off the pad
        top_y = base_y - Hr
        fx, fy = cx, base_y + 0.012 * H           # nozzle exit
        self.flame_src = (fx, fy)
        Y, X = np.mgrid[0:H, 0:self.W].astype(F32)

        # light the cliff now that we know where the flame is
        fl = self.flame_light(X, Y, fx, fy + 0.06 * H, 0.10 * H)
        cliff = self.cliff_albedo * (self.cliff_light + fl * 0.9)
        over(img, cliff, self.cliff_mask.astype(F32))

        # launch pad: steel deck, hazard-striped front, beacon lights, gantry tower
        px0, px1, py = pad["x0"] + B * 0.2, pad["x1"] - B * 0.2, pad["y"]
        th = B * 0.55
        sel = (X >= px0) & (X < px1) & (Y >= py - th) & (Y < py)
        stripe = (((X + (Y - py) * 1.0) // (B * 0.42)) % 2).astype(F32)
        face = np.where(stripe[..., None] > 0, np.array([0.80, 0.55, 0.04], F32), np.array([0.025, 0.025, 0.03], F32))
        deck = (Y < py - th + B * 0.14)
        face = np.where(deck[..., None], np.array([0.30, 0.31, 0.34], F32), face)
        over(img, face * (0.35 + fl * 0.9), sel.astype(F32))
        for bxp in (px0 + B * 0.25, px1 - B * 0.25):
            for c, dy in ((np.array([4.0, 0.25, 0.15], F32), 0),):
                r2 = (X - bxp) ** 2 + (Y - (py - th - B * 0.12)) ** 2
                img += (np.exp(-r2 / (2 * (B * 0.07) ** 2)) * 1.5 + np.exp(-r2 / (2 * (B * 0.4) ** 2)) * 0.08)[..., None] * c
        # gantry: lattice tower left of the pad
        gx0, gx1 = px0 - B * 0.95, px0 - B * 0.25
        gy0 = py - 0.40 * H
        g = (X >= gx0) & (X < gx1) & (Y >= gy0) & (Y < py)
        lw = max(1.0, B * 0.07)
        cell = (gx1 - gx0)
        lyc = (Y - gy0) % cell
        lx = X - gx0
        strut = (lx < lw) | (lx > cell - lw) | (lyc < lw) | (np.abs(lyc - lx) < lw * 0.9) | (np.abs(lyc - (cell - lx)) < lw * 0.9)
        arm = (Y >= gy0 + 0.12 * H) & (Y < gy0 + 0.12 * H + lw * 2.5) & (X >= gx1) & (X < cx - Rr * 1.15)
        gm = (g & strut) | arm
        over(img, np.array([0.06, 0.06, 0.08], F32) * (0.6 + fl * 0.8) + np.array([0.20, 0.08, 0.04], F32) * ((X - gx0) > cell * 0.6)[..., None], gm.astype(F32))

        # rocket body in local coords: s across (-1..1 = body radius), t along (0 base, 1 tip)
        s = (X - cx) / Rr
        t = (base_y - Y) / Hr
        body_t, nose_t = 0.0, 0.70
        nose_u = np.clip((t - nose_t) / (1 - nose_t), 0, 1)
        radius = np.where(t < nose_t, 1.0, np.sqrt(np.clip(1 - nose_u ** 1.6, 0, 1)))
        body = (t >= body_t) & (t <= 1) & (np.abs(s) <= radius)
        cover_b = np.clip((radius - np.abs(s)) * Rr + 0.5, 0, 1) * ((t >= 0) & (t <= 1))
        sn = np.clip(s / np.maximum(radius, 1e-3), -1, 1)
        nz = np.sqrt(1 - sn * sn)
        lx_, ly_ = self.light_at(cx, (top_y + base_y) / 2)
        L = np.array([lx_ * 0.9, 0.0, 0.42], F32)
        L /= np.linalg.norm(L)
        ndl = np.clip(sn * L[0] + nz * L[2], 0, 1)
        spec = np.clip(sn * 0.55 + nz * 0.83, 0, 1) ** 40
        rim_cool = np.clip(-sn, 0, 1) ** 3
        white = np.array([0.80, 0.82, 0.86], F32)
        paint = np.broadcast_to(white, s.shape + (3,)).copy()
        band = lambda a, b: (t > a) & (t < b)
        paint[band(0.60, 0.635) | band(0.12, 0.15)] = [0.06, 0.06, 0.08]
        paint[band(0.84, 1.01)] = [0.62, 0.06, 0.10]
        paint[band(0.30, 0.48) & (np.abs(s) < 0.22)] = [0.10, 0.10, 0.12]          # a dark ladder strip
        shade = (ndl[..., None] * np.array([1.7, 1.1, 0.7], F32) + 0.10 + rim_cool[..., None] * np.array([0.10, 0.18, 0.40], F32))
        rocket_col = paint * shade + spec[..., None] * np.array([2.4, 1.8, 1.3], F32)
        # flame light from below on the lower body
        rocket_col += paint * np.array([1.2, 0.55, 0.2], F32) * np.exp(-t / 0.08)[..., None] * 0.8
        # porthole
        wr2 = (s / 0.36) ** 2 + ((t - 0.52) * Hr / (Rr * 0.36)) ** 2
        rocket_col = np.where((wr2 < 1)[..., None], np.array([0.25, 1.1, 1.6], F32) * (1.2 - 0.6 * wr2[..., None]), rocket_col)
        rocket_col = np.where(((wr2 >= 1) & (wr2 < 1.45))[..., None], np.array([0.10, 0.10, 0.12], F32), rocket_col)
        # fins
        fin_t = 0.22
        fin_w = 1.0 + 1.05 * np.clip(1 - t / fin_t, 0, 1)
        fin = (t > -0.03) & (t < fin_t) & (np.abs(s) > 0.9) & (np.abs(s) < fin_w)
        fin_col = np.array([0.55, 0.05, 0.08], F32) * (0.25 + 1.3 * (s > 0)[..., None] * max(lx_, 0) + np.array([0.6, 0.25, 0.1], F32) * 0.0)
        # engine bell
        bell_u = np.clip(-t / 0.05, 0, 1)
        bell = (t < 0) & (t > -0.05) & (np.abs(s) < 0.45 + 0.25 * bell_u)
        bell_col = np.array([0.10, 0.09, 0.10], F32) * (0.6 + 1.2 * np.clip(sn, 0, 1))[..., None] + np.array([0.8, 0.3, 0.1], F32) * bell_u[..., None]

        # flame plume (additive) below the bell, then smoke, then the rocket on top
        dy = (Y - fy) / (0.16 * H)
        below = dy > 0
        width = (0.55 + 2.2 * np.clip(dy, 0, None) ** 0.85) * Rr
        q = (X - cx) / width
        flick = fbm((X - cx) / (Rr * 0.9), (Y - fy) / (Rr * 3.0) - 40, 0.0, 4, seed=111)
        core = np.exp(-(q / 0.32) ** 2) * np.exp(-dy / 0.32)
        diamonds = 0.5 + 0.5 * np.cos(dy * 70) ** 6 * np.exp(-dy / 0.15)
        mid = np.exp(-(q / 0.6) ** 2) * np.exp(-dy / 0.6) * (0.6 + 0.8 * flick)
        outer = np.exp(-(q / 1.0) ** 2) * np.exp(-dy / 1.1) * (0.4 + 0.9 * flick)
        deck_y = pad["y"] - pad["B"] * 0.55
        above_deck = smoothstep(deck_y + 2, deck_y - 4, Y)
        flame = (core[..., None] * (1.0 + diamonds[..., None]) * np.array([3.5, 3.6, 4.2], F32)
                 + mid[..., None] * np.array([4.5, 2.0, 0.45], F32)
                 + outer[..., None] * np.array([1.4, 0.35, 0.07], F32)) * (below * above_deck)[..., None]
        # exhaust hitting the deck spreads out sideways in a flat sheet of fire
        sx_ = (X - cx) / (0.16 * self.W)
        sy_ = (deck_y - Y) / (0.018 * H)
        sheet = np.exp(-sx_ ** 2) * np.exp(-np.clip(sy_, 0, None)) * (sy_ > -0.3) * (0.5 + 0.9 * flick)
        flame += sheet[..., None] * np.array([3.0, 1.2, 0.25], F32) * above_deck[..., None]
        self.smoke(img, pad, fx, fy, X, Y, back=True)
        img += flame * 1.1
        self.smoke(img, pad, fx, fy, X, Y, back=False)
        over(img, rocket_col, cover_b * body)
        over(img, fin_col, fin.astype(F32))
        over(img, bell_col, bell.astype(F32))
        # glow of the exhaust where it meets the smoke
        g2 = ((X - fx) ** 2 + ((Y - pad["y"] + 0.02 * H) * 1.8) ** 2) / (0.10 * H) ** 2
        img += (np.exp(-g2) * 0.9)[..., None] * np.array([2.2, 0.9, 0.25], F32)

    def smoke(self, img, pad, fx, fy, X, Y, back):
        H, W = self.H, self.W
        rng = np.random.default_rng(7 if back else 8)
        n = 70 if back else 45
        dens = np.zeros(X.shape, F32)
        y_ground = pad["y"] - pad["B"] * 0.5
        for i in range(n):
            side = rng.choice([-1, 1])
            spread = rng.uniform(0.0, 1.0) ** 0.8
            px = fx + side * spread * 0.20 * W * (1.0 if back else 0.8)
            py = y_ground - rng.uniform(0.0, 0.07) * H * (1 - 0.6 * spread) - (0.03 * H if back else 0)
            r = (0.022 + 0.045 * spread + rng.uniform(0, 0.015)) * H * (1.1 if back else 0.85)
            x0, x1 = int(max(0, px - r * 1.3)), int(min(W, px + r * 1.3))
            y0, y1 = int(max(0, py - r * 1.3)), int(min(H, py + r * 1.3))
            if x0 >= x1 or y0 >= y1:
                continue
            d2 = ((X[y0:y1, x0:x1] - px) ** 2 + (Y[y0:y1, x0:x1] - py) ** 2) / (r * r)
            dens[y0:y1, x0:x1] += np.clip(1 - d2, 0, 1) ** 1.5 * (0.7 + 0.6 * rng.random())
        if not dens.any():
            return
        bill = fbm(X / (0.02 * H), Y / (0.02 * H), 7.0 if back else 9.0, 4, seed=121 if back else 122)
        dens = dens * (0.45 + 0.9 * bill)
        alpha = 1 - np.exp(-dens * (1.6 if back else 1.3))
        fl = self.flame_light(X, Y, fx, y_ground, 0.12 * H)
        top_light = smoothstep(0.3, 1.2, bill)[..., None] * np.array([0.25, 0.16, 0.12], F32)
        col = np.array([0.030, 0.030, 0.040], F32) + fl * 0.22 + top_light * 0.35
        over(img, col, np.clip(alpha, 0, 0.97))

    # ------------------------------------------------------------- finish --
    def finish(self, img):
        ss = self.ss
        if ss > 1:
            img = img.reshape(self.OH, ss, self.OW, ss, 3).mean(axis=(1, 3))
        H, W = img.shape[:2]
        bright = np.clip(img - 1.3, 0, 40)
        bloom = blur(bright, H * 0.004) * 0.45 + blur(bright, H * 0.015) * 0.35 + blur(bright, H * 0.05) * 0.30
        img = img + bloom * 0.55
        Y, X = np.mgrid[0:H, 0:W].astype(F32)
        vig = 1 - 0.38 * (((X - W / 2) / (W / 2)) ** 2 * 0.6 + ((Y - H / 2) / (H / 2)) ** 2 * 0.4) ** 1.3
        img *= vig[..., None]
        img *= 1.15                                              # exposure
        a, b, c, d, e = 2.51, 0.03, 2.43, 0.59, 0.14              # ACES (Narkowicz)
        img = np.clip((img * (a * img + b)) / (img * (c * img + d) + e), 0, 1)
        img = np.where(img <= 0.0031308, 12.92 * img, 1.055 * np.power(img, 1 / 2.4) - 0.055)
        img += (self.rng.random(img.shape[:2], dtype=F32)[..., None] - 0.5) / 255 * 1.5
        return (np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)

    def render(self):
        t0 = time.time()
        print("sky…")
        self.render_sky()
        print("black hole…")
        img = self.trace()
        print("foreground…")
        self.planets(img)
        self.ice_moon(img)
        self.far_ridge(img)
        pad = self.cliff(img)
        self.rocket(img, pad)
        out = self.finish(img)
        print(f"done in {time.time() - t0:.0f}s")
        return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--ss", type=int, default=2, help="supersampling factor")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "assets", "aerospace"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    im = Image.fromarray(Scene(args.width, args.ss).render())
    hero = os.path.join(args.out, "hero.jpg")
    im.save(hero, quality=88, optimize=True, progressive=True)
    im.resize((640, 360), Image.LANCZOS).save(os.path.join(args.out, "card.jpg"), quality=86, optimize=True, progressive=True)
    print("wrote", os.path.normpath(hero), "and card.jpg")


if __name__ == "__main__":
    main()
