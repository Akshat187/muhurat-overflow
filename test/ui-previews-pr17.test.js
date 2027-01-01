import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "docs/ui-previews-pr17/index.html"), "utf8");

const SCREENS = ["home", "how", "find", "profile", "quote", "pool",
  "auth", "artist", "salon", "admin", "waitlist", "policies"];

// Visible copy only: comments/style/script must not satisfy or trip honesty checks
// (e.g. the header comment says "no ratings", the palette comment says "No blue").
const visible = html
  .replace(/<!--[\s\S]*?-->/g, " ")
  .replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&amp;/g, "&").replace(/\s+/g, " ");

// Style contexts only: <style> block + inline style="..." attributes.
const styleText = [
  ...[...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]),
  ...[...html.matchAll(/\bstyle="([^"]*)"/gi)].map((m) => m[1]),
].join("\n").replace(/\/\*[\s\S]*?\*\//g, " ");

// A colour is "blue" when its blue channel clearly dominates red and green.
// Ivory/white/gold pass (channels stay close); #2563eb / rgb(37,99,235) fail.
function isBlueRgb(r, g, b) { return b - r > 24 && b - g > 12; }

function blueOffences(css) {
  const bad = [];
  for (const m of css.matchAll(/#([0-9a-f]{3,8})\b/gi)) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) continue;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (isBlueRgb(r, g, b)) bad.push(m[0]);
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/gi))
    if (isBlueRgb(+m[1], +m[2], +m[3])) bad.push(m[0]);
  for (const m of css.matchAll(/hsla?\(\s*(\d{1,3})(?:deg)?[\s,]/gi)) {
    const hue = +m[1];
    if (hue >= 185 && hue <= 265) bad.push(m[0]); // cyan→blue→indigo band
  }
  for (const m of css.matchAll(/\b(blue|navy|teal|cyan|azure|indigo|skyblue|royalblue|steelblue|dodgerblue|deepskyblue|mediumblue|darkblue|lightblue|cornflowerblue|slateblue|darkcyan|darkturquoise|turquoise|aquamarine)\b/gi))
    bad.push(m[0]);
  return bad;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [relative(root, p).split("\\").join("/")];
  }).sort();
}

test("PR17 previews: all 12 screens present, preview-only location", () => {
  for (const s of SCREENS)
    assert.ok(html.includes(`id="screen-${s}"`), `missing screen ${s}`);
  assert.match(visible, /PREVIEW ONLY/);
  assert.match(visible, /Not the live website/);
  assert.match(visible, /labelled samples/);
});

test("PR17 previews: production public/ tree untouched, no preview leakage", () => {
  // Exact tree at PR17 base (main 3a65712). PR18-20 production UI must update
  // this list + hashes deliberately in the same PR that changes public/.
  assert.deepEqual(walk(join(root, "public")), [
    "public/app.js", "public/assets/artist-close.webp", "public/assets/artist-makeup.webp",
    "public/assets/artist.webp", "public/assets/bride-arch.webp", "public/assets/bride-detail.webp",
    "public/assets/bride-hero.webp", "public/assets/bride-story.webp", "public/assets/find-map-real.png",
    "public/assets/hero.webp", "public/assets/kit.webp", "public/assets/party.webp",
    "public/assets/route-map-real.png", "public/assets/salon-a.webp", "public/assets/salon-artist.webp",
    "public/assets/salon-room.webp", "public/assets/salon.webp", "public/classical-state.js",
    "public/config.js", "public/demo-engine.js", "public/favicon.ico", "public/favicon.svg",
    "public/google-map.js", "public/i18n.js", "public/index.html", "public/journey-state.js",
    "public/redesign.css", "public/redesign.js", "public/style.css", "public/ui-state.js",
  ]);
  // No preview file, marker or route anywhere in the shipped tree.
  for (const rel of walk(join(root, "public"))) {
    assert.doesNotMatch(rel, /preview/i, `preview file in production: ${rel}`);
    if (/\.(html|css|js|svg)$/.test(rel)) {
      const body = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(body, /ui-previews-pr17|PR17 PREVIEW|screen-(home|quote|pool)"/,
        `preview marker leaked into ${rel}`);
    }
  }
  // Production UI source byte-identical to base: previews change nothing live.
  const pinned = {
    "public/index.html": "cb49f7223119bc8574d2dcfc71739e7594134c1451f34d68b7a0062e57adfcf3",
    "public/style.css": "1ae4a26369ccd0b0088c5a952e06b12cab40fb26e44bfbf12100b52de39bfe1b",
    "public/redesign.css": "3e615f745aeda331fe6979373e233de9bea4944948d1b981d3a04be150f496b9",
    "public/app.js": "6d4edc453399b1cbfbd15b3571d97648d55cf125ff92a637925e5f378a693c17",
    "public/redesign.js": "0e488001d08e7ac571f13cb5adcc75a25a249c4021241315c4474d3ea03ccce4",
    "public/classical-state.js": "1a16d372b1fc0ac36fc2d58d84e9104709b9d03b713e327ea2f54108162b82ce",
    "public/i18n.js": "d9be93a79d7e602b5f4f4ce29f0b49a3a98f1c5a400dd4ad81da992518154571",
    "public/ui-state.js": "b8f206127a919c6881a8bc91b6f1fddf7806869d5e70e45eac922f7aab68fd35",
    "public/journey-state.js": "9bf1e8dd000674e8dfb77efcc9bff9dc0fda7d485d0e1cd54e41af47d1884b19",
    "public/demo-engine.js": "62412f8dfbfe6a22749e2c06299887fb5790a3fe167ba614044ef67433ddd869",
    "public/config.js": "904486afea9ec11717ec8ea8b75f91970e952e1e02a8d55ca709b0464480a538",
    "public/google-map.js": "7584521a4de3e63cdd916ca6baf65aadf398c141573c08de7f23f67f785122c6",
    "public/favicon.svg": "db309e98da8b0e926fa808906a814a7acfb530e63f5d24d652e2654cbf4690ee",
  };
  for (const [rel, sha] of Object.entries(pinned))
    assert.equal(createHash("sha256").update(readFileSync(join(root, rel))).digest("hex"), sha,
      `production UI changed in preview PR: ${rel}`);
});

