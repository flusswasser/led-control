/* BLE protocols for cheap RGB strip controllers. Every command is a single 9-byte write.
 *  - LED LAMP (com.ledlamp 4.3.7, NetConnectBle): service FFE0, write FFE1, names LEDBLE-/LEDDMX-/...
 *  - Magic Lantern (wl.smartled.rgb 6.11.14, BluetoothLEService): service FFF0, write FFF3, names MELK-... */
(function (root) {
  'use strict';

  const SERVICE_UUID = '0000ffe0-0000-1000-8000-00805f9b34fb';
  const CHAR_UUID = '0000ffe1-0000-1000-8000-00805f9b34fb';
  const ELK_SERVICE_UUID = '0000fff0-0000-1000-8000-00805f9b34fb';
  const ELK_CHAR_UUID = '0000fff3-0000-1000-8000-00805f9b34fb';
  // tried in order when connecting
  const SERVICES = [
    { service: ELK_SERVICE_UUID, char: ELK_CHAR_UUID, family: 'elk' },
    { service: SERVICE_UUID, char: CHAR_UUID, family: 'ledlamp' },
  ];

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

  // Built-in modes and scenes for ELK/MELK strips (Magic Lantern res/values/arrays.xml "modes_group*").
  const ELK_MODES = [["Basic", [[0, "Auto Play"], [1, "Magic Forward"], [2, "Magic Back"], [212, "7-Color Energy"], [193, "7-Color Jump"], [194, "R-G-B Jump"], [195, "Y-C-P Jump"], [196, "7-Color Strobe"], [197, "R-G-B Strobe"], [198, "Y-C-P Strobe"], [199, "7-Color Gradual"], [200, "R-Y Gradual"], [201, "R-P Gradual"], [202, "G-C Gradual"], [203, "G-Y Gradual"], [204, "B-P Gradual"], [205, "Red Marquee"], [206, "Green Marquee"], [207, "Blue Marquee"], [208, "Yellow Marquee"], [209, "Cyan Marquee"], [210, "Purple Marquee"], [211, "White Marquee"], [77, "7-Color Race"], [78, "7-Color Race Back"], [79, "R-G-B Race"], [80, "R-G-B Race Back"], [81, "Y-C-P Race"], [82, "Y-C-P Race Back"], [83, "7-Color Wave"], [84, "7-Color Wave Back"], [85, "R-G-B Wave"], [86, "R-G-B Wave Back"], [87, "Y-C-P Wave"], [88, "Y-C-P Wave Back"], [181, "7-Color Flush"], [182, "7-Color Flush Back"], [183, "R-G-B Flush"], [184, "R-G-B Flush Back"], [185, "Y-C-P Flush"], [186, "Y-C-P Flush Back"], [187, "7-Color Flush Close"], [188, "7-Color Flush Open"], [189, "R-G-B Flush Close"], [190, "R-G-B Flush Open"], [191, "Y-C-P Flush Close"], [192, "Y-C-P Flush Open"]]], ["Curtain", [[57, "7-Color Close"], [58, "7-Color Open"], [59, "R-G-B Close"], [60, "R-G-B Open"], [61, "Y-C-P Close"], [62, "Y-C-P Open"], [63, "Red Close"], [64, "Red Open"], [65, "Green Close"], [66, "Green Open"], [67, "Blue Close"], [68, "Blue Open"], [69, "Yellow Close"], [70, "Yellow Open"], [71, "Cyan Close"], [72, "Cyan Open"], [73, "Purple Close"], [74, "Purple Open"], [75, "White Close"], [76, "White Open"]]], ["Trans", [[3, "7-Color Trans"], [4, "7-Color Trans Back"], [5, "R-G-B Trans"], [6, "R-G-B Trans Back"], [7, "Y-C-P Trans"], [8, "Y-C-P Trans Back"], [9, "6-Color to Red"], [10, "6-Color to Red Back"], [11, "6-Color to Green"], [12, "6-Color to Green Back"], [13, "6-Color to Blue"], [14, "6-Color to Blue Back"], [15, "6-Color to Cyan"], [16, "6-Color to Cyan Back"], [17, "6-Color to Yellow"], [18, "6-Color to Yellow Back"], [19, "6-Color to Purple"], [20, "6-Color to Purple Back"], [21, "6-Color to White"], [22, "6-Color to White Back"]]], ["Water", [[39, "7-Color Water"], [40, "7-Color Water Back"], [41, "R-G-B Water"], [42, "R-G-B Water Back"], [43, "Y-C-P Water"], [44, "Y-C-P Water Back"], [45, "R-G Water"], [46, "R-G Water Back"], [47, "G-B Water"], [48, "G-B Water Back"], [49, "Y-B Water"], [50, "Y-B Water Back"], [51, "Y-C Water"], [52, "Y-C Water Back"], [53, "C-P Water"], [54, "C-P Water Back"], [55, "White Water"], [56, "White Water Back"]]], ["Flow", [[143, "W-R-W Flow"], [144, "W-R-W Flow Back"], [145, "W-G-W Flow"], [146, "W-G-W Flow Back"], [147, "W-B-W Flow"], [148, "W-B-W Flow Back"], [149, "W-Y-W Flow"], [150, "W-Y-W Flow Back"], [151, "W-C-W Flow"], [152, "W-C-W Flow Back"], [153, "W-P-W Flow"], [154, "W-P-W Flow Back"], [155, "R-W-R Flow"], [156, "R-W-R Flow Back"], [157, "G-W-G Flow"], [158, "G-W-G Flow Back"], [159, "B-W-B Flow"], [160, "B-W-B Flow Back"], [161, "Y-W-Y Flow"], [162, "Y-W-Y Flow Back"], [163, "C-W-C Flow"], [164, "C-W-C Flow Back"], [165, "P-W-P Flow"], [166, "P-W-P Flow Back"]]], ["Tail", [[23, "7-Color Tail"], [24, "7-Color Tail Back"], [25, "Red Tail"], [26, "Red Tail Back"], [27, "Green Tail"], [28, "Green Tail Back"], [29, "Blue Tail"], [30, "Blue Tail Back"], [31, "Yellow Tail"], [32, "Yellow Tail Back"], [33, "Cyan Tail"], [34, "Cyan Tail Back"], [35, "Purple Tail"], [36, "Purple Tail Back"], [37, "White Tail"], [38, "White Tail Back"]]], ["Run", [[89, "Red Running"], [91, "Green Running"], [93, "Blue Running"], [95, "Yellow Running"], [97, "Cyan Running"], [99, "Purple Running"], [101, "White Running"], [103, "7-Color Running"], [105, "R-G-B Running"], [107, "Y-C-P Running"], [109, "B-P-C-Y Running"], [111, "B-G-C-Y Running"], [113, "Red-Dot in White Running"], [115, "Green-Dot in Red Running"], [117, "Blue-Dot in Green Running"], [119, "Yellow-Dot in Blue Running"], [121, "Cyan-Dot in Yellow Running"], [123, "Purple-Dot in Cyan Running"], [125, "White-Dot in Purple Running"], [127, "White-Dot in Red Running"], [129, "7-Color in Red Running"], [131, "7-Color in Green Running"], [133, "7-Color in Blue Running"], [135, "7-Color in Yellow Running"], [137, "7-Color in Cyan Running"], [139, "7-Color in Purple Running"], [141, "7-Color in White Running"], [167, "Green-Dot in Blue Running"], [169, "Green-Dot in Red Running"], [171, "Red-Dot in Blue Running"], [173, "Cyan-Dot in Yellow Running"], [175, "Yellow-Dot in Purple Running"], [177, "White-Dot in Yellow Running"], [179, "Yellow-Dot in White Running"]]], ["RunBack", [[90, "Red Run Back"], [92, "Green Run Back"], [94, "Blue Run Back"], [96, "Yellow Run Back"], [98, "Cyan Run Back"], [100, "Purple Run Back"], [102, "White Run Back"], [104, "7-Color Run Back"], [106, "R-G-B Run Back"], [108, "Y-C-P Run Back"], [110, "B-P-C-Y Run Back"], [112, "B-G-C-Y Run Back"], [114, "Red-Dot in White Run Back"], [116, "Green-Dot in Red Run Back"], [118, "Blue-Dot in Green Run Back"], [120, "Yellow-Dot in Blue Run Back"], [122, "Cyan-Dot in Yellow Run Back"], [124, "Purple-Dot in Cyan Run Back"], [126, "White-Dot in Purple Run Back"], [128, "White-Dot in Red Run Back"], [130, "7-Color in Red Run Back"], [132, "7-Color in Green Run Back"], [134, "7-Color in Blue Run Back"], [136, "7-Color in Yellow Run Back"], [138, "7-Color in Cyan Run Back"], [140, "7-Color in Purple Run Back"], [142, "7-Color in White Run Back"], [168, "Green-Dot in Blue Run Back"], [170, "Green-Dot in Red Run Back"], [172, "Red-Dot in Blue Run Back"], [174, "Cyan-Dot in Yellow Run Back"], [176, "Yellow-Dot in Purple Run Back"], [178, "White-Dot in Yellow Run Back"], [180, "Yellow-Dot in White Run Back"]]]];
  const ELK_SCENES = [[1, "Sunrise"], [2, "Sunset"], [3, "Birthday"], [4, "Candlelight"], [5, "Fireworks"], [6, "Party"], [7, "Dating"], [8, "Starry sky"], [9, "Romantic"], [10, "Disco"], [11, "Rainbow"], [12, "Movie"], [13, "Christmas"], [14, "Flowing"], [15, "Sleeping"], [16, "Ocean"], [17, "Forest"], [18, "Reading"], [19, "Working"], [20, "Dazzle"], [21, "Gentle"], [22, "Wedding"], [23, "Snow"], [24, "Fire"], [25, "Lightning"], [26, "Valentine's Day"], [27, "Hallowmas"], [28, "Warning"]];

  const PROFILES = {
    // Magic Lantern / ELK controllers (MELK-OA10, -OB, -OC, -OE, -OT, -TX, ELK-BLEDOM).
    // No per-pixel command exists, so each strip is one colour; addressable ones still run on-chip effects.
    elk: {
      label: 'MELK / ELK strip (Magic Lantern)',
      addressable: false,
      // colour updates per second: writes are unacknowledged and these controllers glitch
      // when flooded; 30/s is already smooth for a whole-strip colour
      maxFps: 30,
      on: () => pkt([0x7e, 0x04, 0x04, 0x01, 0x00, 0x01, 0xff, 0x00, 0xef]),
      off: () => pkt([0x7e, 0x04, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef]),
      color: (r, g, b) => pkt([0x7e, 0x07, 0x05, 0x03, r, g, b, 0x10, 0xef]),
      brightness: (p) => pkt([0x7e, 0x04, 0x01, pct(p), 0xff, 0xff, 0xff, 0x00, 0xef]),
      mode: (m) => pkt([0x7e, 0x05, 0x03, m, 0x06, 0xff, 0xff, 0x00, 0xef]),
      speed: (s) => pkt([0x7e, 0x04, 0x02, pct(s), 0xff, 0xff, 0xff, 0x00, 0xef]),
      scene: (n) => pkt([0x7e, 0x05, 0x31, n, 0x07, 0xff, 0xff, 0x01, 0xef]),
      // number of LEDs on an addressable ("symphony") strip, used by the on-chip effects
      ledCount: (n) => {
        const c = clamp(n, 1, 2048);
        return pkt([0x7e, 0x07, 0x21, c & 0xff, (c >> 8) & 0xff, 0x00, 0xff, 0x00, 0xef]);
      },
    },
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
      pixel: (i, r, g, b) => {
        const idx = clamp(i, 0, 65535);
        return pkt([0x7c, 0x00, r, g, b, (idx >> 8) & 0xff, idx & 0xff, 0xff, 0xcf]);
      },
      erase: (i) => {
        const idx = clamp(i, 0, 65535);
        return pkt([0x7c, 0x01, 0, 0, 0, (idx >> 8) & 0xff, idx & 0xff, 0xff, 0xcf]);
      },
      clear: (n) => {
        const cnt = clamp(n, 0, 65535);
        return pkt([0x7c, 0x02, 0, 0, 0, (cnt >> 8) & 0xff, cnt & 0xff, 0xff, 0xcf]);
      },
    },
  };

  function detectProfile(name) {
    const n = String(name || '').toUpperCase();
    if (n.startsWith('MELK') || n.startsWith('ELK')) return 'elk';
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
    const p = [0, 2, 4, 6].map((o) => parseInt(h.slice(o, o + 2), 16));
    return pkt([0x2a, 0x02, ...p, (wd << 5) | d.getHours(), d.getMinutes(), 0xaf]);
  }

  const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');

  const api = { SERVICE_UUID, CHAR_UUID, ELK_SERVICE_UUID, ELK_CHAR_UUID, SERVICES, PROFILES, BLE_MODES, ELK_MODES, ELK_SCENES, detectProfile, passwordPacket, toHex };
  root.LedProtocol = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
