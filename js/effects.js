/* Effect engine: renders patterns onto one virtual canvas that spans every strip,
 * then samples each strip's slice of it. */
(function (root) {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const fract = (v) => v - Math.floor(v);
  const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];

  function hsv(h, s, v) {
    h = fract(h) * 6;
    const i = Math.floor(h), f = h - i;
    const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    const m = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
    return [m[0] * 255, m[1] * 255, m[2] * 255];
  }

  function hexToRgb(hex) {
    const h = String(hex || '#000000').replace('#', '');
    return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
  }

  // speed 0..100 -> cycles per second (0.03 .. ~2.4), exponential so the slider feels even
  const rateOf = (speed) => 0.03 * Math.pow(80, clamp01((speed ?? 50) / 100));
  // size 0..100 -> fraction of the whole canvas (0.02 .. 0.6)
  const sizeOf = (size) => 0.02 + 0.58 * clamp01((size ?? 30) / 100);

  // Pseudo-random that is stable per cell so effects don't depend on frame rate
  const hash = (n) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);

  const EFFECTS = {
    solid: { label: 'Solid colour', render: (ctx) => ctx.fill(() => ctx.c1) },
    gradient: {
      label: 'Gradient (scrolling)',
      render: (ctx) => ctx.fill((u) => {
        // c1 at the left end, c3 at the right; scrolling ping-pongs so it loops seamlessly
        const m = (((u - ctx.t * ctx.rate * 0.25 * ctx.dir) % 2) + 2) % 2;
        const tri = m > 1 ? 2 - m : m;
        return tri < 0.5 ? mix(ctx.c1, ctx.c2, tri * 2) : mix(ctx.c2, ctx.c3, (tri - 0.5) * 2);
      }),
    },
    rainbow: {
      label: 'Rainbow',
      render: (ctx) => {
        const reps = 0.5 + ctx.sizeRaw / 25; // 0.5..4.5 rainbows across all strips
        ctx.fill((u) => hsv(u * reps - ctx.t * ctx.rate * ctx.dir, 1, 1));
      },
    },
    comet: {
      label: 'Comet / chase',
      render: (ctx) => {
        const tail = ctx.size;
        const head = fract(ctx.t * ctx.rate * 0.5) * (1 + tail);
        ctx.fill((u) => {
          const pos = ctx.dir > 0 ? u : 1 - u;
          const d = head - pos;
          const k = d >= 0 && d <= tail ? Math.pow(1 - d / tail, 2) : 0;
          return mix(ctx.c2, ctx.c1, k);
        });
      },
    },
    scanner: {
      label: 'Scanner (bounce)',
      render: (ctx) => {
        const w = ctx.size * 0.5;
        const p = 0.5 - 0.5 * Math.cos(ctx.t * ctx.rate * Math.PI);
        const head = -w + p * (1 + 2 * w);
        ctx.fill((u) => mix(ctx.c2, ctx.c1, clamp01(1 - Math.abs(u - head) / w)));
      },
    },
    wave: {
      label: 'Colour wave',
      render: (ctx) => {
        const waves = 0.5 + ctx.sizeRaw / 20;
        ctx.fill((u) => mix(ctx.c2, ctx.c1, 0.5 + 0.5 * Math.sin(TAU * (u * waves - ctx.t * ctx.rate * ctx.dir))));
      },
    },
    theater: {
      label: 'Theatre chase',
      render: (ctx) => {
        const cells = Math.max(3, Math.round(6 + ctx.sizeRaw / 2));
        const step = Math.floor(ctx.t * ctx.rate * 8) * ctx.dir;
        ctx.fill((u) => ((((Math.floor(u * cells) + step) % 3) + 3) % 3 === 0 ? ctx.c1 : ctx.c2));
      },
    },
    wipe: {
      label: 'Colour wipe',
      render: (ctx) => {
        const pal = [ctx.c1, ctx.c2, ctx.c3];
        const ph = ctx.t * ctx.rate * 0.5;
        const i = Math.floor(ph), f = fract(ph);
        ctx.fill((u) => {
          const pos = ctx.dir > 0 ? u : 1 - u;
          return pos <= f ? pal[(i + 1) % 3] : pal[i % 3];
        });
      },
    },
    twinkle: {
      label: 'Twinkle',
      render: (ctx) => {
        const n = ctx.L;
        const density = 0.15 + ctx.size;
        ctx.fillIndex((x) => {
          const period = 1.2 / ctx.rate;
          const off = hash(x) * period;
          const cyc = Math.floor((ctx.t + off) / period);
          const lit = hash(x * 7.3 + cyc * 13.1) < density;
          const ph = fract((ctx.t + off) / period);
          const k = lit ? Math.sin(Math.PI * ph) : 0;
          return mix(ctx.c2, hash(x + cyc) > 0.5 ? ctx.c1 : ctx.c3, k * k);
        }, n);
      },
    },
    fire: {
      label: 'Fire',
      render: (ctx) => {
        const st = ctx.state;
        const n = ctx.L;
        if (!st.heat || st.heat.length !== n) { st.heat = new Float32Array(n); st.last = ctx.t; }
        const steps = Math.min(8, Math.max(1, Math.round((ctx.t - st.last) * 60)));
        if (ctx.t - st.last >= 1 / 60) st.last = ctx.t;
        else return paintHeat(ctx, st.heat);
        const cooling = 0.02 + 0.25 / Math.max(10, n) * 10;
        const spark = 0.3 + ctx.size;
        for (let s = 0; s < steps; s++) {
          const h = st.heat;
          for (let i = 0; i < n; i++) h[i] = Math.max(0, h[i] - Math.random() * cooling);
          for (let i = n - 1; i >= 2; i--) h[i] = (h[i - 1] + h[i - 2] + h[i - 2]) / 3;
          if (Math.random() < spark) {
            const y = Math.floor(Math.random() * Math.max(1, Math.ceil(n * 0.08)));
            h[y] = Math.min(1, h[y] + 0.6 + Math.random() * 0.4);
          }
        }
        paintHeat(ctx, st.heat);
      },
    },
    breathe: {
      label: 'Breathe (all together)',
      render: (ctx) => {
        const k = 0.5 - 0.5 * Math.cos(TAU * ctx.t * ctx.rate * 0.5);
        ctx.fill(() => mix(ctx.c2, ctx.c1, k));
      },
    },
    police: {
      label: 'Strobe halves',
      render: (ctx) => {
        const ph = Math.floor(ctx.t * ctx.rate * 6);
        const on = ph % 2 === 0;
        const side = Math.floor(ph / 4) % 2;
        ctx.fill((u) => ((u < 0.5) === (side === 0) && on ? (u < 0.5 ? ctx.c1 : ctx.c3) : [0, 0, 0]));
      },
    },
    journey: {
      label: 'Royal blue → orange → green → purple → pink',
      // Size 0 = every strip fades through the colours together; higher = the colours
      // spread along the strips and flow from one strip into the next.
      render: (ctx) => {
        const spread = ctx.sizeRaw / 100;
        ctx.fill((u) => palette(JOURNEY, u * spread - ctx.t * ctx.rate * 0.25 * ctx.dir));
      },
    },
    paint: { label: 'Paint (draw on the preview)', render: (ctx) => ctx.fillIndex((x) => ctx.paint(x), ctx.L) },
  };

  // LED-tuned: strips show green-heavy, so orange and pink keep green low
  const JOURNEY = [[16, 40, 255], [255, 70, 0], [0, 255, 30], [130, 0, 255], [255, 20, 120]];
  /** Smooth loop through a list of colours; pos 0..1 is one full cycle back to the first colour. */
  function palette(cols, pos) {
    const p = fract(pos) * cols.length;
    const i = Math.floor(p) % cols.length;
    const f = p - Math.floor(p);
    const e = f * f * (3 - 2 * f); // ease: each colour holds a moment before blending on
    return mix(cols[i], cols[(i + 1) % cols.length], e);
  }

  function paintHeat(ctx, heat) {
    const n = heat.length;
    ctx.fillIndex((x) => {
      const i = ctx.dir > 0 ? x : n - 1 - x;
      const h = heat[i];
      if (h < 1 / 3) return [h * 3 * 255, 0, 0];
      if (h < 2 / 3) return [255, (h - 1 / 3) * 3 * 255, 0];
      return [255, 255, Math.min(255, (h - 2 / 3) * 3 * 255)];
    }, n);
  }

  /** Build a layout of segments from the enabled strips. */
  function buildLayout(strips) {
    const segs = [];
    let x = 0, end = 0;
    for (const s of strips) {
      if (!s.enabled) continue;
      const span = Math.max(1, Math.round(s.span));
      segs.push({ strip: s, start: x, span });
      end = x + span;
      x = end + Math.max(0, Math.round(s.gap || 0)); // gap = dark space after this strip
    }
    return { segs, L: Math.max(1, end) };
  }

  /**
   * Render effect onto canvas buffer (Float32Array L*3, 0..255).
   * mode 'combined' = one pattern across all strips; 'mirror' = each strip shows the whole pattern.
   */
  function renderCanvas(effectId, params, t, layout, buf, state, paintFn) {
    const eff = EFFECTS[effectId] || EFFECTS.solid;
    const L = layout.L;
    const ctx = {
      t, L, state,
      c1: hexToRgb(params.c1), c2: hexToRgb(params.c2), c3: hexToRgb(params.c3),
      rate: rateOf(params.speed), size: sizeOf(params.size), sizeRaw: params.size ?? 30,
      dir: params.reverse ? -1 : 1,
      paint: paintFn || (() => [0, 0, 0]),
      fill: null, fillIndex: null,
    };
    const put = (x, c) => { buf[x * 3] = c[0]; buf[x * 3 + 1] = c[1]; buf[x * 3 + 2] = c[2]; };
    if (params.layoutMode === 'mirror' && effectId !== 'paint') {
      // each strip gets a full copy, using its own span as the canvas
      ctx.fill = (fn) => {
        for (const sg of layout.segs) for (let k = 0; k < sg.span; k++) put(sg.start + k, fn((k + 0.5) / sg.span, k));
      };
      ctx.fillIndex = (fn) => {
        for (const sg of layout.segs) for (let k = 0; k < sg.span; k++) put(sg.start + k, fn(k));
      };
    } else {
      ctx.fill = (fn) => { for (let x = 0; x < L; x++) put(x, fn((x + 0.5) / L, x)); };
      ctx.fillIndex = (fn) => { for (let x = 0; x < L; x++) put(x, fn(x)); };
    }
    eff.render(ctx);
  }

  // Effects that are mostly dark with small bright spots. A single-colour strip shows the
  // brightest spot of its slice for these, so a comet lights each strip it passes through.
  // Every other effect is a smooth field: the strip shows the middle of its slice, which
  // changes continuously. (Taking the brightest spot of a smooth field made the strip jump
  // whenever a different colour became the brightest.)
  const SPARSE = new Set(['comet', 'scanner', 'twinkle', 'theater', 'wipe', 'police', 'fire', 'paint']);
  const sampleModeOf = (effectId) => (SPARSE.has(effectId) ? 'peak' : 'centre');

  /** Sample one strip's colours from the canvas. Returns Uint8Array(n*3).
   *  mode ('centre' | 'peak') only matters for single-colour strips. */
  function sampleStrip(buf, seg, brightness, out, mode = 'centre') {
    const s = seg.strip;
    const n = s.profileDef && s.profileDef.addressable ? Math.max(1, s.pixels | 0) : 1;
    if (!out || out.length !== n * 3) out = new Uint8Array(n * 3);
    const k = Math.max(0, Math.min(1, brightness));
    if (n === 1 && mode !== 'peak') {
      // whole-strip colour from the middle of the slice: a small triangular window around the
      // centre, so the colour moves smoothly as the pattern scrolls and stays saturated
      // (averaging the whole slice washed a rainbow out to white)
      const mid = seg.start + (seg.span - 1) / 2;
      const half = Math.max(0.5, seg.span * 0.1);
      let r = 0, g = 0, b = 0, wsum = 0;
      for (let x = Math.ceil(mid - half); x <= Math.floor(mid + half); x++) {
        if (x < seg.start || x >= seg.start + seg.span) continue;
        const w = 1 - Math.abs(x - mid) / (half + 1);
        r += buf[x * 3] * w; g += buf[x * 3 + 1] * w; b += buf[x * 3 + 2] * w; wsum += w;
      }
      out[0] = Math.round((r / wsum) * k); out[1] = Math.round((g / wsum) * k); out[2] = Math.round((b / wsum) * k);
      return out;
    }
    if (n === 1) {
      // sparse effects: the brightest pixel of the slice, preferring the middle when about equal
      const mid = seg.start + (seg.span - 1) / 2;
      let best = seg.start, bestScore = -Infinity;
      for (let x = seg.start; x < seg.start + seg.span; x++) {
        const luma = 0.3 * buf[x * 3] + 0.59 * buf[x * 3 + 1] + 0.11 * buf[x * 3 + 2];
        const score = luma - (12 * Math.abs(x - mid)) / Math.max(1, seg.span);
        if (score > bestScore) { bestScore = score; best = x; }
      }
      for (let c = 0; c < 3; c++) out[c] = Math.round(buf[best * 3 + c] * k);
      return out;
    }
    for (let p = 0; p < n; p++) {
      const pp = s.reverse ? n - 1 - p : p;
      const fx = seg.start + ((p + 0.5) / n) * seg.span - 0.5;
      const x0 = Math.max(seg.start, Math.min(seg.start + seg.span - 1, Math.floor(fx)));
      const x1 = Math.min(seg.start + seg.span - 1, x0 + 1);
      const f = Math.max(0, Math.min(1, fx - x0));
      for (let c = 0; c < 3; c++) out[pp * 3 + c] = Math.round(lerp(buf[x0 * 3 + c], buf[x1 * 3 + c], f) * k);
    }
    return out;
  }

  const api = { EFFECTS, buildLayout, renderCanvas, sampleStrip, sampleModeOf, hexToRgb, hsv, rateOf };
  root.LedEffects = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