test("PR17 previews: locked classical palette, no blue anywhere in styles", () => {
  for (const hex of ["#5B0F1D", "#FFF8EE", "#C99A3C"])
    assert.ok(styleText.toUpperCase().includes(hex), `missing ${hex}`);
  assert.deepEqual(blueOffences(styleText), [], "blue colour in preview styles");
  // Detector regression: every blue spelling must be caught, palette must pass.
  for (const blue of ["color:#2563eb", "color:#00f", "background:rgb(37, 99, 235)",
    "background:rgba(14,165,233,.5)", "color:hsl(217 91% 60%)", "border:1px solid blue",
    "color:navy", "color:teal"])
    assert.ok(blueOffences(blue).length > 0, `blue detector missed: ${blue}`);
  for (const ok of ["color:#5B0F1D", "background:#FFF8EE", "color:#C99A3C",
    "background:#EDF5EE", "color:#2E6B3E", "color:#fff"])
    assert.deepEqual(blueOffences(ok), [], `false blue positive: ${ok}`);
});

test("PR17 previews: honest terms, no invented price/rating/review/count", () => {
  // Locked terms stay visible.
  assert.match(visible, /10% commission|commission is 10%/);
  assert.match(visible, /0% on first 3 completed bookings/);
  assert.match(visible, /Certificate not required, proof of work required/);
  assert.match(visible, /Mehndi — coming later|Mehndi \(waitlist only\)/);
  assert.match(visible, /Hyderabad first/);
  assert.match(visible, /not a booking/);
  // Every rupee sign is a placeholder (₹—) or a field label (₹), never an amount.
  for (const m of visible.matchAll(/₹\s*(.)/g))
    assert.ok(m[1] === "—" || m[1] === ")", `invented amount near: ₹${m[1]}`);
  assert.doesNotMatch(visible, /(?:Rs\.?|\$)\s*\d/);
  // No ratings, reviews, testimonials or social-proof counts.
  assert.doesNotMatch(visible, /★|☆|\d(?:\.\d)?\s*\/\s*5|\d(?:\.\d)?\s*stars?\b/i);
  assert.doesNotMatch(visible, /testimonial|\d+\s*(?:reviews?|ratings?)\b|rated\s+\d/i);
  assert.doesNotMatch(visible, /\d[\d,]*\+?\s+(?:happy\s+)?(?:customers|clients|artists|salons)\s+(?:joined|trust|booked|served)/i);
  // No guarantees, scarcity or countdown pressure.
  assert.doesNotMatch(visible, /guaranteed?\s+(?:bookings?|income|customers?|earnings?)/i);
  assert.doesNotMatch(visible, /only\s+\d+\s+(?:seats?|slots?|spots?)\s+left|hurry|limited[- ]time|offer ends in/i);
  // Sample screens must label themselves as samples, not real supply.
  for (const s of ["find", "profile", "quote", "pool", "artist", "salon"]) {
    const start = html.indexOf(`id="screen-${s}"`);
    const section = html.slice(start, html.indexOf("</section>", start));
    assert.match(section, /[Ss]ample/, `screen ${s} shows unlabelled sample data`);
  }
});
