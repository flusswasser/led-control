// Run with:  node web/test/run-tests.js
'use strict';
const assert = require('assert');
const path = require('path');
const P = require(path.join(__dirname, '../js/protocol.js'));
const FX = require(path.join(__dirname, '../js/effects.js'));
const T = require(path.join(__dirname, '../js/transport.js'));

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const hex = (s) => Uint8Array.from(s.split(' ').map((h) => parseInt(h, 16)));

// ---- packets must match the bytes the stock app builds (NetConnectBle, v4.3.7) ----
test('LEDBLE packets', () => {
  const b = P.PROFILES.ble;
  assert.deepStrictEqual(b.on(), hex('7E FF 04 01 00 FF FF 00 EF'));
  assert.deepStrictEqual(b.off(), hex('7E FF 04 00 00 FF FF 00 EF'));
  assert.deepStrictEqual(b.color(255, 16, 1), hex('7E FF 05 03 FF 10 01 FF EF'));
  assert.deepStrictEqual(b.brightness(150), hex('7E FF 01 64 00 FF FF FF EF')); // clamped to 100
  assert.deepStrictEqual(b.mode(0x88), hex('7E FF 03 88 03 FF FF FF EF'));
  assert.deepStrictEqual(b.speed(50), hex('7E FF 02 32 00 FF FF FF EF'));
});
test('LEDBLE-03 packets', () => {
  const b = P.PROFILES.ble03;
  assert.deepStrictEqual(b.brightness(40), hex('7E 01 28 00 FF FF FF FF EF'));
  assert.deepStrictEqual(b.mode(0x90), hex('7E 03 90 00 FF FF FF FF EF'));
});
test('LEDDMX packets', () => {
  const d = P.PROFILES.dmx, d2 = P.PROFILES.dmx02;
  assert.deepStrictEqual(d.on(), hex('7B 04 04 01 FF FF FF FF BF'));
  assert.deepStrictEqual(d.color(1, 2, 3), hex('7B FF 07 01 02 03 00 FF BF'));
  assert.deepStrictEqual(d.brightness(100), hex('7B FF 01 20 64 00 FF FF BF'));
  assert.deepStrictEqual(d2.color(1, 2, 3), hex('7B 07 01 02 03 00 FF FF BF'));
  assert.deepStrictEqual(d2.brightness(55), hex('7B 01 37 00 FF FF FF FF BF'));
  assert.deepStrictEqual(d2.pixel(300, 9, 8, 7), hex('7C 00 09 08 07 01 2C FF CF'));
  assert.deepStrictEqual(d2.erase(5), hex('7C 01 00 00 00 00 05 FF CF'));
});
// ---- Magic Lantern / MELK (wl.smartled.rgb 6.11.14, BluetoothLEService) ----
test('MELK packets', () => {
  const e = P.PROFILES.elk;
  assert.deepStrictEqual(e.on(), hex('7E 04 04 01 00 01 FF 00 EF'));
  assert.deepStrictEqual(e.off(), hex('7E 04 04 00 00 00 FF 00 EF'));
  assert.deepStrictEqual(e.color(255, 16, 1), hex('7E 07 05 03 FF 10 01 10 EF'));
  assert.deepStrictEqual(e.brightness(80), hex('7E 04 01 50 FF FF FF 00 EF'));
  assert.deepStrictEqual(e.mode(212), hex('7E 05 03 D4 06 FF FF 00 EF'));
  assert.deepStrictEqual(e.speed(50), hex('7E 04 02 32 FF FF FF 00 EF'));
  assert.deepStrictEqual(e.scene(11), hex('7E 05 31 0B 07 FF FF 01 EF'));
  assert.deepStrictEqual(e.ledCount(300), hex('7E 07 21 2C 01 00 FF 00 EF'));
});
test('MELK detection, services and mode tables', () => {
  assert.strictEqual(P.detectProfile('MELK-OA10   5F'), 'elk');
  assert.strictEqual(P.detectProfile('ELK-BLEDOM'), 'elk');
  assert.deepStrictEqual(P.SERVICES.map((s) => s.char.slice(4, 8)), ['fff3', 'ffe1']);
  const codes = P.ELK_MODES.flatMap(([, l]) => l.map(([c]) => c));
  assert.strictEqual(codes.length, 213);
  assert.ok(codes.every((c) => c >= 0 && c <= 255));
  assert.strictEqual(P.ELK_SCENES.length, 28);
});
test('simulator decodes MELK packets', () => {
  const st = { on: false, brightness: 0, mode: 5, color: [0, 0, 0], pixels: new Uint8Array(3) };
  const e = P.PROFILES.elk;
  T.SimDevice.decode(st, e.on());
  T.SimDevice.decode(st, e.color(1, 2, 3));
  T.SimDevice.decode(st, e.brightness(42));
  assert.deepStrictEqual([st.on, Array.from(st.pixels), st.brightness, st.mode], [true, [1, 2, 3], 42, null]);
  assert.strictEqual(T.SimDevice.decode(st, e.mode(83)), 'mode');
  assert.strictEqual(st.mode, 83);
});
test('password packet', () => {
  const d = new Date(2026, 11, 13, 21, 7); // Sunday 21:07 -> weekday 7
  assert.deepStrictEqual(P.passwordPacket('A1234567', d), hex('2A 02 A1 23 45 67 F5 07 AF'));
});
test('profile detection', () => {
  assert.strictEqual(P.detectProfile('LEDBLE-01-3A2B'), 'ble');
  assert.strictEqual(P.detectProfile('LEDBLE-04-0000'), 'ble03');
  assert.strictEqual(P.detectProfile('LEDDMX-00-1234'), 'dmx');
  assert.strictEqual(P.detectProfile('LEDDMX-02-1234'), 'dmx02');
  assert.strictEqual(P.detectProfile(undefined), 'ble');
});

