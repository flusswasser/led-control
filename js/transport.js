/* Transport: one write queue per strip (fixes the stock app's dropped-command bug),
 * frame coalescing so animations never build a backlog, Web Bluetooth + a simulator. */
(function (root) {
  'use strict';
  const P = root.LedProtocol || (typeof require !== 'undefined' ? require('./protocol.js') : null);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * StripLink keeps:
   *  - an ordered command queue (on/off/brightness/mode/password) that always goes first
   *  - a "desired frame" + "last sent frame"; it only sends what changed, worst pixel first,
   *    so a slow link degrades gracefully instead of lagging further and further behind.
   */
  class StripLink {
    constructor(writeFn, opts = {}) {
      this.writeFn = writeFn;
      this.profile = opts.profile || 'ble';
      this.minIntervalMs = opts.minIntervalMs ?? 12;
      this.threshold = opts.threshold ?? 3;
      this.onSent = opts.onSent || null;
      this.onError = opts.onError || null;
      this.cmds = [];
      this.desired = null;
      this.sent = null;
      this.running = false;
      this._loopId = 0;
      this._writing = null;
      this.maxCmdRetries = opts.maxCmdRetries ?? 5;
      this.wake = null;
      this.stats = { writes: 0, errors: 0, cmdWrites: 0, frameWrites: 0, windowStart: performance.now(), windowWrites: 0, rate: 0 };
    }
    get def() { return P.PROFILES[this.profile] || P.PROFILES.ble; }

    setProfile(p) { this.profile = p; this.sent = null; this._kick(); }
    command(bytes) { this.cmds.push({ bytes, tries: 0 }); this._kick(); }
    /** Stop streaming frames (e.g. a built-in mode is running): drop any colour not yet sent,
     *  so it can't land after a mode command and cancel it. */
    clearFrame() { this.desired = null; this.sent = null; this._fresh = false; }
    /** Forget what we think the strip shows, so the next frame is re-sent in full. */
    invalidate() { this.sent = null; this._kick(); }

    setFrame(rgb) {
      if (!this.desired || this.desired.length !== rgb.length) {
        this.desired = new Uint8Array(rgb.length);
        this.sent = null;
      }
      this.desired.set(rgb);
      this._kick();
    }

    /** How many pixels still differ from what is shown (for the UI). */
    backlog() {
      if (!this.desired) return 0;
      if (!this.sent) return this.desired.length / 3;
      let n = 0;
      for (let i = 0; i < this.desired.length; i += 3) if (this._err(i) > this.threshold) n++;
      return n;
    }

    _err(i) {
      const d = this.desired, s = this.sent;
      return Math.max(Math.abs(d[i] - s[i]), Math.abs(d[i + 1] - s[i + 1]), Math.abs(d[i + 2] - s[i + 2]));
    }

    _kick() { if (this.wake) { const w = this.wake; this.wake = null; w(); } }

    _nextPacket() {
      if (this.cmds.length) {
        const item = this.cmds.shift();
        return { bytes: item.bytes, kind: 'cmd', item };
      }
      const d = this.desired;
      if (!d) return null;
      const def = this.def;
      const n = d.length / 3;
      if (!this.sent || this.sent.length !== d.length) {
        this.sent = new Uint8Array(d.length);
        this._fresh = true; // unknown state: send every pixel once
        this._freshIdx = 0;
      }
      if (!def.addressable || n === 1) {
        // whole-strip colour
        if (!this._fresh && this._err(0) <= this.threshold) return null;
        this._fresh = false;
        this.sent[0] = d[0]; this.sent[1] = d[1]; this.sent[2] = d[2];
        return { bytes: def.color(d[0], d[1], d[2]), kind: 'frame' };
      }
      // addressable: send the pixel that is furthest from its target (or next unsent pixel on a fresh start)
      let best = -1, bestErr = this.threshold;
      if (this._fresh) {
        this._freshIdx = this._freshIdx || 0;
        if (this._freshIdx < n) best = this._freshIdx++;
        else { this._fresh = false; this._freshIdx = 0; }
      }
      if (best < 0) {
        for (let p = 0; p < n; p++) {
          const e = this._err(p * 3);
          if (e > bestErr) { bestErr = e; best = p; }
        }
      }
      if (best < 0) return null;
      const i = best * 3;
      this.sent[i] = d[i]; this.sent[i + 1] = d[i + 1]; this.sent[i + 2] = d[i + 2];
      const black = d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0;
      return { bytes: black ? def.erase(best) : def.pixel(best, d[i], d[i + 1], d[i + 2]), kind: 'frame' };
    }

    currentRate() {
      const now = performance.now();
      const dt = now - this.stats.windowStart;
      if (dt >= 1500 && this.stats.windowWrites === 0) {
        this.stats.rate = 0;
        this.stats.windowStart = now;
      }
      return this.stats.rate;
    }

    start() {
      if (this.running) return;
      this.running = true;
      const loopId = ++this._loopId;
      (async () => {
        while (this.running && this._loopId === loopId) {
          if (this._writing) {
            try { await this._writing; } catch (_) { /* handled by owning loop */ }
            continue;
          }
          const pk = this._nextPacket();
          if (!pk) { await new Promise((r) => { this.wake = r; }); continue; }
          const t0 = performance.now();
          const raw = Promise.resolve().then(() => this.writeFn(pk.bytes));
          const p = raw.finally(() => { if (this._writing === p) this._writing = null; });
          this._writing = p;
          try {
            await p;
            if (!this.running || this._loopId !== loopId) break;
            this.stats.writes++; this.stats.windowWrites++;
            pk.kind === 'cmd' ? this.stats.cmdWrites++ : this.stats.frameWrites++;
            if (this.onSent) this.onSent(pk.bytes, pk.kind);
          } catch (e) {
            this.stats.errors++;
            if (pk.kind === 'cmd') {
              pk.item.tries++;
              if (pk.item.tries < this.maxCmdRetries && this.running && this._loopId === loopId) {
                this.cmds.unshift(pk.item); // bounded retry for commands; frames self-heal
              }
            } else {
              this.sent = null;
            }
            if (this.onError) this.onError(e);
            await sleep(150);
            if (!this.running || this._loopId !== loopId) break;
          }
          const now = performance.now();
          if (now - this.stats.windowStart >= 1000) {
            this.stats.rate = (this.stats.windowWrites * 1000) / (now - this.stats.windowStart);
            this.stats.windowStart = now; this.stats.windowWrites = 0;
          }
          const fps = pk.kind === 'frame' && this.def.maxFps;
          const wait = Math.max(this.minIntervalMs, fps ? 1000 / fps : 0) - (now - t0);
          if (wait > 0) await sleep(wait);
        }
      })();
    }
    stop() { this.running = false; this._loopId++; this._kick(); }
  }

  /** Web Bluetooth connection to one controller. */
  class BleDevice {
    constructor(device, { onNotify, onDisconnect } = {}) {
      this.device = device;
      this.char = null;
      this.onNotify = onNotify;
      this.onDisconnect = onDisconnect;
      this.noResponse = false;
      this._onCharChanged = (ev) => {
        const v = new Uint8Array(ev.target.value.buffer);
        if (this.onNotify) this.onNotify(v);
      };
      this._handler = () => {
        this._detachChar();
        if (this.onDisconnect) this.onDisconnect();
      };
      device.addEventListener('gattserverdisconnected', this._handler);
    }
    _detachChar() {
      if (this.char) {
        try { this.char.removeEventListener('characteristicvaluechanged', this._onCharChanged); } catch (_) { /* ignore */ }
        this.char = null;
      }
    }
    get connected() { return !!(this.device.gatt && this.device.gatt.connected && this.char); }
    async connect() {
      this._detachChar();
      const server = await this.device.gatt.connect();
      // MELK/ELK strips use FFF0/FFF3, LED LAMP strips FFE0/FFE1: use whichever this strip has
      let lastErr = null;
      for (const s of P.SERVICES) {
        try {
          const svc = await server.getPrimaryService(s.service);
          this.char = await svc.getCharacteristic(s.char);
          this.family = s.family;
          break;
        } catch (e) { lastErr = e; }
      }
      if (!this.char) throw new Error('no LED control service found on this device (' + (lastErr && lastErr.message) + ')');
      this.noResponse = !!this.char.properties.writeWithoutResponse;
      if (this.char.properties.notify) {
        try {
          await this.char.startNotifications();
          this.char.addEventListener('characteristicvaluechanged', this._onCharChanged);
        } catch (_) { /* notifications are optional */ }
      }
    }
    async write(bytes) {
      if (!this.char) throw new Error('not connected');
      if (this.noResponse && this.char.writeValueWithoutResponse) return this.char.writeValueWithoutResponse(bytes);
      if (this.char.writeValueWithResponse) return this.char.writeValueWithResponse(bytes);
      return this.char.writeValue(bytes);
    }
    disconnect() {
      this._detachChar();
      this.device.removeEventListener('gattserverdisconnected', this._handler);
      if (this.device.gatt && this.device.gatt.connected) this.device.gatt.disconnect();
    }
  }

  /** Simulated controller: decodes the real packets, so the preview shows what a device would display. */
  class SimDevice {
    constructor(profile, pixels, writesPerSec = 60) {
      this.profile = profile;
      this.writesPerSec = writesPerSec;
      this.state = { on: true, brightness: 100, mode: null, color: [0, 0, 0], pixels: new Uint8Array(Math.max(1, pixels) * 3), password: null };
      this.connected = true;
      this.log = [];
    }
    resize(pixels) {
      const n = Math.max(1, pixels) * 3;
      if (this.state.pixels.length !== n) { const p = new Uint8Array(n); p.set(this.state.pixels.subarray(0, Math.min(n, this.state.pixels.length))); this.state.pixels = p; }
    }
    async write(bytes) {
      await sleep(1000 / this.writesPerSec);
      SimDevice.decode(this.state, bytes);
    }
    static decode(st, b) {
      const h = b[0], t = b[8];
      const fill = (r, g, bl) => { for (let i = 0; i < st.pixels.length; i += 3) { st.pixels[i] = r; st.pixels[i + 1] = g; st.pixels[i + 2] = bl; } st.color = [r, g, bl]; st.mode = null; };
      if (h === 0x2a && t === 0xaf) { st.password = Array.from(b.slice(2, 6)); return 'password'; }
      if (h === 0x7e && t === 0xef && b[1] >= 0x04 && b[1] <= 0x08) { // ELK / MELK
        if (b[1] === 0x04 && b[2] === 0x04) { st.on = b[3] === 1; return 'power'; }
        if (b[1] === 0x07 && b[2] === 0x05 && b[3] === 0x03) { fill(b[4], b[5], b[6]); return 'color'; }
        if (b[1] === 0x04 && b[2] === 0x01) { st.brightness = b[3]; return 'brightness'; }
        if (b[1] === 0x05 && b[2] === 0x03) { st.mode = b[3]; return 'mode'; }
        if (b[1] === 0x05 && b[2] === 0x31) { st.mode = 0x100 + b[3]; return 'scene'; }
        if (b[1] === 0x07 && b[2] === 0x21) { st.ledCount = b[3] | (b[4] << 8); return 'ledcount'; }
        if (b[1] === 0x04 && b[2] === 0x02) return 'speed';
        return 'unknown';
      }
      if (h === 0x7e && t === 0xef) {
        if (b[1] === 0xff && b[2] === 0x04) { st.on = b[3] === 1; return 'power'; }
        if (b[1] === 0xff && b[2] === 0x05 && b[3] === 0x03) { fill(b[4], b[5], b[6]); return 'color'; }
        if (b[1] === 0xff && b[2] === 0x01) { st.brightness = b[3]; return 'brightness'; }
        if (b[1] === 0x01) { st.brightness = b[2]; return 'brightness'; }
        if (b[1] === 0xff && b[2] === 0x03) { st.mode = b[3]; return 'mode'; }
        if (b[1] === 0x03) { st.mode = b[2]; return 'mode'; }
        if (b[2] === 0x02 || b[1] === 0x02) return 'speed';
      }
      if (h === 0x7b && t === 0xbf) {
        if (b[1] === 0x04 && b[2] === 0x04) { st.on = b[3] === 1; return 'power'; }
        if (b[1] === 0xff && b[2] === 0x07) { fill(b[3], b[4], b[5]); return 'color'; }
        if (b[1] === 0x07) { fill(b[2], b[3], b[4]); return 'color'; }
        if (b[1] === 0xff && b[2] === 0x01) { st.brightness = b[4]; return 'brightness'; }
        if (b[1] === 0x01) { st.brightness = b[2]; return 'brightness'; }
        if (b[1] === 0xff && b[2] === 0x03) { st.mode = b[3]; return 'mode'; }
        if (b[1] === 0x03) { st.mode = b[2]; return 'mode'; }
        if (b[2] === 0x02 || b[1] === 0x02) return 'speed';
        return 'unknown';
      }
      if (h === 0x7c && t === 0xcf) {
        const idx = (b[5] << 8) | b[6];
        st.mode = null;
        if (b[1] === 0x02) { st.pixels.fill(0); return 'clear'; }
        if (idx * 3 + 2 < st.pixels.length) {
          if (b[1] === 0x00) { st.pixels[idx * 3] = b[2]; st.pixels[idx * 3 + 1] = b[3]; st.pixels[idx * 3 + 2] = b[4]; }
          if (b[1] === 0x01) { st.pixels[idx * 3] = 0; st.pixels[idx * 3 + 1] = 0; st.pixels[idx * 3 + 2] = 0; }
        }
        return 'pixel';
      }
      return 'unknown';
    }
    disconnect() { this.connected = false; }
  }

  const api = { StripLink, BleDevice, SimDevice };
  root.LedTransport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
