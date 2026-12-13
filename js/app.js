/* UI glue for the multi-strip controller. */
(function () {
  'use strict';
  const P = window.LedProtocol, FX = window.LedEffects, T = window.LedTransport;
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'ledmulti.v1';

  // ---------- state ----------
  const S = {
    strips: [],
    fx: { effect: 'rainbow', layoutMode: 'combined', c1: '#ff2a6d', c2: '#05010a', c3: '#1f6bff', speed: 45, size: 30, reverse: false, brightness: 100, running: true },
    hw: { bleMode: 0x88, dmxMode: 1, elkMode: 'm:0', modeSpeed: 50, brightness: 100 },
    link: { maxRate: 80, threshold: 3, simRate: 60 },
    paint: null, // Float32Array(L*3)
    paintL: 0,
    log: [],
    t0: performance.now(),
  };
  let uidSeq = 1;
  let layout = { segs: [], L: 1 };
  let canvasBuf = new Float32Array(3);
  const fxState = {};

  // ---------- persistence ----------
  function save() {
    const data = {
      fx: S.fx, hw: S.hw, link: S.link,
      strips: S.strips.map((s) => ({ id: s.id, kind: s.kind, name: s.name, profile: s.profile, pixels: s.pixels, ledCount: s.ledCount, span: s.span, gap: s.gap, reverse: s.reverse, enabled: s.enabled, password: s.password, sendPassword: s.sendPassword })),
      paint: S.paint ? Array.from(S.paint, (v) => Math.round(v)) : null,
    };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch (_) { /* quota or private mode */ }
  }
  function load() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (_) { return null; }
  }

  // ---------- logging ----------
  function log(strip, msg, kind) {
    if (kind === 'frame' && !$('logFrames').checked) return;
    const t = new Date().toLocaleTimeString();
    S.log.push(`${t}  ${strip ? strip.name.padEnd(18).slice(0, 18) : ''.padEnd(18)}  ${msg}`);
    if (S.log.length > 300) S.log.splice(0, S.log.length - 300);
    logDirty = true;
  }
  let logDirty = false;

  // ---------- strips ----------
  function makeStrip(cfg) {
    const s = Object.assign({
      uid: uidSeq++, id: '', kind: 'sim', name: 'Strip', profile: 'ble', pixels: 60, span: 30, gap: 0,
      reverse: false, enabled: true, password: 'A1234567', sendPassword: true,
      status: 'disconnected', dev: null, link: null, frame: null, identifyUntil: 0, removed: false, _seed: Math.random(),
    }, cfg);
    s.profileDef = P.PROFILES[s.profile];
    s.link = new T.StripLink((b) => {
      if (!s.dev || !s.dev.connected) return Promise.reject(new Error('not connected'));
      return s.dev.write(b);
    }, {
      profile: s.profile,
      minIntervalMs: 1000 / S.link.maxRate,
      threshold: S.link.threshold,
      onSent: (b, kind) => log(s, P.toHex(b) + (kind === 'cmd' ? '' : '  ·'), kind),
      onError: (e) => log(s, 'write failed: ' + (e && e.message ? e.message : e)),
    });
    return s;
  }

  function setProfile(s, profile) {
    s.profile = profile;
    s.profileDef = P.PROFILES[profile];
    s.link.setProfile(profile);
    if (s.kind === 'sim' && s.dev) { s.dev.profile = profile; s.dev.resize(s.profileDef.addressable ? s.pixels : 1); }
  }

  function afterConnect(s) {
    s.status = 'connected';
    s.link.cmds.length = 0;
    if (s.sendPassword && s.kind === 'ble') s.link.command(P.passwordPacket(s.password));
    s.link.command(s.profileDef.on());
    s.link.command(s.profileDef.brightness(S.hw.brightness));
    if (S.fx.running) s.link.invalidate(); else s.link.clearFrame(); // paused: leave the strip's own effect alone
    s.link.start();
    log(s, `connected (${s.profileDef.label})`);
    renderStrips();
  }

  function addSim() {
    const n = S.strips.filter((x) => x.kind === 'sim').length + 1;
    const kinds = [['elk', 'MELK-OA10'], ['elk', 'MELK-OB'], ['dmx02', 'LEDDMX-02'], ['ble', 'LEDBLE']];
    const [profile, label] = kinds[(n - 1) % kinds.length];
    const addressable = P.PROFILES[profile].addressable;
    const s = makeStrip({ kind: 'sim', id: 'sim-' + Date.now(), name: `Sim ${label} #${n}`, profile, pixels: 60, span: addressable ? 60 : 30 });
    connectSim(s);
    S.strips.push(s);
    onLayoutChange();
  }
  function connectSim(s) {
    s.dev = new T.SimDevice(s.profile, s.profileDef.addressable ? s.pixels : 1, S.link.simRate);
    afterConnect(s);
  }

  async function addBle() {
    if (!navigator.bluetooth) { alert('Web Bluetooth is not available in this browser.'); return; }
    let device;
    const services = P.SERVICES.map((x) => x.service);
    try {
      device = await navigator.bluetooth.requestDevice($('acceptAll').checked
        ? { acceptAllDevices: true, optionalServices: services }
        : {
          filters: [{ namePrefix: 'MELK' }, { namePrefix: 'ELK' }, { namePrefix: 'LED' }, { namePrefix: 'BED' },
            ...services.map((u) => ({ services: [u] }))],
          optionalServices: services,
        });
    } catch (e) {
      // NotFoundError = picker closed or nothing chosen; anything else is worth showing
      if (e && e.name !== 'NotFoundError') showMsg('Bluetooth: ' + e.message);
      else showMsg('No strip chosen. If the list was empty: close Magic Lantern / LED LAMP (a strip connected there stops advertising), ' +
        'turn on Bluetooth and Location, and allow Chrome "Nearby devices". Or tick "Show all Bluetooth devices".', true);
      return;
    }
    showMsg('');
    let s = S.strips.find((x) => x.kind === 'ble' && x.id === device.id);
    if (!s) {
      const profile = P.detectProfile(device.name);
      s = makeStrip({ kind: 'ble', id: device.id, name: device.name || 'LED strip', profile, span: P.PROFILES[profile].addressable ? 60 : 30 });
      S.strips.push(s);
    }
    await connectBle(s, device);
    onLayoutChange();
  }

  async function connectBle(s, device) {
    if (s.dev && s.dev.disconnect) s.dev.disconnect();
    s.status = 'connecting'; renderStrips();
    s.dev = new T.BleDevice(device, {
      onNotify: (v) => {
        log(s, '← ' + P.toHex(v));
        if (v[0] === 0x2a && v[1] === 0x05) log(s, ['', 'password rejected by strip', 'password too weak', 'password accepted'][v[2]] || 'password status ' + v[2]);
      },
      onDisconnect: () => onBleDisconnect(s),
    });
    try {
      await s.dev.connect();
      if (s.dev.family === 'elk' && s.profile !== 'elk') setProfile(s, 'elk');
      afterConnect(s);
    } catch (e) {
      s.status = 'disconnected';
      log(s, 'connect failed: ' + e.message);
      showMsg(s.name + ': connect failed: ' + e.message);
      renderStrips();
    }
  }

  async function onBleDisconnect(s) {
    s.status = 'disconnected';
    s.link.stop();
    log(s, 'disconnected');
    renderStrips();
    // automatic reconnect with backoff
    for (let i = 0; i < 5 && !s.removed && s.status !== 'connected'; i++) {
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      if (s.removed || s.status === 'connected' || !s.dev) return;
      try {
        s.status = 'connecting'; renderStrips();
        await s.dev.connect();
        afterConnect(s);
        return;
      } catch (_) { s.status = 'disconnected'; renderStrips(); }
    }
  }

  function removeStrip(s) {
    s.removed = true;
    s.link.stop();
    if (s.dev && s.dev.disconnect) s.dev.disconnect();
    S.strips = S.strips.filter((x) => x !== s);
    onLayoutChange();
  }

  async function reconnectKnown() {
    if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return;
    const devices = await navigator.bluetooth.getDevices();
    for (const d of devices) {
      const s = S.strips.find((x) => x.kind === 'ble' && x.id === d.id);
      if (s && s.status !== 'connected') connectBle(s, d);
    }
  }

  // ---------- layout & paint ----------
  function onLayoutChange() {
    layout = FX.buildLayout(S.strips);
    if (canvasBuf.length !== layout.L * 3) canvasBuf = new Float32Array(layout.L * 3);
    resamplePaint();
    for (const s of S.strips) if (s.kind === 'sim' && s.dev) s.dev.resize(s.profileDef.addressable ? s.pixels : 1);
    renderStrips();
    save();
  }

  function resamplePaint() {
    const L = layout.L;
    if (S.paint && S.paintL === L) return;
    const next = new Float32Array(L * 3);
    if (S.paint && S.paintL > 0) {
      for (let x = 0; x < L; x++) {
        const src = Math.min(S.paintL - 1, Math.floor(((x + 0.5) / L) * S.paintL));
        next[x * 3] = S.paint[src * 3]; next[x * 3 + 1] = S.paint[src * 3 + 1]; next[x * 3 + 2] = S.paint[src * 3 + 2];
      }
    }
    S.paint = next; S.paintL = L;
  }

  // ---------- strip list UI ----------
  function renderStrips() {
    const host = $('strips');
    host.innerHTML = '';
    if (!S.strips.length) {
      host.innerHTML = '<div class="empty">No strips yet. Tap <b>+ Add strip</b> to pair one, or <b>+ Simulated</b> to try it out.</div>';
      return;
    }
    S.strips.forEach((s, idx) => {
      const el = document.createElement('div');
      el.className = 'strip';
      const addressable = s.profileDef.addressable;
      el.innerHTML = `
        <div class="top">
          <div class="name"><span class="dot ${s.status === 'connected' ? 'ok' : s.status === 'connecting' ? 'busy' : ''}"></span>
            <span>${escapeHtml(s.name)}</span><span class="tag">${s.kind === 'sim' ? 'simulated' : 'bluetooth'}</span></div>
          <button class="small" data-a="up" ${idx === 0 ? 'disabled' : ''} title="Move left">◀</button>
          <button class="small" data-a="down" ${idx === S.strips.length - 1 ? 'disabled' : ''} title="Move right">▶</button>
          <button class="small" data-a="identify" title="Flash this strip">Identify</button>
          <button class="small" data-a="on">On</button>
          <button class="small" data-a="off">Off</button>
          ${s.kind === 'ble' && s.status !== 'connected' ? '<button class="small" data-a="reconnect">Reconnect</button>' : ''}
          <button class="small" data-a="remove" title="Disconnect and remove">✕</button>
        </div>
        <div class="row">
          <div class="field" style="min-width:220px"><label>Controller type</label>
            <select data-f="profile">${Object.entries(P.PROFILES).map(([k, v]) => `<option value="${k}" ${k === s.profile ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
          ${addressable ? `<div class="field" style="flex:0"><label>Pixels</label><input type="number" data-f="pixels" min="1" max="1024" value="${s.pixels}"></div>` : ''}
          <div class="field" style="flex:0"><label>Length on canvas</label><input type="number" data-f="span" min="1" max="2000" value="${s.span}"></div>
          <div class="field" style="flex:0"><label>Gap after</label><input type="number" data-f="gap" min="0" max="2000" value="${s.gap}"></div>
          <label class="check"><input type="checkbox" data-f="reverse" ${s.reverse ? 'checked' : ''}> Reversed</label>
          <label class="check"><input type="checkbox" data-f="enabled" ${s.enabled ? 'checked' : ''}> In layout</label>
        </div>
        ${s.profile === 'elk' ? `<div class="row">
          <div class="field" style="flex:0"><label>LEDs on strip (for built-in effects)</label><input type="number" data-f="ledCount" min="1" max="2048" value="${s.ledCount || 60}"></div>
          <button class="small" data-a="ledcount">Send LED count</button>
          <span class="stats">MELK strips take one colour at a time from this app; in the combined pattern each strip is one block.</span>
        </div>` : ''}
        ${s.kind === 'ble' ? `<div class="row">
          <label class="check"><input type="checkbox" data-f="sendPassword" ${s.sendPassword ? 'checked' : ''}> Send password + clock on connect</label>
          <input type="text" data-f="password" value="${escapeHtml(s.password)}" maxlength="8" style="width:110px" title="8 hex digits, default A1234567">
        </div>` : ''}
        ${addressable && s.pixels > 200 ? '<div class="stats" style="color:var(--warn)">The stock app caps pixel painting at 200 pixels; higher indexes may be ignored by the controller.</div>' : ''}
        <div class="stats" data-stats></div>`;
      el.addEventListener('click', (ev) => {
        const a = ev.target.closest('button')?.dataset.a;
        if (!a) return;
        if (a === 'up' || a === 'down') {
          const j = a === 'up' ? idx - 1 : idx + 1;
          [S.strips[idx], S.strips[j]] = [S.strips[j], S.strips[idx]];
          onLayoutChange();
        } else if (a === 'identify') s.identifyUntil = performance.now() + 2400;
        else if (a === 'on') s.link.command(s.profileDef.on());
        else if (a === 'off') s.link.command(s.profileDef.off());
        else if (a === 'remove') removeStrip(s);
        else if (a === 'ledcount' && s.profileDef.ledCount) { s.link.command(s.profileDef.ledCount(s.ledCount || 60)); log(s, 'LED count ' + (s.ledCount || 60)); }
        else if (a === 'reconnect' && s.dev) connectBle(s, s.dev.device);
        else if (a === 'reconnect') addBle();
      });
      el.addEventListener('change', (ev) => {
        const f = ev.target.dataset.f;
        if (!f) return;
        const v = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value;
        if (f === 'profile') { setProfile(s, v); if (P.PROFILES[v].addressable && s.span < 10) s.span = s.pixels; }
        else if (f === 'pixels') s.pixels = clampInt(v, 1, 1024);
        else if (f === 'span') s.span = clampInt(v, 1, 2000);
        else if (f === 'gap') s.gap = clampInt(v, 0, 2000);
        else if (f === 'ledCount') s.ledCount = clampInt(v, 1, 2048);
        else if (f === 'password') s.password = String(v).replace(/[^0-9a-f]/gi, '').slice(0, 8).toUpperCase() || 'A1234567';
        else s[f] = v;
        onLayoutChange();
      });
      s._statsEl = el.querySelector('[data-stats]');
      host.appendChild(el);
    });
  }

  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, parseInt(v, 10) || lo));
  const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- controls ----------
  /** Throttle that always delivers the final value (the stock app drops it). */
  function trailing(fn, ms) {
    let last = 0, timer = null, pending = null;
    return (...args) => {
      pending = args;
      const now = performance.now();
      if (now - last >= ms) { last = now; fn(...pending); pending = null; return; }
      clearTimeout(timer);
      timer = setTimeout(() => { last = performance.now(); if (pending) fn(...pending); pending = null; }, ms - (now - last));
    };
  }

  function bindControls() {
    const effSel = $('effect');
    effSel.innerHTML = Object.entries(FX.EFFECTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
    $('bleMode').innerHTML = P.BLE_MODES.map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
    $('elkMode').innerHTML = P.ELK_MODES.map(([g, list]) => `<optgroup label="${g}">${list.map(([v, n]) => `<option value="m:${v}">${escapeHtml(n)}</option>`).join('')}</optgroup>`).join('') +
      `<optgroup label="Scenes">${P.ELK_SCENES.map(([v, n]) => `<option value="s:${v}">${escapeHtml(n)}</option>`).join('')}</optgroup>`;
    $('elkMode').value = S.hw.elkMode;
    $('elkMode').addEventListener('change', () => { S.hw.elkMode = $('elkMode').value; saveSoon(); });

    const fxInputs = ['effect', 'layoutMode', 'c1', 'c2', 'c3', 'speed', 'size', 'brightness'];
    for (const id of fxInputs) {
      $(id).value = S.fx[id];
      $(id).addEventListener('input', () => {
        S.fx[id] = $(id).type === 'range' ? Number($(id).value) : $(id).value;
        if (id === 'effect') $('paintBar').hidden = S.fx.effect !== 'paint';
        showValues(); saveSoon();
      });
    }
    $('reverse').checked = S.fx.reverse;
    $('reverse').addEventListener('change', () => { S.fx.reverse = $('reverse').checked; saveSoon(); });
    $('paintBar').hidden = S.fx.effect !== 'paint';

    $('btnRun').addEventListener('click', () => setRunning(!S.fx.running));
    setRunning(S.fx.running);

    $('bleMode').value = S.hw.bleMode;
    $('dmxMode').value = S.hw.dmxMode;
    $('modeSpeed').value = S.hw.modeSpeed;
    $('hwBright').value = S.hw.brightness;
    $('bleMode').addEventListener('change', () => { S.hw.bleMode = Number($('bleMode').value); saveSoon(); });
    $('dmxMode').addEventListener('change', () => { S.hw.dmxMode = clampInt($('dmxMode').value, 1, 255); saveSoon(); });
    const sendSpeed = trailing((v) => connected().forEach((s) => s.link.command(s.profileDef.speed(v))), 120);
    $('modeSpeed').addEventListener('input', () => { S.hw.modeSpeed = Number($('modeSpeed').value); showValues(); if (!S.fx.running) sendSpeed(S.hw.modeSpeed); saveSoon(); });
    const sendBright = trailing((v) => connected().forEach((s) => s.link.command(s.profileDef.brightness(v))), 120);
    $('hwBright').addEventListener('input', () => { S.hw.brightness = Number($('hwBright').value); showValues(); sendBright(S.hw.brightness); saveSoon(); });
    $('btnSendMode').addEventListener('click', () => {
      setRunning(false);
      for (const s of connected()) {
        if (s.profile === 'elk') {
          const [kind, num] = S.hw.elkMode.split(':');
          s.link.command(kind === 's' ? s.profileDef.scene(Number(num)) : s.profileDef.mode(Number(num)));
          if (kind !== 's') s.link.command(s.profileDef.speed(S.hw.modeSpeed));
          log(s, `built-in ${kind === 's' ? 'scene' : 'mode'} ${num}`);
          continue;
        }
        const isBle = s.profile === 'ble' || s.profile === 'ble03';
        s.link.command(s.profileDef.mode(isBle ? S.hw.bleMode : S.hw.dmxMode));
        s.link.command(s.profileDef.speed(S.hw.modeSpeed));
        log(s, `built-in mode ${isBle ? '0x' + S.hw.bleMode.toString(16) : S.hw.dmxMode}`);
      }
    });

    for (const id of ['maxRate', 'threshold', 'simRate']) {
      $(id).value = S.link[id];
      $(id).addEventListener('change', () => {
        S.link[id] = Number($(id).value);
        for (const s of S.strips) {
          s.link.minIntervalMs = 1000 / Math.max(1, S.link.maxRate);
          s.link.threshold = S.link.threshold;
          if (s.kind === 'sim' && s.dev) s.dev.writesPerSec = S.link.simRate;
        }
        saveSoon();
      });
    }

    $('btnAdd').addEventListener('click', addBle);
    $('btnAddSim').addEventListener('click', addSim);
    $('btnAllOn').addEventListener('click', () => connected().forEach((s) => s.link.command(s.profileDef.on())));
    $('btnAllOff').addEventListener('click', () => connected().forEach((s) => s.link.command(s.profileDef.off())));
    $('btnKnown').addEventListener('click', reconnectKnown);
    $('logClear').addEventListener('click', () => { S.log = []; logDirty = true; });

    // paint tools
    $('brushSize').addEventListener('input', showValues);
    $('paintClear').addEventListener('click', () => { S.paint.fill(0); saveSoon(); });
    $('paintFill').addEventListener('click', () => { const c = FX.hexToRgb($('brushColor').value); for (let x = 0; x < S.paintL; x++) S.paint.set(c, x * 3); saveSoon(); });
    $('paintGradient').addEventListener('click', () => {
      const a = FX.hexToRgb(S.fx.c1), b = FX.hexToRgb(S.fx.c2 === '#05010a' ? S.fx.c3 : S.fx.c2);
      for (let x = 0; x < S.paintL; x++) { const t = x / Math.max(1, S.paintL - 1); S.paint.set([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t), x * 3); }
      saveSoon();
    });
    bindPaint();
    showValues();
  }

  function setRunning(on) {
    S.fx.running = on;
    $('btnRun').textContent = on ? 'Running' : 'Paused (built-in mode)';
    $('btnRun').classList.toggle('on', on);
    // pausing must also drop the colour still waiting to be sent: on MELK/ELK strips a late
    // colour write switches the built-in effect that was just started back to a static colour
    S.strips.forEach((s) => (on ? s.link.invalidate() : s.link.clearFrame()));
    saveSoon();
  }

  function showValues() {
    $('speedV').textContent = S.fx.speed;
    $('sizeV').textContent = S.fx.size;
    $('brightV').textContent = S.fx.brightness + '%';
    $('modeSpeedV').textContent = S.hw.modeSpeed;
    $('hwBrightV').textContent = S.hw.brightness + '%';
    $('brushSizeV').textContent = $('brushSize').value;
  }

  let saveTimer = null;
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); }
  const connected = () => S.strips.filter((s) => s.status === 'connected');
  function showMsg(text, hint) {
    const el = $('btMsg');
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.toggle('hint', !!hint);
  }

  // ---------- preview canvas ----------
  const cv = $('preview');
  const g = cv.getContext('2d');
  function sizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(cv.clientWidth * dpr);
    cv.height = Math.round(cv.clientHeight * dpr);
  }
  window.addEventListener('resize', sizeCanvas);

  function bindPaint() {
    let down = false, lastX = null;
    const paintAt = (ev) => {
      if (S.fx.effect !== 'paint') return;
      const r = cv.getBoundingClientRect();
      const x = Math.max(0, Math.min(layout.L - 1, Math.floor(((ev.clientX - r.left) / r.width) * layout.L)));
      const rad = Number($('brushSize').value) - 1;
      const c = $('eraser').checked ? [0, 0, 0] : FX.hexToRgb($('brushColor').value);
      // fill the whole stroke since the last event, so fast drags leave no gaps
      const a = Math.min(x, lastX ?? x) - rad, b = Math.max(x, lastX ?? x) + rad;
      for (let i = Math.max(0, a); i <= Math.min(layout.L - 1, b); i++) S.paint.set(c, i * 3);
      lastX = x;
    };
    cv.addEventListener('pointerdown', (e) => { down = true; lastX = null; cv.setPointerCapture(e.pointerId); paintAt(e); });
    cv.addEventListener('pointermove', (e) => { if (down) paintAt(e); });
    const end = () => { if (down) saveSoon(); down = false; lastX = null; };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }

  function drawPreview() {
    const W = cv.width, H = cv.height;
    const dpr = window.devicePixelRatio || 1;
    g.fillStyle = '#08090c'; g.fillRect(0, 0, W, H);
    const L = layout.L;
    const topH = Math.round(H * 0.42), gapY = Math.round(H * 0.12), botY = topH + gapY, botH = H - botY - Math.round(14 * dpr);
    // top: virtual canvas
    for (let x = 0; x < L; x++) {
      const x0 = Math.floor((x / L) * W), x1 = Math.ceil(((x + 1) / L) * W);
      const k = S.fx.brightness / 100;
      g.fillStyle = `rgb(${canvasBuf[x * 3] * k | 0},${canvasBuf[x * 3 + 1] * k | 0},${canvasBuf[x * 3 + 2] * k | 0})`;
      g.fillRect(x0, 0, x1 - x0, topH);
    }
    // bottom: per strip, what it is showing
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    g.textBaseline = 'top';
    if (!S.fx.running) {
      g.fillStyle = '#08090c'; g.fillRect(0, 0, W, topH);
      g.fillStyle = '#9aa3b2';
      g.fillText('Custom effect paused: strips are running their built-in mode. Tap "Paused" to resume.', 8 * dpr, topH / 2 - 6 * dpr);
    } else if (!layout.segs.length) {
      g.fillStyle = '#9aa3b2';
      g.fillText('Add a strip to start.', 8 * dpr, topH / 2 - 6 * dpr);
    }
    for (const sg of layout.segs) {
      const s = sg.strip;
      const x0 = (sg.start / L) * W, w = (sg.span / L) * W;
      const shown = shownColors(s);
      const n = shown.length / 3;
      for (let p = 0; p < n; p++) {
        const pp = s.reverse && n > 1 ? n - 1 - p : p;
        g.fillStyle = `rgb(${shown[pp * 3]},${shown[pp * 3 + 1]},${shown[pp * 3 + 2]})`;
        const px0 = x0 + (p / n) * w, pw = Math.max(1, w / n - (n > 1 && w / n > 4 ? 1 : 0));
        g.fillRect(px0, botY, pw, botH);
      }
      g.strokeStyle = s.status === 'connected' ? '#3a4150' : '#ff6b6b';
      g.lineWidth = dpr;
      g.strokeRect(x0 + 0.5, botY - 0.5, w - 1, botH + 1);
      g.fillStyle = '#9aa3b2';
      g.fillText(s.name.slice(0, Math.max(3, Math.floor(w / (6.5 * dpr)))), x0 + 3 * dpr, botY + botH + 2 * dpr);
      // boundary marker on the pattern row
      g.fillStyle = 'rgba(255,255,255,.25)';
      g.fillRect(x0, topH + 2 * dpr, Math.max(1, dpr), gapY - 4 * dpr);
    }
  }

  function shownColors(s) {
    // simulated strips: decode actual device state (power, brightness, pixels);
    // real strips: what the link has delivered so far
    if (s.kind === 'sim' && s.dev) {
      const st = s.dev.state, out = new Uint8Array(st.pixels.length);
      const k = st.on ? st.brightness / 100 : 0;
      if (st.mode != null && st.on) { // built-in mode: show an indicative animation
        const t = (performance.now() - S.t0) / 1000;
        for (let i = 0; i < out.length / 3; i++) out.set(FX.hsv(t * 0.3 + st.mode * 0.07 + i * 0.01, 1, k), i * 3);
        return out;
      }
      for (let i = 0; i < out.length; i++) out[i] = st.pixels[i] * k;
      return out;
    }
    return s.link.sent || new Uint8Array(3);
  }

  // ---------- main loop ----------
  function frame(now) {
    const t = (now - S.t0) / 1000;
    if (S.fx.running && layout.segs.length) {
      const paintFn = (x) => [S.paint[x * 3], S.paint[x * 3 + 1], S.paint[x * 3 + 2]];
      FX.renderCanvas(S.fx.effect, S.fx, t, layout, canvasBuf, fxState, paintFn);
      for (const sg of layout.segs) {
        const s = sg.strip;
        if (s.status !== 'connected') continue;
        s.frame = FX.sampleStrip(canvasBuf, sg, S.fx.brightness / 100, s.frame, FX.sampleModeOf(S.fx.effect));
        if (now < s.identifyUntil) s.frame.fill(Math.floor((s.identifyUntil - now) / 300) % 2 ? 255 : 0);
        s.link.setFrame(s.frame);
      }
    } else if (layout.segs.length) {
      for (const sg of layout.segs) {
        const s = sg.strip;
        if (s.status === 'connected' && now < s.identifyUntil) {
          s.frame = FX.sampleStrip(canvasBuf, sg, 1, s.frame);
          s.frame.fill(Math.floor((s.identifyUntil - now) / 300) % 2 ? 255 : 0);
          s.link.setFrame(s.frame);
        } else if (s.identifyUntil) {
          s.identifyUntil = 0;
          s.link.clearFrame();
        }
      }
    }
    drawPreview();
    requestAnimationFrame(frame);
  }

  // stats + log refresh at 4 Hz (cheap DOM updates)
  setInterval(() => {
    let total = 0;
    for (const s of S.strips) {
      total += s.link.stats.rate;
      if (s._statsEl) {
        const bl = s.link.backlog();
        s._statsEl.textContent = `${s.status} · ${s.link.stats.rate.toFixed(0)} writes/s · ${s.profileDef.addressable ? s.pixels + ' px' : 'whole-strip colour'}` +
          ` · ${bl ? bl + ' px catching up' : 'in sync'}${s.link.stats.errors ? ' · ' + s.link.stats.errors + ' errors' : ''}`;
      }
    }
    $('legendL').textContent = `${layout.segs.length} strip${layout.segs.length === 1 ? '' : 's'} · canvas length ${layout.L}`;
    $('legendRate').textContent = `${total.toFixed(0)} BLE writes/s total`;
    if (logDirty) { const el = $('log'); el.textContent = S.log.join('\n'); el.scrollTop = el.scrollHeight; logDirty = false; }
  }, 250);

  // ---------- boot ----------
  function boot() {
    if (!navigator.bluetooth) $('noBt').hidden = false;
    if (navigator.bluetooth && navigator.bluetooth.getDevices) $('btnKnown').hidden = false;
    const saved = load();
    if (saved) {
      Object.assign(S.fx, saved.fx || {});
      Object.assign(S.hw, saved.hw || {});
      Object.assign(S.link, saved.link || {});
      for (const c of saved.strips || []) {
        if (!P.PROFILES[c.profile]) c.profile = 'ble';
        const s = makeStrip(c);
        S.strips.push(s);
        if (s.kind === 'sim') connectSim(s);
      }
      if (saved.paint) { S.paint = Float32Array.from(saved.paint); S.paintL = saved.paint.length / 3; }
    }
    bindControls();
    onLayoutChange();
    sizeCanvas();
    requestAnimationFrame(frame);
    if (S.strips.some((s) => s.kind === 'ble')) reconnectKnown().catch(() => {});
  }
  boot();
})();