// ---- layout / sampling ----
const strip = (profile, span, pixels, extra = {}) => Object.assign({ enabled: true, span, pixels, profileDef: P.PROFILES[profile], gap: 0, reverse: false }, extra);

test('layout spans strips end to end with gaps', () => {
  const a = strip('ble', 30, 1, { gap: 10 }), b = strip('dmx02', 60, 60), c = strip('ble', 30, 1, { enabled: false });
  const L = FX.buildLayout([a, b, c]);
  assert.strictEqual(L.L, 100);
  assert.deepStrictEqual(L.segs.map((s) => [s.start, s.span]), [[0, 30], [40, 60]]);
});
test('a gradient spreads across strips (combined mode)', () => {
  const a = strip('ble', 10, 1), b = strip('ble', 10, 1), c = strip('dmx02', 20, 4);
  const L = FX.buildLayout([a, b, c]);
  const buf = new Float32Array(L.L * 3);
  FX.renderCanvas('gradient', { c1: '#000000', c2: '#ff0000', c3: '#000000', speed: 0, layoutMode: 'combined' }, 0, L, buf, {});
  const ca = FX.sampleStrip(buf, L.segs[0], 1), cb = FX.sampleStrip(buf, L.segs[1], 1), cc = FX.sampleStrip(buf, L.segs[2], 1);
  assert.ok(ca[0] < cb[0], 'second strip is redder than the first');
  assert.strictEqual(cc.length, 12);
  assert.ok(cc[0] > cc[9], 'addressable strip fades along its pixels');
});
test('reversed addressable strip flips pixel order', () => {
  const s = strip('dmx02', 10, 10), r = strip('dmx02', 10, 10, { reverse: true });
  const L1 = FX.buildLayout([s]), L2 = FX.buildLayout([r]);
  const buf = new Float32Array(30);
  for (let x = 0; x < 10; x++) buf[x * 3] = x * 20;
  const a = FX.sampleStrip(buf, L1.segs[0], 1), b = FX.sampleStrip(buf, L2.segs[0], 1);
  assert.strictEqual(a[0], b[27]);
  assert.strictEqual(a[27], b[0]);
});
test('every effect renders finite values in both layouts', () => {
  const L = FX.buildLayout([strip('ble', 30, 1), strip('dmx02', 60, 60, { gap: 5 })]);
  for (const id of Object.keys(FX.EFFECTS)) for (const layoutMode of ['combined', 'mirror']) {
    const buf = new Float32Array(L.L * 3);
    const st = {};
    for (const t of [0, 0.1, 1.7, 9.3]) FX.renderCanvas(id, { c1: '#ff0000', c2: '#00ff00', c3: '#0000ff', speed: 60, size: 40, layoutMode }, t, L, buf, st);
    assert.ok(buf.every((v) => Number.isFinite(v) && v >= 0 && v <= 255.5), `${id}/${layoutMode}`);
  }
});

