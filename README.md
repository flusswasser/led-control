# Multi-Strip LED Controller (Web Bluetooth)

This is a replacement controller for strips that use the **LED LAMP** app (`com.ledlamp`).
It connects to several strips at once and treats them as **one long canvas**, so a pattern
(rainbow, comet, fire, or your own painting) flows from one strip into the next.

## Run it

Web Bluetooth only works in Chrome or Edge, and only from `https://` or `http://localhost`.

**On a PC (Windows, macOS, ChromeOS), from this folder:**

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Then open http://localhost:8765 in Chrome or Edge.

**On an Android phone:** host the `web` folder on any HTTPS static host (GitHub Pages,
Netlify, Cloudflare Pages) and open that URL in Chrome. Opening the file directly from
storage won't work: Android Chrome needs `https://` for Bluetooth.

iPhone browsers don't support Web Bluetooth. That is the reason to build the native APK next.

## Use it

1. Click **+ Add strip** and pick a strip (they advertise as `LEDBLE-…`, `LEDDMX-…`, etc.).
   Repeat for each strip. Browsers ask once per device.
2. In **Strips**, put them in left-to-right order (◀ ▶). For each strip, set:
   * **Controller type**: detected from the name, and you can change it.
   * **Pixels**: for addressable LEDDMX-02/04 strips.
   * **Length on canvas**: how much of the pattern the strip covers.
   * **Gap after**: dark space between strips.
   * **Reversed**: for a strip mounted backwards.
3. Choose a pattern. **Combined** spreads one pattern across all strips. **Copy** gives every strip the full pattern.
4. **Paint** lets you draw directly on the preview bar.
5. **Built-in modes** sends each controller its own on-chip effect, with the right packet for its type.

The bottom row of the preview shows what each strip is actually displaying.
Use **+ Simulated** to try everything without hardware.

## How strips are driven

* **Single-colour strips** (LEDBLE, LEDDMX-00/01/03) can show only one colour at a time.
  Each one becomes one "pixel" of the combined pattern (the average colour of its slice).
* **Addressable strips** (LEDDMX-02/04/05/06) are driven pixel by pixel with the controller's
  paint command, `7C 00 R G B idx_hi idx_lo FF CF`. Each pixel costs one BLE write, so a
  60-pixel strip at about 80 writes/s redraws completely about once a second.
  Slow patterns and painting look great; fast patterns on long strips look softer.
  The link always fixes the most-wrong pixel first, so it never falls behind.

## Tests

```powershell
node test/run-tests.js
```

The tests check every packet against the bytes the stock app builds, plus the layout and sampling logic,
command ordering and coalescing, retries, and end-to-end decoding through the simulator.
