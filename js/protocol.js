/* LED LAMP BLE protocol — packet builders reverse-engineered from com.ledlamp 4.3.7
 * (com.home.net.NetConnectBle). Every command is a single 9-byte write to FFE1. */
(function (root) {
  'use strict';

  const SERVICE_UUID = '0000ffe0-0000-1000-8000-00805f9b34fb';
  const CHAR_UUID = '0000ffe1-0000-1000-8000-00805f9b34fb';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
  const u8 = (v) => clamp(v, 0, 255);
  const pct = (v) => clamp(v, 0, 100);
  const pkt = (arr) => {
    if (arr.length !== 9) throw new Error('packet must be 9 bytes, got ' + arr.length);
    return Uint8Array.from(arr, u8);
  };

  // Built-in modes for LEDBLE strips (res/values/arrays.xml "ble_mode").
  const BLE_MODES = [
    [0x87, 'Tricolour jump'], [0x88, 'Seven-colour jump'], [0x89, 'Tricolour gradient'],
    [0x8a, 'Seven-colour gradient'], [0x8b, 'Red gradient'], [0x8c, 'Green gradient'],
    [0x8d, 'Blue gradient'], [0x8e, 'Yellow gradient'], [0x8f, 'Cyan gradient'],
    [0x90, 'Purple gradient'], [0x91, 'White gradient'], [0x92, 'Red-green gradient'],
    [0x93, 'Red-blue gradient'], [0x94, 'Green-blue gradient'], [0x95, 'Seven-colour flash'],
    [0x96, 'Red flash'], [0x97, 'Green flash'], [0x98, 'Blue flash'], [0x99, 'Yellow flash'],
    [0x9a, 'Cyan flash'], [0x9b, 'Purple flash'], [0x9c, 'White flash'], [0x9d, 'Seven-colour breathe'],
  ];

  const PROFILES = {
    // LEDBLE-00/01/02, LEDCAR-00, LEDSTAGE, LEDLIGHT
    ble: {
      label: 'Single-colour strip (LEDBLE)',
      addressable: false,
      on: () => pkt([0x7e, 0xff, 0x04, 0x01, 0x00, 0xff, 0xff, 0x00, 0xef]),
      off: () => pkt([0x7e, 0xff, 0x04, 0x00, 0x00, 0xff, 0xff, 0x00, 0xef]),
      color: (r, g, b) => pkt([0x7e, 0xff, 0x05, 0x03, r, g, b, 0xff, 0xef]),
      brightness: (p) => pkt([0x7e, 0xff, 0x01, pct(p), 0x00, 0xff, 0xff, 0xff, 0xef]),
      mode: (m) => pkt([0x7e, 0xff, 0x03, m, 0x03, 0xff, 0xff, 0xff, 0xef]),
      speed: (s) => pkt([0x7e, 0xff, 0x02, pct(s), 0x00, 0xff, 0xff, 0xff, 0xef]),
    },
    // LEDBLE-03/04/05 use a shorter command layout
    ble03: {
      label: 'Single-colour strip (LEDBLE-03/04/05)',
      addressable: false,
      on: () => pkt([0x7e, 0xff, 0x04, 0x01, 0x00, 0xff, 0xff, 0x00, 0xef]),
      off: () => pkt([0x7e, 0xff, 0x04, 0x00, 0x00, 0xff, 0xff, 0x00, 0xef]),
      color: (r, g, b) => pkt([0x7e, 0xff, 0x05, 0x03, r, g, b, 0xff, 0xef]),
      brightness: (p) => pkt([0x7e, 0x01, pct(p), 0x00, 0xff, 0xff, 0xff, 0xff, 0xef]),
      mode: (m) => pkt([0x7e, 0x03, m, 0x00, 0xff, 0xff, 0xff, 0xff, 0xef]),
      speed: (s) => pkt([0x7e, 0x02, pct(s), 0x00, 0xff, 0xff, 0xff, 0xff, 0xef]),
    },
    // LEDDMX-00/01/03: SPI controller, whole-strip colour + on-device effects
    dmx: {
      label: 'Pixel controller, whole-strip only (LEDDMX-00/01/03)',
      addressable: false,
      on: () => pkt([0x7b, 0x04, 0x04, 0x01, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      off: () => pkt([0x7b, 0x04, 0x04, 0x00, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      color: (r, g, b) => pkt([0x7b, 0xff, 0x07, r, g, b, 0x00, 0xff, 0xbf]),
      brightness: (p) => pkt([0x7b, 0xff, 0x01, Math.floor((pct(p) * 32) / 100), pct(p), 0x00, 0xff, 0xff, 0xbf]),
      mode: (m) => pkt([0x7b, 0xff, 0x03, m, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      speed: (s) => pkt([0x7b, 0xff, 0x02, pct(s), 0xff, 0x00, 0xff, 0xff, 0xbf]),
    },
    // LEDDMX-02/04 (and 05/06, same command layout): per-pixel "graffiti" painting
    dmx02: {
      label: 'Addressable pixel strip (LEDDMX-02/04/05/06)',
      addressable: true,
      on: () => pkt([0x7b, 0x04, 0x04, 0x01, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      off: () => pkt([0x7b, 0x04, 0x04, 0x00, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      color: (r, g, b) => pkt([0x7b, 0x07, r, g, b, 0x00, 0xff, 0xff, 0xbf]),
      brightness: (p) => pkt([0x7b, 0x01, pct(p), 0x00, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      mode: (m) => pkt([0x7b, 0x03, m, 0xff, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      speed: (s) => pkt([0x7b, 0x02, pct(s), 0x00, 0xff, 0xff, 0xff, 0xff, 0xbf]),
      pixel: (i, r, g, b) => pkt([0x7c, 0x00, r, g, b, (i >> 8) & 0xff, i & 0xff, 0xff, 0xcf]),
      erase: (i) => pkt([0x7c, 0x01, 0, 0, 0, (i >> 8) & 0xff, i & 0xff, 0xff, 0xcf]),
      clear: (n) => pkt([0x7c, 0x02, 0, 0, 0, (n >> 8) & 0xff, n & 0xff, 0xff, 0xcf]),
    },
  };

  function detectProfile(name) {
    const n = String(name || '').toUpperCase();
    if (/^LEDDMX-0[2456]-/.test(n)) return 'dmx02';
    if (n.startsWith('LEDDMX') || n.startsWith('LEDCAR-01') || n.startsWith('LEDCAR-02')) return 'dmx';
    if (/^LEDBLE-0[345]-/.test(n)) return 'ble03';
    return 'ble';
  }

  // 2A 02 P1 P2 P3 P4 (weekday<<5 | hour) minute AF — weekday Mon=1..Sun=7
  function passwordPacket(hex8, date) {
    const h = String(hex8 || 'A1234567').replace(/[^0-9a-f]/gi, '').padEnd(8, '0').slice(0, 8);
    const d = date || new Date();
    const wd = d.getDay() === 0 ? 7 : d.getDay();
    const p = [0, 2, 4, 6].map((o) => parseInt(h.substr(o, 2), 16));
    return pkt([0x2a, 0x02, ...p, (wd << 5) | d.getHours(), d.getMinutes(), 0xaf]);
  }

  const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');

  const api = { SERVICE_UUID, CHAR_UUID, PROFILES, BLE_MODES, detectProfile, passwordPacket, toHex };
  root.LedProtocol = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