// ---- transport ----
test('commands go first and in order, frames coalesce to the latest colour', async () => {
  const sent = [];
  const link = new T.StripLink(async (b) => { sent.push(P.toHex(b)); await new Promise((r) => setTimeout(r, 5)); }, { profile: 'ble', minIntervalMs: 0, threshold: 0 });
  link.start();
  link.command(P.PROFILES.ble.on());
  for (let i = 0; i < 50; i++) link.setFrame(Uint8Array.of(i, 0, 0)); // 50 rapid colour changes
  link.command(P.PROFILES.ble.brightness(30));
  await new Promise((r) => setTimeout(r, 120));
  link.stop();
  assert.strictEqual(sent[0], '7E FF 04 01 00 FF FF 00 EF');
  assert.strictEqual(sent[1], '7E FF 01 1E 00 FF FF FF EF');
  assert.strictEqual(sent[sent.length - 1], '7E FF 05 03 31 00 00 FF EF', 'final colour (49) is delivered');
  assert.ok(sent.length <= 4, 'intermediate colours were coalesced, got ' + sent.length);
});
test('a built-in mode is not cancelled by a colour still waiting to be sent', async () => {
  const sent = [];
  const link = new T.StripLink(async (b) => { sent.push(P.toHex(b)); await new Promise((r) => setTimeout(r, 5)); }, { profile: 'elk', minIntervalMs: 0, threshold: 0 });
  link.start();
  link.setFrame(Uint8Array.of(10, 0, 0));
  await new Promise((r) => setTimeout(r, 2)); // first colour is in flight
  link.setFrame(Uint8Array.of(200, 0, 0)); // the next one is pending
  link.clearFrame(); // what pressing "Send mode to all" does now
  link.command(P.PROFILES.elk.mode(89));
  await new Promise((r) => setTimeout(r, 60));
  link.stop();
  assert.strictEqual(sent[sent.length - 1], '7E 05 03 59 06 FF FF 00 EF', 'mode is the last thing sent, got ' + sent.join(' | '));
  assert.ok(!sent.includes('7E 07 05 03 C8 00 00 10 EF'), 'pending colour was dropped');
});
test('single-colour strips keep colours vivid and catch a passing comet', () => {
  const a = strip('elk', 40, 1), b = strip('elk', 40, 1);
  const L = FX.buildLayout([a, b]);
  const buf = new Float32Array(L.L * 3);
  FX.renderCanvas('rainbow', { speed: 0, size: 30, layoutMode: 'combined' }, 0, L, buf, {});
  const c = FX.sampleStrip(buf, L.segs[0], 1);
  assert.ok(Math.max(...c) - Math.min(...c) > 200, 'rainbow stays saturated, got ' + Array.from(c));
  buf.fill(0);
  buf.set([255, 255, 255], 70 * 3); // a small bright spot near the end of strip 2
  assert.strictEqual(FX.sampleModeOf('comet'), 'peak');
  assert.deepStrictEqual(Array.from(FX.sampleStrip(buf, L.segs[1], 1, null, 'peak')), [255, 255, 255]);
  assert.deepStrictEqual(Array.from(FX.sampleStrip(buf, L.segs[0], 1, null, 'peak')), [0, 0, 0]);
});
test('flowing patterns change smoothly on single-colour strips (no jumps)', () => {
  const L = FX.buildLayout([strip('elk', 30, 1), strip('elk', 30, 1), strip('elk', 30, 1)]);
  const buf = new Float32Array(L.L * 3);
  for (const eff of ['journey', 'rainbow', 'gradient', 'wave']) {
    for (const size of [0, 30, 70]) {
      let prev = null, worst = 0;
      for (let f = 0; f < 60 * 30; f++) { // 30 s at 60 fps
        FX.renderCanvas(eff, { speed: 45, size, layoutMode: 'combined', c1: '#ff2a6d', c2: '#05010a', c3: '#1f6bff' }, f / 60, L, buf, {});
        const c = L.segs.map((sg) => Array.from(FX.sampleStrip(buf, sg, 1, null, FX.sampleModeOf(eff))));
        if (prev) c.forEach((x, i) => x.forEach((v, k) => { worst = Math.max(worst, Math.abs(v - prev[i][k])); }));
        prev = c;
      }
      assert.ok(worst <= 12, `${eff} size ${size}: colour jumped by ${worst} in one frame`);
    }
  }
});
test('royal blue → orange → green → purple → pink transition', () => {
  const L = FX.buildLayout([strip('elk', 10, 1), strip('elk', 10, 1)]);
  const buf = new Float32Array(L.L * 3);
  const at = (t, size) => { FX.renderCanvas('journey', { speed: 50, size, layoutMode: 'combined' }, t, L, buf, {}); return [0, 1].map((i) => Array.from(FX.sampleStrip(buf, L.segs[i], 1))); };
  const period = 1 / (FX.rateOf(50) * 0.25); // seconds for the full loop
  const want = [[16, 40, 255], [255, 70, 0], [0, 255, 30], [130, 0, 255], [255, 20, 120]];
  // Size 0: every strip shows the same colour, stepping through the list in order
  for (let k = 0; k < 5; k++) {
    const [s1, s2] = at(period - (k * period) / 5, 0);
    assert.deepStrictEqual(s1, want[k], 'colour ' + k);
    assert.deepStrictEqual(s2, want[k]);
  }
  // Size > 0: the strips show different colours of the list at the same moment
  const [s1, s2] = at(0, 60);
  assert.notDeepStrictEqual(s1, s2);
});
test('addressable link converges and the simulator decodes it', async () => {
  const sim = new T.SimDevice('dmx02', 8, 1000);
  const link = new T.StripLink((b) => sim.write(b), { profile: 'dmx02', minIntervalMs: 0, threshold: 0 });
  link.start();
  const target = new Uint8Array(24);
  for (let p = 0; p < 8; p++) target.set([p * 30, 255 - p * 30, p % 2 ? 0 : 100], p * 3);
  target.set([0, 0, 0], 9); // pixel 3 black -> erase op
  link.setFrame(target);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(Array.from(sim.state.pixels), Array.from(target));
  // change two pixels: only those two should be sent
  const before = link.stats.writes;
  target.set([1, 2, 3], 0); target.set([4, 5, 6], 21);
  link.setFrame(target);
  await new Promise((r) => setTimeout(r, 100));
  link.stop();
  assert.strictEqual(link.stats.writes - before, 2);
  assert.deepStrictEqual(Array.from(sim.state.pixels), Array.from(target));
});
test('failed command is retried, not lost', async () => {
  let fail = true; const sent = [];
  const link = new T.StripLink(async (b) => { if (fail) { fail = false; throw new Error('busy'); } sent.push(P.toHex(b)); }, { minIntervalMs: 0 });
  link.start();
  link.command(P.PROFILES.ble.off());
  await new Promise((r) => setTimeout(r, 300));
  link.stop();
  assert.deepStrictEqual(sent, ['7E FF 04 00 00 FF FF 00 EF']);
});

