/*
 * The Client War (home page): Aerospace Client, a fork, vs Quasoria Client, the original
 * Eaglercraft 26.3 it came from (the Quasars sector). Neutral ground, so each side gets the
 * same treatment: its own cosmic scene, painted with the card artist (js/thumbs.js) and
 * split by a diagonal seam where the two meet.
 *
 * Kept light: the art is painted once when the section nears the screen (and again
 * after a resize), not animated per frame. The seam sparks are CSS.
 */
(() => {
  "use strict";
  const stage = document.getElementById("warStage");
  if (!stage || !window.QThumbs) return;
  const S = window.QStore;
  const sides = [
    // Aerospace: a rocket climbing from a planet at sunrise, in warm gold
    // (positions are fractions of this side's canvas, which spans 56% of the stage; they keep
    //  the art clear of the text: the rocket charges toward the VS mark at the seam)
    { canvas: document.getElementById("warArtA"), object: "aerospace", seed: "war-aerospace", hues: [[24, 95], [36, 100]], at: { rocket: [0.72, 0.47], satellite: 0.1 }, atStacked: { rocket: [0.74, 0.62], satellite: 0.12 } },
    // Quasoria: a quasar in the launcher's violet and cyan
    { canvas: document.getElementById("warArtQ"), object: "quasar", seed: "war-quasoria", hues: [[268, 90], [190, 95]], at: { center: [0.62, 0.36], size: 0.4, boost: 1.6 }, atStacked: { center: [0.72, 0.5], size: 0.3, boost: 1.6 } },
  ];

  const q = S && S.byId.get("modern-26.3");
  const size = document.getElementById("warSizeQ");
  if (q && size) size.textContent = S.fmtBytes(q.size);

  let painted = "";
  function paint() {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const stacked = window.matchMedia("(max-width: 820px)").matches;   // sides stacked: art split top / bottom
    const key = sides.map((s) => s.canvas.clientWidth + "x" + s.canvas.clientHeight).join() + "@" + dpr;
    if (key === painted) return;
    painted = key;
    for (const s of sides) {
      const w = Math.max(1, Math.round(s.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(s.canvas.clientHeight * dpr));
      s.canvas.width = w;
      s.canvas.height = h;
      QThumbs.scene(s.canvas, s.object, s.seed, s.hues, { vignette: 0.35, at: stacked ? s.atStacked : s.at });
    }
  }

  let resizeT = 0;
  const onResize = () => { clearTimeout(resizeT); resizeT = setTimeout(paint, 200); };
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      io.disconnect();
      paint();
      window.addEventListener("resize", onResize);
    }, { rootMargin: "300px" });
    io.observe(stage);
  } else {
    paint();
    window.addEventListener("resize", onResize);
  }
})();
