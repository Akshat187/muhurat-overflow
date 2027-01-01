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


function visibleText(fragment) {
  return fragment.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}
// Alternate-format dishonesty: invented amounts/ratings/testimonials/counts/
// guarantees/scarcity in any common spelling. Legitimate 6/6, 10%, 90 days,
// first 3 completed bookings and first 10 artists must not trip it.
function honestyOffences(text) {
  const patterns = [
    /₹\s*\d/, /\bINR\s*\d/i, /\b\d[\d,]*\s*(?:rupees?|rs\b)/i, /\b\d[\d,]*\s*\/-/,
    /(?:Rs\.?|\$)\s*\d/, /\bprice\s*(?:is|:)?\s*\d/i,
    /★|☆/, /\d(?:\.\d)?\s*(?:\/|out of)\s*5\b/i, /\d(?:\.\d)?\s*stars?\b/i,
    /\brated\s+\d/i, /\b\d+\s*(?:reviews?|ratings?)\b/i, /\btestimonials?\b/i,
    // Qualitative ratings: praise with no number is still an invented rating.
    /\b(?:highly|top|best|well)[-\s]rated\b/i, /\brated\s+(?:highly|excellent|outstanding|superb|great)\b/i,
    /\b(?:excellent|outstanding|superb|great|perfect)\s+(?:ratings?|reviews?)\b/i,
    /\b(?:ratings?|reviews?)\s*(?:is|:)?\s*(?:excellent|outstanding|superb|perfect)\b/i,
    /\b(?:one|two|three|four|five)[-\s]stars?\b/i, /\b\d[-\s]stars?\b/i,
    /\b(?:one|two|three|four|five)(?:\s+point\s+\w+)?\s+out of\s+(?:five|5)\b/i,
    /\b(?:customers?|clients?|brides?|users?)\s+(?:say|says|love|loved|recommend|trust|rate)\b/i,
    /\b(?:loved|trusted|recommended|rated)\s+by\s+(?:\w+\s+){0,2}(?:customers?|clients?|brides?|users?|salons?)\b/i,
    /\b(?:happy|satisfied)\s+(?:customers?|clients?|brides?)\b/i,
    /\b(?:what|hear what)\s+(?:our\s+)?(?:customers?|clients?|brides?)\s+say\b/i,
    /\b(?:reviews?|customers?|clients?)\s+say\b/i, /\bcustomer\s+favou?rite\b/i, /\bmost\s+loved\b/i,
    // Qualitative testimonials: first-person / attributed praise, no "testimonial" word needed.
    /\bI\s+(?:loved|love|recommend|highly recommend)\b/i, /\bhighly\s+recommend(?:ed)?\b/i,
    /\bmy\s+(?:makeup|experience|booking|look)\s+was\s+(?:amazing|wonderful|fantastic|excellent|perfect|great)\b/i,
    /\b(?:she|he|they|the artist)\s+did\s+an?\s+(?:amazing|wonderful|fantastic|excellent|great)\s+job\b/i,
    /\b(?:best|amazing|wonderful|fantastic|excellent|outstanding|perfect|great)\b[^.]{0,50}\b(?:ever|experience|service|makeup|artist|job)\b/i,
    /[“"][^”"]{10,}[”"]\s*(?:[—–~-]|by)\s*[A-Z][a-z]+/,
    /\b[A-Z][a-z]+\s+says?\s*:\s*[“"]/,
    /\b[A-Z][a-z]+\s*:\s*[“"][^”"]*\b(?:loved|love|amazing|wonderful|fantastic|excellent|perfect|great|recommend|book again)\b/i,
    /\b(?:will|would)\s+book\s+again\b/i,
    /\b[A-Z][a-z]+\s*:\s*I\s+(?:loved|love|recommend)\b/i,
    /\d[\d,]*\+?\s+(?:happy\s+)?(?:customers|clients|artists|salons)\s+(?:joined|trust|booked|served)/i,
    /guaranteed?\s+(?:bookings?|income|customers?|earnings?)/i, /\bearn\s+(?:₹|INR|Rs\.?|\d)/i,
    /only\s+\d+\s+(?:seats?|slots?|spots?)\s+left/i, /\bhurry\b|limited[- ]time|offer ends in/i,
  ];
  return patterns.filter((re) => re.test(text)).map(String);
}
const FOUNDING_PARTS = [/first 10 verified Hyderabad Party Makeup artists only/i,
  /0% commission on the first 3 completed bookings or 90 days/i, /whichever comes first/i,
  /then standard 10%/i, /No salon\/team founding slots/i];
function foundingComplete(text) { return FOUNDING_PARTS.every((re) => re.test(text)); }
function sampleLabelled(fragment) { return /\bsample\b/i.test(visibleText(fragment)); }
function publicLeakage(paths, bodies = {}) {
  const bad = [];
  for (const rel of paths) {
    if (/preview/i.test(rel)) bad.push(rel);
    if (bodies[rel] && /ui-previews-pr17|PR17 PREVIEW|screen-(home|quote|pool)"/.test(bodies[rel]))
      bad.push(rel);
  }
  return bad;
}

test("PR17 previews: all 12 screens present, preview-only location", () => {
  for (const s of SCREENS)
    assert.ok(html.includes(`id="screen-${s}"`), `missing screen ${s}`);
  assert.match(visible, /PREVIEW ONLY/);
  assert.match(visible, /Not the live website/);
  assert.match(visible, /labelled samples/);
});

test("PR17 previews: production public/ tree deliberate, no preview leakage", () => {
  // PR18-20 production UI updated this list + hashes deliberately in the same
  // PR that changed public/ (approved previews implemented, preview file stays in docs/).
  assert.deepEqual(walk(join(root, "public")), [
    "public/analytics.js", "public/app.js", "public/assets/artist-close.webp", "public/assets/artist-makeup.webp",
    "public/assets/artist.webp", "public/assets/bride-arch.webp", "public/assets/bride-detail.webp",
    "public/assets/bride-hero.webp", "public/assets/bride-story.webp", "public/assets/find-map-real.png",
    "public/assets/hero.webp", "public/assets/kit.webp", "public/assets/party.webp",
    "public/assets/route-map-real.png", "public/assets/salon-a.webp", "public/assets/salon-artist.webp",
    "public/assets/salon-room.webp", "public/assets/salon.webp", "public/classical-state.js",
    "public/config.js", "public/demo-engine.js", "public/favicon.ico", "public/favicon.svg",
    "public/google-map.js", "public/i18n.js", "public/index.html", "public/journey-state.js",
    "public/production-ui.css", "public/production-ui.js",
    "public/redesign.css", "public/redesign.js", "public/robots.txt", "public/sitemap.xml", "public/style.css",
    "public/ui-state.js",
  ]);
  assert.deepEqual(publicLeakage(walk(join(root, "public")),
    Object.fromEntries(walk(join(root, "public")).filter((r) => /\.(html|css|js|svg)$/.test(r))
      .map((r) => [r, readFileSync(join(root, r), "utf8")]))), []);
  // No preview file, marker or route anywhere in the shipped tree.
  for (const rel of walk(join(root, "public"))) {
    assert.doesNotMatch(rel, /preview/i, `preview file in production: ${rel}`);
    if (/\.(html|css|js|svg)$/.test(rel)) {
      const body = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(body, /ui-previews-pr17|PR17 PREVIEW|screen-(home|quote|pool)"/,
        `preview marker leaked into ${rel}`);
    }
  }
  // Production UI source pinned: any further public/ change must update hashes deliberately.
  const pinned = {
    "public/index.html": "6fc56f95d347b5b767368b4c7949528c7e17a3d02e01214c0078893e25d12742",
    "public/production-ui.css": "08885827433db385048ca10be2e3ccf9522972c4c96344899adbf71d7bffc0c1",
    "public/production-ui.js": "340cbb8088ea4b2343df00eb695749df22f6a5d2fc6c97b65c8badaef1c2f0e0",
    "public/analytics.js": "a013d87c12ce86b93b22d4523fd30e42234108a354843d352112a69dc31b07b9",
    "public/style.css": "1ae4a26369ccd0b0088c5a952e06b12cab40fb26e44bfbf12100b52de39bfe1b",
    "public/redesign.css": "3e615f745aeda331fe6979373e233de9bea4944948d1b981d3a04be150f496b9",
    "public/app.js": "0bb92eb64b32326bd9f0bc18573d54332e700ebf37d12ece7d81a6f80a41288f",
    "public/redesign.js": "0e488001d08e7ac571f13cb5adcc75a25a249c4021241315c4474d3ea03ccce4",
    "public/classical-state.js": "1a16d372b1fc0ac36fc2d58d84e9104709b9d03b713e327ea2f54108162b82ce",
    "public/i18n.js": "8e377406d2b3ab1da17924078c4c43e2885a8a59d5749bdf3d2466aa96d0dcaf",
    "public/ui-state.js": "b8f206127a919c6881a8bc91b6f1fddf7806869d5e70e45eac922f7aab68fd35",
    "public/journey-state.js": "9bf1e8dd000674e8dfb77efcc9bff9dc0fda7d485d0e1cd54e41af47d1884b19",
    "public/demo-engine.js": "62412f8dfbfe6a22749e2c06299887fb5790a3fe167ba614044ef67433ddd869",
    "public/config.js": "36df1b50876e20f6b72f5de9370b06cf007d39f3df6586d0bcd766acf42c71fc",
    "public/google-map.js": "7584521a4de3e63cdd916ca6baf65aadf398c141573c08de7f23f67f785122c6",
    "public/favicon.svg": "db309e98da8b0e926fa808906a814a7acfb530e63f5d24d652e2654cbf4690ee",
  };
  for (const [rel, sha] of Object.entries(pinned))
    assert.equal(createHash("sha256").update(readFileSync(join(root, rel))).digest("hex"), sha,
      `production UI changed without deliberate hash update: ${rel}`);
});

test("PR17 previews: locked classical palette, no blue anywhere in styles", () => {
  for (const hex of ["#5B0F1D", "#FFF8EE", "#C99A3C"])
    assert.ok(styleText.toUpperCase().includes(hex), `missing ${hex}`);
  assert.deepEqual(blueOffences(styleText), [], "blue colour in preview styles");
  // Detector regression: every blue spelling must be caught, palette must pass.
  for (const blue of ["color:#2563eb", "color:#00f", "background:rgb(37, 99, 235)",
    "background:rgba(14,165,233,.5)", "color:hsl(217 91% 60%)", "border:1px solid blue",
    "color:navy", "color:teal", "color:#0066CC", "color:rgb(0,102,204)", "color:hsl(210,100%,40%)", "color:dodgerblue"])
    assert.ok(blueOffences(blue).length > 0, `blue detector missed: ${blue}`);
  for (const ok of ["color:#5B0F1D", "background:#FFF8EE", "color:#C99A3C",
    "background:#EDF5EE", "color:#2E6B3E", "color:#fff"])
    assert.deepEqual(blueOffences(ok), [], `false blue positive: ${ok}`);
});

test("PR17 previews: honest terms, per-sample labels, complete founding offer", () => {
  assert.match(visible, /10% commission|commission is 10%/);
  assert.ok(foundingComplete(visible), "complete founding terms missing");
  // Every founding mention carries the complete terms in its own block.
  for (const block of html.split(/(?=<div class="(?:card|notice)|<p class="small muted">)/))
    if (/founding/i.test(visibleText(block)) && !/data-note|screen-artist/.test(block.slice(0, 200)))
      assert.ok(foundingComplete(visibleText(block)) || /Sample founding state/.test(block),
        `incomplete founding block: ${visibleText(block).slice(0, 120)}`);
  assert.match(visible, /Certificate not required, proof of work required/);
  assert.ok(visible.includes(
    "Party makeup includes skin preparation, base application, eye makeup and finishing."),
    "literal Party Makeup service description missing");
  assert.match(visible, /Mehndi — coming later|Mehndi \(waitlist only\)/);
  assert.match(visible, /Hyderabad first/);
  assert.match(visible, /not a booking/);
  for (const m of visible.matchAll(/₹\s*(.)/g))
    assert.ok(m[1] === "—" || m[1] === ")", `invented amount near: ₹${m[1]}`);
  assert.deepEqual(honestyOffences(visible), [], "dishonest alternate-format copy");
  // Per displayed sample, not one generic label per screen.
  const slice = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
  const findCards = [...html.matchAll(/<article class="card">[\s\S]*?<\/article>/g)].map((m) => m[0]);
  assert.equal(findCards.length, 2);
  const samples = {
    "home pool": slice('aria-label="Sample pool', "</div>\n  </div>"),
    "find card 1": findCards[0], "find card 2": findCards[1],
    profile: slice('id="screen-profile"', 'Ask for a quote'),
    quote: slice("Sample quote amounts", "Before you accept"),
    "pool card": slice("<h3>Pool ", "Artist route"),
    "route card": slice("<h3>Artist route", "state-board"),
    "pool steps": slice('aria-label="Booking progress"', "</ol>"),
    "artist offer": slice("<h3>New pool offer", "<h3>Your price"),
    "artist state": slice('id="screen-artist"', "New pool offer"),
    "salon approval": slice("<h3>Pool needing your approval", "</section>"),
    "admin tickets": slice("<h3>Support tickets", "<h3>System health"),
  };
  for (const [name, fragment] of Object.entries(samples))
    assert.ok(sampleLabelled(fragment), `unlabelled displayed sample: ${name}`);
});

test("PR17 previews: isolated guard regressions catch every failure mode", () => {
  // Preview copied into production under another path / marker in a real file.
  assert.ok(publicLeakage(["public/previews/index.html"]).length);
  assert.ok(publicLeakage(["public/app.js"], { "public/app.js": "x PR17 PREVIEW y" }).length);
  assert.deepEqual(publicLeakage(["public/app.js"], { "public/app.js": "clean" }), []);
  // Each blue form.
  for (const blue of ["color:#0066CC", "color:#00f", "background:rgb(37,99,235)",
    "color:hsl(217 91% 60%)", "color:blue", "color:navy", "color:teal"])
    assert.ok(blueOffences(blue).length, `blue missed ${blue}`);
  // Each alternate honesty format; legitimate terms pass.
  for (const bad of ["INR 500", "500 rupees", "500/-", "₹500", "Rs. 500", "$20",
    "4.8 out of 5", "4.8/5", "5 stars", "rated 4.8", "120 reviews", "Testimonial",
    "Customers say we are great", "Best makeup experience ever", "“Loved it so much” — Priya",
    "1000+ happy customers joined", "Guaranteed income", "Earn ₹5000", "Only 2 seats left", "Hurry",
    // Qualitative rating/testimonial praise with no number and no "testimonial" word.
    "Highly rated artist", "Top-rated artist", "Top-rated in Hyderabad", "Well rated by salons", "Rated excellent",
    "Priya testimonial", "Priya's testimonial", "Testimonial from Priya",
    "Excellent reviews", "Outstanding rating", "Rating: perfect", "Five-star artist", "5-star service",
    "Four point eight out of five", "Loved by Hyderabad brides", "Trusted by customers",
    "Recommended by clients", "Brides love her work", "Happy customers", "Satisfied clients",
    "What our customers say", "Reviews say she is great", "Customer favourite", "Most loved artist",
    "I loved my makeup", "Highly recommend her", "My makeup was amazing",
    "She did an amazing job", "Excellent makeup artist", "Great experience",
    "“My party look stayed perfect all evening” by Priya", "Priya says: “Wonderful work”",
    "Priya: “Loved my makeup, will book again”",
    "Priya: I loved the makeup and would book again"])
    assert.ok(honestyOffences(bad).length, `honesty missed: ${bad}`);
  assert.deepEqual(honestyOffences(
    "Pool 6/6, 10% commission, first 10 artists, 0% first 3 completed bookings or 90 days"), []);
  // Honest process copy is not a rating/testimonial: negation, admin review, proof.
  assert.deepEqual(honestyOffences(
    "No fake reviews or countdowns. Admin reviews evidence. Review next application. " +
    "Verified artist. Certificate not required, proof of work required. Sample card."), []);
  // Exact positive: ordinary descriptive copy is not praise, a rating or a testimonial.
  assert.deepEqual(honestyOffences(
    "Sample artist Priya offers Party Makeup in Hyderabad."), []);
  assert.deepEqual(honestyOffences(
    "Party makeup includes skin preparation, base application, eye makeup and finishing."), []);
  // Removing an individual sample label is caught.
  assert.ok(sampleLabelled('<article><span>Sample card</span>Verified artist</article>'));
  assert.ok(!sampleLabelled("<article>Verified artist</article>"));
  // Removing the 90-day or three-booking limit breaks founding completeness.
  const full = "first 10 verified Hyderabad Party Makeup artists only, 0% commission on the " +
    "first 3 completed bookings or 90 days, whichever comes first, then standard 10%. " +
    "No salon/team founding slots";
  assert.ok(foundingComplete(full));
  assert.ok(!foundingComplete(full.replace(" or 90 days", "")));
  assert.ok(!foundingComplete(full.replace("first 3 completed bookings or ", "")));
  assert.ok(!foundingComplete(full.replace("first 10 verified Hyderabad Party Makeup artists only", "artists")));
});