// ---- fixes & custom patterns ----
test('protocol clamps pixel indices and led counts', () => {
  const e = P.PROFILES.elk, d2 = P.PROFILES.dmx02;
  assert.deepStrictEqual(e.ledCount(9999), hex('7E 07 21 00 08 00 FF 00 EF')); // clamped to 2048 (0x0800)
  assert.deepStrictEqual(e.ledCount(-5), hex('7E 07 21 01 00 00 FF 00 EF'));   // clamped to 1
  assert.deepStrictEqual(d2.pixel(-3, 1, 2, 3), hex('7C 00 01 02 03 00 00 FF CF'));
  assert.deepStrictEqual(d2.pixel(70000, 1, 2, 3), hex('7C 00 01 02 03 FF FF FF CF'));
});
test('StripLink stop/start never overlaps concurrent writes', async () => {
  let inFlight = 0, maxInFlight = 0;
  const link = new T.StripLink(async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 20));
    inFlight--;
  }, { minIntervalMs: 0 });
  link.start();
  link.command(P.PROFILES.ble.on());
  await new Promise((r) => setTimeout(r, 5));
  link.stop();
  link.start();
  link.command(P.PROFILES.ble.off());
  await new Promise((r) => setTimeout(r, 60));
  link.stop();
  assert.strictEqual(maxInFlight, 1);
});
test('StripLink drops permanently failing command after maxCmdRetries', async () => {
  const sent = [];
  let attempts = 0;
  const link = new T.StripLink(async (b) => {
    const h = P.toHex(b);
    if (h === '7E FF 04 01 00 FF FF 00 EF') { attempts++; throw new Error('bad'); }
    sent.push(h);
  }, { minIntervalMs: 0, maxCmdRetries: 2 });
  link.start();
  link.command(P.PROFILES.ble.on());
  link.command(P.PROFILES.ble.off());
  await new Promise((r) => setTimeout(r, 400));
  link.stop();
  assert.strictEqual(attempts, 2);
  assert.deepStrictEqual(sent, ['7E FF 04 00 00 FF FF 00 EF']);
});
test('StripLink currentRate decays to 0 after idle window', async () => {
  const link = new T.StripLink(async () => {}, { minIntervalMs: 0 });
  link.stats.rate = 42;
  link.stats.windowWrites = 0;
  link.stats.windowStart = performance.now() - 2000;
  assert.strictEqual(link.currentRate(), 0);
});
test('SimDevice decodes DMX speed vs unknown 7B frames', () => {
  const st = { on: true, brightness: 100, mode: null, color: [0, 0, 0], pixels: new Uint8Array(3) };
  assert.strictEqual(T.SimDevice.decode(st, P.PROFILES.dmx.speed(50)), 'speed');
  assert.strictEqual(T.SimDevice.decode(st, P.PROFILES.dmx02.speed(50)), 'speed');
  assert.strictEqual(T.SimDevice.decode(st, hex('7B FF 09 00 00 00 00 00 BF')), 'unknown');
});
test('fire effect works in mirror mode and recovers if time steps backward', () => {
  const L = FX.buildLayout([strip('dmx02', 20, 20, { gap: 10 }), strip('dmx02', 20, 20)]);
  const buf = new Float32Array(L.L * 3);
  const st = {};
  FX.renderCanvas('fire', { speed: 70, size: 60, layoutMode: 'mirror', reverse: true }, 1.0, L, buf, st);
  FX.renderCanvas('fire', { speed: 70, size: 60, layoutMode: 'mirror', reverse: true }, 1.5, L, buf, st);
  // gap pixels 20..29 must stay 0 in mirror mode
  for (let x = 20; x < 30; x++) {
    assert.deepStrictEqual([buf[x * 3], buf[x * 3 + 1], buf[x * 3 + 2]], [0, 0, 0]);
  }
  const secondStripSum = buf.slice(30 * 3).reduce((a, b) => a + b, 0);
  assert.ok(secondStripSum > 0, 'second strip in mirror mode renders fire');
  FX.renderCanvas('fire', { speed: 70, size: 60, layoutMode: 'mirror' }, 0.1, L, buf, st);
  assert.ok(st.last <= 0.1 + 1e-6, 'st.last resets on backward time');
});
test('mirror mode zeroes gap pixels after switching from combined mode', () => {
  const L = FX.buildLayout([strip('ble', 10, 1, { gap: 5 }), strip('ble', 10, 1)]);
  const buf = new Float32Array(L.L * 3);
  FX.renderCanvas('solid', { c1: '#ffffff', layoutMode: 'combined' }, 0, L, buf, {});
  assert.strictEqual(buf[12 * 3], 255);
  FX.renderCanvas('solid', { c1: '#ffffff', layoutMode: 'mirror' }, 0, L, buf, {});
  for (let x = 10; x < 15; x++) assert.strictEqual(buf[x * 3], 0);
});
test('sampleStrip clamps out-of-range values without Uint8 wraparound', () => {
  const s = strip('dmx02', 4, 4);
  const L = FX.buildLayout([s]);
  const buf = new Float32Array([-20, 300, 128, -5, 400, 0, 0, 0, 0, 260, -1, 255]);
  const out = FX.sampleStrip(buf, L.segs[0], 1);
  assert.strictEqual(out[0], 0);
  assert.strictEqual(out[1], 255);
  assert.strictEqual(out[9], 255);
  assert.strictEqual(out[10], 0);
});
test('custom patterns never replace Paint or accept unsafe ids', () => {
  FX.loadCustomPatterns([
    { id: 'paint', name: 'x', style: 'smooth', colors: ['#ff0000'] },
    { id: '__proto__', name: 'x', style: 'smooth', colors: ['#ff0000'] },
    { id: 'toString', name: 'x', style: 'smooth', colors: ['#ff0000'] },
    { id: 'custom_ok', name: 'y'.repeat(200), style: 'smooth', colors: ['#00ff00'] },
  ]);
  assert.strictEqual(FX.EFFECTS.paint, FX.BUILTIN_EFFECTS.paint, 'Paint tool untouched');
  assert.strictEqual(Object.getPrototypeOf(FX.EFFECTS), Object.prototype);
  assert.deepStrictEqual(FX.listCustomPatterns().map((p) => p.id), ['custom_ok']);
  assert.strictEqual(FX.getCustomPattern('custom_ok').name.length, 60);
  assert.strictEqual(FX.canOverwrite('paint'), false);
  assert.throws(() => FX.overwritePattern('paint', { colors: ['#ff0000'] }));
  assert.strictEqual(FX.canOverwrite('rainbow'), true);
  FX.loadCustomPatterns([]);
});
test('custom patterns: add without overwriting, overwrite with restore, and round-trip', () => {
  try {
    FX.loadCustomPatterns([]);
    const a = FX.addCustomPattern({ name: 'Sunset Glow', style: 'smooth', colors: ['#ff3300', '#9900ff'], bg: '#000000' });
    const b = FX.addCustomPattern({ name: 'Sunset Glow', style: 'step', colors: ['#00ff00', '#0000ff'], bg: '#000000' });
    assert.notStrictEqual(a.id, b.id, 'duplicate names get distinct IDs');
    assert.ok(FX.isCustom(a.id) && !FX.isBuiltin(a.id));
    assert.strictEqual(FX.EFFECTS[a.id].label, 'Sunset Glow');

    // Overwrite built-in 'rainbow' in place, verify sparse sampling & colours change, then restore
    const origLabel = FX.EFFECTS.rainbow.label;
    assert.strictEqual(FX.sampleModeOf('rainbow'), 'centre');
    FX.overwritePattern('rainbow', { name: 'Custom Sparkle', style: 'twinkle', colors: ['#112233'], bg: '#000000' });
    assert.ok(FX.isOverridden('rainbow'));
    assert.strictEqual(FX.EFFECTS.rainbow.label, 'Custom Sparkle');
    assert.strictEqual(FX.sampleModeOf('rainbow'), 'peak');

    // Round-trip save/load
    const saved = FX.listCustomPatterns();
    FX.loadCustomPatterns([]);
    assert.strictEqual(FX.EFFECTS.rainbow.label, origLabel);
    assert.strictEqual(FX.EFFECTS[a.id], undefined);
    FX.loadCustomPatterns(saved);
    assert.strictEqual(FX.EFFECTS.rainbow.label, 'Custom Sparkle');
    assert.strictEqual(FX.EFFECTS[a.id].label, 'Sunset Glow');

    // Overwrite existing custom pattern in-place without duplicating
    const beforeCount = FX.listCustomPatterns().length;
    FX.overwritePattern(a.id, { name: 'Sunset V2', style: 'static', colors: ['#123456'], bg: '#000000' });
    assert.strictEqual(FX.listCustomPatterns().length, beforeCount);
    assert.strictEqual(FX.EFFECTS[a.id].label, 'Sunset V2');

    // Restore built-in and delete custom
    assert.strictEqual(FX.removeCustomPattern('rainbow'), 'restored');
    assert.ok(!FX.isOverridden('rainbow'));
    assert.strictEqual(FX.EFFECTS.rainbow.label, origLabel);
    assert.strictEqual(FX.sampleModeOf('rainbow'), 'centre');
    assert.strictEqual(FX.removeCustomPattern(a.id), 'deleted');
    assert.strictEqual(FX.EFFECTS[a.id], undefined);
  } finally {
    FX.loadCustomPatterns([]);
  }
});
test('every custom pattern style renders finite values and smooth style has no jumps', () => {
  try {
    FX.loadCustomPatterns([]);
    const L = FX.buildLayout([strip('elk', 30, 1), strip('elk', 30, 1), strip('dmx02', 40, 40, { gap: 5 })]);
    for (const style of Object.keys(FX.CUSTOM_STYLES)) {
      const p = FX.addCustomPattern({ name: 'Test ' + style, style, colors: ['#ff0044', '#00ff88', '#2244ff'], bg: '#050505' });
      for (const layoutMode of ['combined', 'mirror']) {
        const buf = new Float32Array(L.L * 3);
        const st = {};
        for (const t of [0, 0.25, 1.5, 4.2]) FX.renderCanvas(p.id, { speed: 55, size: 35, layoutMode }, t, L, buf, st);
        assert.ok(buf.every((v) => Number.isFinite(v) && v >= 0 && v <= 255.5), `${style}/${layoutMode}`);
      }
      if (style === 'smooth') {
        const L1 = FX.buildLayout([strip('elk', 30, 1), strip('elk', 30, 1)]);
        const buf = new Float32Array(L1.L * 3);
        let prev = null, worst = 0;
        for (let f = 0; f < 60 * 10; f++) {
          FX.renderCanvas(p.id, { speed: 45, size: 40, layoutMode: 'combined' }, f / 60, L1, buf, {});
          const c = L1.segs.map((sg) => Array.from(FX.sampleStrip(buf, sg, 1, null, FX.sampleModeOf(p.id))));
          if (prev) c.forEach((x, i) => x.forEach((v, k) => { worst = Math.max(worst, Math.abs(v - prev[i][k])); }));
          prev = c;
        }
        assert.ok(worst <= 12, `smooth custom jumped by ${worst}`);
      }
    }
  } finally {
    FX.loadCustomPatterns([]);
  }
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { console.log('FAIL  ' + name + '\n      ' + e.message); process.exitCode = 1; }
  }
  console.log(`\n${passed}/${tests.length} passed`);
})();
