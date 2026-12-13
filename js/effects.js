/* Effect engine: renders patterns onto one virtual canvas that spans every strip,
 * then samples each strip's slice of it. */
(function (root) {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const clampU8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));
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

  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => clampU8(v).toString(16).padStart(2, '0')).join('');
  }

  function normalizeHex(hex, fallback = '#000000') {
    const raw = String(hex || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(raw)) {
      return '#' + raw.split('').map((c) => c + c).join('').toLowerCase();
    }
    if (/^[0-9a-f]{6}$/i.test(raw)) return '#' + raw.toLowerCase();
    return fallback;
  }

  // speed 0..100 -> cycles per second (0.03 .. ~2.4), exponential so the slider feels even
  const rateOf = (speed) => 0.03 * Math.pow(80, clamp01((speed ?? 50) / 100));
  // size 0..100 -> fraction of the whole canvas (0.02 .. 0.6)
  const sizeOf = (size) => 0.02 + 0.58 * clamp01((size ?? 30) / 100);

  // Pseudo-random that is stable per cell so effects don't depend on frame rate
  const hash = (n) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);

  const BUILTIN_EFFECTS = {
    solid: { label: 'Solid colour', sparse: false, render: (ctx) => ctx.fill(() => ctx.c1) },
    gradient: {
      label: 'Gradient (scrolling)',
      sparse: false,
      render: (ctx) => ctx.fill((u) => {
        // c1 at the left end, c3 at the right; scrolling ping-pongs so it loops seamlessly
        const m = (((u - ctx.t * ctx.rate * 0.25 * ctx.dir) % 2) + 2) % 2;
        const tri = m > 1 ? 2 - m : m;
        return tri < 0.5 ? mix(ctx.c1, ctx.c2, tri * 2) : mix(ctx.c2, ctx.c3, (tri - 0.5) * 2);
      }),
    },
    rainbow: {
      label: 'Rainbow',
      sparse: false,
      render: (ctx) => {
        const reps = 0.5 + ctx.sizeRaw / 25; // 0.5..4.5 rainbows across all strips
        ctx.fill((u) => hsv(u * reps - ctx.t * ctx.rate * ctx.dir, 1, 1));
      },
    },
    comet: {
      label: 'Comet / chase',
      sparse: true,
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
      sparse: true,
      render: (ctx) => {
        const w = ctx.size * 0.5;
        const p = 0.5 - 0.5 * Math.cos(ctx.t * ctx.rate * Math.PI);
        const head = -w + p * (1 + 2 * w);
        ctx.fill((u) => mix(ctx.c2, ctx.c1, clamp01(1 - Math.abs(u - head) / w)));
      },
    },
    wave: {
      label: 'Colour wave',
      sparse: false,
      render: (ctx) => {
        const waves = 0.5 + ctx.sizeRaw / 20;
        ctx.fill((u) => mix(ctx.c2, ctx.c1, 0.5 + 0.5 * Math.sin(TAU * (u * waves - ctx.t * ctx.rate * ctx.dir))));
      },
    },
    theater: {
      label: 'Theatre chase',
      sparse: true,
      render: (ctx) => {
        const cells = Math.max(3, Math.round(6 + ctx.sizeRaw / 2));
        const step = Math.floor(ctx.t * ctx.rate * 8) * ctx.dir;
        ctx.fill((u) => ((((Math.floor(u * cells) + step) % 3) + 3) % 3 === 0 ? ctx.c1 : ctx.c2));
      },
    },
    wipe: {
      label: 'Colour wipe',
      sparse: true,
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
      sparse: true,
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
      sparse: true,
      render: (ctx) => {
        const st = ctx.state;
        const n = ctx.L;
        if (!st.heat || st.heat.length !== n) { st.heat = new Float32Array(n); st.last = ctx.t; }
        if (ctx.t < st.last) st.last = ctx.t;
        const hz = 12 + ctx.rate * 30;
        const stepDt = 1 / hz;
        if (ctx.t - st.last < stepDt) return paintHeat(ctx, st.heat);
        const steps = Math.min(8, Math.max(1, Math.floor((ctx.t - st.last) / stepDt)));
        st.last += steps * stepDt;
        if (ctx.t - st.last > 8 * stepDt) st.last = ctx.t;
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
      sparse: false,
      render: (ctx) => {
        const k = 0.5 - 0.5 * Math.cos(TAU * ctx.t * ctx.rate * 0.5);
        ctx.fill(() => mix(ctx.c2, ctx.c1, k));
      },
    },
    police: {
      label: 'Strobe halves',
      sparse: true,
      render: (ctx) => {
        const ph = Math.floor(ctx.t * ctx.rate * 6);
        const on = ph % 2 === 0;
        const side = Math.floor(ph / 4) % 2;
        ctx.fill((u) => ((u < 0.5) === (side === 0) && on ? (u < 0.5 ? ctx.c1 : ctx.c3) : [0, 0, 0]));
      },
    },
    journey: {
      label: 'Royal blue → orange → green → purple → pink',
      sparse: false,
      // Size 0 = every strip fades through the colours together; higher = the colours
      // spread along the strips and flow from one strip into the next.
      render: (ctx) => {
        const spread = ctx.sizeRaw / 100;
        ctx.fill((u) => palette(JOURNEY, u * spread - ctx.t * ctx.rate * 0.25 * ctx.dir));
      },
    },
    paint: { label: 'Paint (draw on the preview)', sparse: true, render: (ctx) => ctx.fillIndex((x) => ctx.paint(x), ctx.L) },
  };
  const EFFECTS = Object.assign({}, BUILTIN_EFFECTS);

  const CUSTOM_STYLES = {
    smooth:  { label: 'Smooth flow / fade', sparse: false },
    step:    { label: 'Step / jump', sparse: false },
    wave:    { label: 'Breathing colour wave', sparse: false },
    chase:   { label: 'Comet / chase', sparse: true },
    twinkle: { label: 'Twinkle / sparkle', sparse: true },
    strobe:  { label: 'Strobe / flash', sparse: true },
    static:  { label: 'Static gradient', sparse: false },
    paint:   { label: 'Saved painting', sparse: false },
  };
  const customDefs = new Map();

  function normalizeCustomDef(def, id) {
    const raw = def && typeof def === 'object' ? def : {};
    const name = String(raw.name || '').trim().slice(0, 60) || 'Custom pattern';
    const style = Object.prototype.hasOwnProperty.call(CUSTOM_STYLES, raw.style) ? raw.style : 'smooth';
    const maxColors = style === 'paint' ? 2048 : 16;
    const rawColors = Array.isArray(raw.colors) ? raw.colors : [];
    const colors = rawColors.slice(0, maxColors).map((c) => normalizeHex(c, '#ff2a6d'));
    if (!colors.length) colors.push('#ff2a6d', '#1f6bff');
    const bg = normalizeHex(raw.bg, '#000000');
    return { id, name, style, colors, bg };
  }

  function cloneCustomDef(def) {
    return { id: def.id, name: def.name, style: def.style, colors: def.colors.slice(), bg: def.bg };
  }

  function compileCustomPattern(def) {
    const cols = def.colors.map(hexToRgb);
    const bg = hexToRgb(def.bg);
    const sparse = !!CUSTOM_STYLES[def.style].sparse;
    let render;
    switch (def.style) {
      case 'step':
        render = (ctx) => {
          const spread = ctx.sizeRaw / 100;
          ctx.fill((u) => {
            const pos = fract(u * spread - ctx.t * ctx.rate * 0.5 * ctx.dir);
            return cols[Math.floor(pos * cols.length) % cols.length];
          });
        };
        break;
      case 'wave':
        render = (ctx) => {
          const spread = ctx.sizeRaw / 100;
          const pulse = 0.5 - 0.5 * Math.cos(TAU * ctx.t * ctx.rate * 0.5);
          ctx.fill((u) => mix(bg, cols.length === 1 ? cols[0] : palette(cols, u * spread - ctx.t * ctx.rate * 0.25 * ctx.dir), pulse));
        };
        break;
      case 'chase':
        render = (ctx) => {
          const tail = ctx.size;
          const ph = ctx.t * ctx.rate * 0.5;
          const head = fract(ph) * (1 + tail);
          const headCol = cols.length === 1 ? cols[0] : palette(cols, ph / cols.length);
          ctx.fill((u) => {
            const pos = ctx.dir > 0 ? u : 1 - u;
            const d = head - pos;
            const k = d >= 0 && d <= tail ? Math.pow(1 - d / tail, 2) : 0;
            return mix(bg, headCol, k);
          });
        };
        break;
      case 'twinkle':
        render = (ctx) => {
          const n = ctx.L;
          const density = 0.15 + ctx.size;
          ctx.fillIndex((x) => {
            const period = 1.2 / ctx.rate;
            const off = hash(x) * period;
            const cyc = Math.floor((ctx.t + off) / period);
            const lit = hash(x * 7.3 + cyc * 13.1) < density;
            const ph = fract((ctx.t + off) / period);
            const k = lit ? Math.sin(Math.PI * ph) : 0;
            const col = cols[Math.floor(hash(x * 3.1 + cyc * 5.7) * cols.length) % cols.length];
            return mix(bg, col, k * k);
          }, n);
        };
        break;
      case 'strobe':
        render = (ctx) => {
          const ph = Math.floor(ctx.t * ctx.rate * 6);
          const on = ph % 2 === 0;
          const col = cols[Math.floor(ph / 2) % cols.length];
          ctx.fill(() => (on ? col : bg));
        };
        break;
      case 'static':
      case 'paint':
        render = (ctx) => {
          ctx.fill((u) => {
            const pos = clamp01(ctx.dir > 0 ? u : 1 - u);
            if (cols.length === 1) return cols[0];
            const p = pos * (cols.length - 1);
            const i = Math.min(cols.length - 2, Math.floor(p));
            return mix(cols[i], cols[i + 1], p - i);
          });
        };
        break;
      case 'smooth':
      default:
        render = (ctx) => {
          const spread = ctx.sizeRaw / 100;
          ctx.fill((u) => (cols.length === 1 ? cols[0] : palette(cols, u * spread - ctx.t * ctx.rate * 0.25 * ctx.dir)));
        };
        break;
    }
    return { label: def.name, sparse, custom: true, def: cloneCustomDef(def), render };
  }

  const isBuiltin = (id) => Object.prototype.hasOwnProperty.call(BUILTIN_EFFECTS, id);
  // ids we create are built-in names or custom_<slug>; anything else (e.g. "__proto__" from a
  // hand-edited file) is refused. Paint is the drawing tool and is never replaced.
  const canStoreAs = (id) => typeof id === 'string' && /^[a-z0-9_]{1,64}$/.test(id) &&
    id !== 'paint' && id !== '__proto__' && (isBuiltin(id) || id.startsWith('custom_'));
  const canOverwrite = (id) => canStoreAs(id) && Object.prototype.hasOwnProperty.call(EFFECTS, id);
  const isCustom = (id) => customDefs.has(id);
  const isOverridden = (id) => isBuiltin(id) && customDefs.has(id);
  const getBuiltinLabel = (id) => (isBuiltin(id) ? BUILTIN_EFFECTS[id].label : null);
  const getCustomPattern = (id) => (customDefs.has(id) ? cloneCustomDef(customDefs.get(id)) : null);
  const listCustomPatterns = () => Array.from(customDefs.values(), cloneCustomDef);

  function uniqueCustomId(name) {
    const slug = String(name || 'pattern').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'pattern';
    const base = 'custom_' + slug.slice(0, 32);
    let id = base, n = 2;
    while (Object.prototype.hasOwnProperty.call(EFFECTS, id) || isBuiltin(id)) {
      id = `${base}_${n++}`;
    }
    return id;
  }

  function addCustomPattern(def) {
    const id = uniqueCustomId(def && def.name);
    const norm = normalizeCustomDef(def, id);
    customDefs.set(id, norm);
    EFFECTS[id] = compileCustomPattern(norm);
    return cloneCustomDef(norm);
  }

  function overwritePattern(targetId, def) {
    if (!canOverwrite(targetId)) {
      throw new Error('This pattern cannot be overwritten: ' + targetId);
    }
    const norm = normalizeCustomDef(def, targetId);
    customDefs.set(targetId, norm);
    EFFECTS[targetId] = compileCustomPattern(norm);
    return cloneCustomDef(norm);
  }

  function removeCustomPattern(id) {
    if (!customDefs.has(id)) return null;
    customDefs.delete(id);
    if (isBuiltin(id)) {
      EFFECTS[id] = BUILTIN_EFFECTS[id];
      return 'restored';
    }
    delete EFFECTS[id];
    return 'deleted';
  }

  function loadCustomPatterns(list) {
    customDefs.clear();
    for (const k of Object.keys(EFFECTS)) {
      if (!isBuiltin(k)) delete EFFECTS[k];
    }
    for (const k of Object.keys(BUILTIN_EFFECTS)) {
      EFFECTS[k] = BUILTIN_EFFECTS[k];
    }
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item.id !== 'string') continue;
      const id = item.id.trim();
      if (!canStoreAs(id)) continue;
      const norm = normalizeCustomDef(item, id);
      customDefs.set(id, norm);
      EFFECTS[id] = compileCustomPattern(norm);
    }
  }

  function getStarterDef(id, fxParams = {}) {
    if (customDefs.has(id)) return cloneCustomDef(customDefs.get(id));
    const c1 = normalizeHex(fxParams.c1, '#ff2a6d');
    const c2 = normalizeHex(fxParams.c2, '#05010a');
    const c3 = normalizeHex(fxParams.c3, '#1f6bff');
    switch (id) {
      case 'journey':
        return { name: 'Journey (custom)', style: 'smooth', colors: JOURNEY.map(([r, g, b]) => rgbToHex(r, g, b)), bg: '#000000' };
      case 'rainbow':
        return { name: 'Rainbow (custom)', style: 'smooth', colors: ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff'], bg: '#000000' };
      case 'fire':
        return { name: 'Fire (custom)', style: 'smooth', colors: ['#000000', '#ff0000', '#ff9900', '#ffffaa'], bg: '#000000' };
      case 'solid':
        return { name: 'Solid (custom)', style: 'static', colors: [c1], bg: '#000000' };
      case 'gradient':
        return { name: 'Gradient (custom)', style: 'smooth', colors: [c1, c2, c3], bg: c2 };
      case 'comet':
      case 'scanner':
        return { name: (BUILTIN_EFFECTS[id] ? BUILTIN_EFFECTS[id].label : id) + ' (custom)', style: 'chase', colors: [c1, c3], bg: c2 };
      case 'twinkle':
        return { name: 'Twinkle (custom)', style: 'twinkle', colors: [c1, c3], bg: c2 };
      case 'police':
        return { name: 'Strobe (custom)', style: 'strobe', colors: [c1, c3], bg: '#000000' };
      case 'theater':
      case 'wipe':
        return { name: (BUILTIN_EFFECTS[id] ? BUILTIN_EFFECTS[id].label : id) + ' (custom)', style: 'step', colors: [c1, c2, c3], bg: c2 };
      case 'wave':
      case 'breathe':
        return { name: (BUILTIN_EFFECTS[id] ? BUILTIN_EFFECTS[id].label : id) + ' (custom)', style: 'wave', colors: [c1, c3], bg: c2 };
      default:
        return { name: 'My custom pattern', style: 'smooth', colors: [c1, c3], bg: c2 };
    }
  }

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
    ctx.fill((u) => {
      const pos = ctx.dir > 0 ? u : 1 - u;
      const idx = Math.max(0, Math.min(n - 1, Math.floor(pos * n)));
      const h = heat[idx];
      if (h < 1 / 3) return [h * 3 * 255, 0, 0];
      if (h < 2 / 3) return [255, (h - 1 / 3) * 3 * 255, 0];
      return [255, 255, Math.min(255, (h - 2 / 3) * 3 * 255)];
    });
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
      // each strip gets a full copy, using its own span as the canvas; gaps stay dark
      buf.fill(0);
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
  const sampleModeOf = (effectId) => (EFFECTS[effectId] && EFFECTS[effectId].sparse ? 'peak' : 'centre');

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
      out[0] = clampU8((r / wsum) * k); out[1] = clampU8((g / wsum) * k); out[2] = clampU8((b / wsum) * k);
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
      for (let c = 0; c < 3; c++) out[c] = clampU8(buf[best * 3 + c] * k);
      return out;
    }
    for (let p = 0; p < n; p++) {
      const pp = s.reverse ? n - 1 - p : p;
      const fx = seg.start + ((p + 0.5) / n) * seg.span - 0.5;
      const x0 = Math.max(seg.start, Math.min(seg.start + seg.span - 1, Math.floor(fx)));
      const x1 = Math.min(seg.start + seg.span - 1, x0 + 1);
      const f = Math.max(0, Math.min(1, fx - x0));
      for (let c = 0; c < 3; c++) out[pp * 3 + c] = clampU8(lerp(buf[x0 * 3 + c], buf[x1 * 3 + c], f) * k);
    }
    return out;
  }

  const api = {
    EFFECTS, BUILTIN_EFFECTS, CUSTOM_STYLES,
    buildLayout, renderCanvas, sampleStrip, sampleModeOf,
    hexToRgb, rgbToHex, hsv, rateOf,
    addCustomPattern, overwritePattern, removeCustomPattern, loadCustomPatterns,
    listCustomPatterns, getCustomPattern, isBuiltin, isOverridden, isCustom, canOverwrite, getBuiltinLabel, getStarterDef,
  };
  root.LedEffects = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
