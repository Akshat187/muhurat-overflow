import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const html = read("public/index.html");
const css = read("public/production-ui.css");
const js = read("public/production-ui.js");
const visible = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");

// Same robust detectors as PR17 previews, now applied to production copy/CSS.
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

function honestyOffences(text) {
  const patterns = [
    /₹\s*\d/, /\bINR\s*\d/i, /\b\d[\d,]*\s*(?:rupees?|rs\b)/i, /\b\d[\d,]*\s*\/-/,
    /(?:Rs\.?|\$)\s*\d/, /\bprice\s*(?:is|:)?\s*\d/i,
    // Bare amount with a unit is a price even without ₹: "5000 per guest".
    /\b\d[\d,]*\s*(?:per\s+(?:guest|booking|person|client|salon)|each)\b/i,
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

test("PR18-20 production UI: approved palette, no blue, accessible targets", () => {
  for (const hex of ["#5B0F1D", "#FFF8EE", "#C99A3C"])
    assert.ok(css.toUpperCase().includes(hex), `missing ${hex}`);
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  const inlineStyles = [...html.matchAll(/\bstyle="([^"]*)"/gi)].map((m) => m[1]).join("\n");
  assert.deepEqual(blueOffences(cssNoComments), [], "blue colour in production-ui.css");
  assert.deepEqual(blueOffences(inlineStyles), [], "blue colour in inline styles");
  for (const blue of ["color:#2563eb", "color:#00f", "background:rgb(37, 99, 235)",
    "background:rgba(14,165,233,.5)", "color:hsl(217 91% 60%)", "border:1px solid blue",
    "color:navy", "color:teal", "color:#0066CC", "color:rgb(0,102,204)",
    "color:hsl(210,100%,40%)", "color:dodgerblue"])
    assert.ok(blueOffences(blue).length > 0, `blue detector missed: ${blue}`);
  for (const ok of ["color:#5B0F1D", "background:#FFF8EE", "color:#C99A3C",
    "background:#EDF5EE", "color:#2E6B3E", "color:#fff"])
    assert.deepEqual(blueOffences(ok), [], `false blue positive: ${ok}`);
  assert.match(css, /min-height:44px/);
  assert.match(css, /min-height:48px/);
  assert.match(css, /:focus-visible\{outline:3px solid var\(--mu-gold\)/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /@media\(max-width:360px\)/);
  assert.match(css, /Noto Serif Devanagari/);
  assert.match(css, /Noto Sans Devanagari/);
  assert.ok(html.includes('<link rel="stylesheet" href="production-ui.css">'));
  assert.ok(html.includes('<body class="redesign-complete production-ui">'));
});

test("PR18 public/customer: city check, enquiry/waitlist, honest quote", () => {
  for (const id of ["cityCheckForm", "cityCheckCity", "cityCheckArea", "cityCheckStatus",
    "cityEnquiryForm", "enquiryKind", "enquiryCity", "enquiryEmail", "enquiryConsent",
    "cityEnquiryStatus"])
    assert.ok(html.includes(`id="${id}"`), `missing ${id}`);
  assert.match(visible, /Hyderabad first/);
  assert.match(visible, /This is not a booking and no payment is taken/);
  assert.match(visible, /never show fake availability/);
  assert.match(visible, /Mehndi is waitlist only/);
  assert.match(visible, /Artist sets the price/);
  assert.match(visible, /₹—/);
  assert.match(visible, /10% of the completed service amount/);
  assert.match(visible, /not added on top of the customer total/);
  assert.match(visible, /first 10 verified Hyderabad Party Makeup artists only/);
  assert.match(visible, /0% commission on the first 3 completed bookings or 90 days after approval, whichever comes first, then standard 10%/);
  assert.match(visible, /No salon\/team founding slots/);
  assert.match(visible, /Certificate not required, proof of work required/);
  assert.match(html, /<button type="button" disabled aria-disabled="true">Accept quote/);
  // Wiring uses existing server APIs only; success only after server reply.
  for (const path of ["/api/serviceability", "/api/enquiries", "/api/city-waitlist"])
    assert.ok(js.includes(path), `missing ${path}`);
  assert.match(js, /consent: true/);
  assert.doesNotMatch(js, /FEATURE_|razorpay|manual-upi|quotes\/accept/i);
});

test("PR19 artist/salon + PR20 admin/support: workspaces preserved, flags OFF copy", () => {
  for (const view of ["pool", "auth", "vendor", "find", "how", "salon", "artist", "admin"])
    assert.ok(html.includes(`data-view="${view}"`), `missing view ${view}`);
  for (const id of ["salonDash", "artistDash", "adminDash", "adminVerify", "adminPools",
    "adminPayments", "adminMonitoring", "adminAudit", "policies"])
    assert.ok(html.includes(`id="${id}"`), `missing ${id}`);
  for (const sel of [".workspace", ".ws-sidebar", ".ws-next-action", ".dash-card",
    "#view-admin .ws-sidebar", ".admin-ops-panel", ".artist-today-panel"])
    assert.ok(css.includes(sel), `missing selector ${sel}`);
  assert.match(visible, /Real booking OFF until launch checks pass/);
  assert.match(visible, /Supervised Hyderabad pilot/);
  // No duplicate top+left dashboard nav added by this PR.
  assert.equal((html.match(/class="topnav"/g) || []).length, 1);
  assert.equal((html.match(/class="bottomnav"/g) || []).length, 1);
  assert.doesNotMatch(visible, /top-rated|highly rated|rated excellent/i);
});

test("PR18-20 production copy: PR17 honesty guards on visible text", () => {
  // Chunk-level: an amount is allowed only in a chunk labelled demo/sample/
  // illustrative, or the exact budget-filter thresholds beside Sort results.
  // Every other offence (ratings, testimonials, guarantees, scarcity,
  // alternate-format amounts) fails anywhere in production visible copy.
  const amountOnly = (o) => o.every((x) => x.includes("₹") || x.includes("INR") ||
    x.includes("rupees") || x.includes("price") || x.includes("per\\s+"));
  for (const chunk of visible.split(/(?<=[.!?])\s+|✦|◆/)) {
    const offences = honestyOffences(chunk);
    if (!offences.length) continue;
    const labelled = /\b(demo|sample|illustrative|illustration)\b/i.test(chunk);
    const budgetFilter = /Sort results/.test(chunk) &&
      ["₹10,000", "₹15,000", "₹25,000", "₹40,000"].every((a) => chunk.includes(a));
    assert.ok(amountOnly(offences) && (labelled || budgetFilter),
      `dishonest production copy: ${chunk.slice(0, 160)} :: ${offences}`);
  }
  assert.ok(foundingComplete(visible), "complete founding terms missing in production copy");
  // Detector regressions: alternate formats + qualitative praise must be caught.
  for (const bad of ["INR 500", "500 rupees", "500/-", "₹500", "Rs. 500", "$20",
    "5000 per guest", "5,000 per guest", "₹5000 per guest", "5000 each", "5000 per booking",
    "4.8 out of 5", "4.8/5", "5 stars", "rated 4.8", "120 reviews", "Testimonial",
    "Highly rated artist", "Top-rated artist", "Rated excellent", "Excellent reviews",
    "Five-star artist", "Loved by Hyderabad brides", "Happy customers",
    "I loved my makeup", "Priya: I loved the makeup and would book again",
    "Guaranteed income", "Only 2 seats left", "Hurry"])
    assert.ok(honestyOffences(bad).length, `honesty missed: ${bad}`);
  assert.deepEqual(honestyOffences(
    "Pool 6/6, 10% commission, first 10 artists, 0% first 3 completed bookings or 90 days"), []);
  assert.deepEqual(honestyOffences(
    "Party makeup includes skin preparation, base application, eye makeup and finishing."), []);
  assert.deepEqual(honestyOffences(
    "No fake reviews or countdowns. Admin reviews evidence. Verified artist. " +
    "Certificate not required, proof of work required."), []);
  const full = "first 10 verified Hyderabad Party Makeup artists only, 0% commission on the " +
    "first 3 completed bookings or 90 days, whichever comes first, then standard 10%. " +
    "No salon/team founding slots";
  assert.ok(foundingComplete(full));
  assert.ok(!foundingComplete(full.replace(" or 90 days", "")));
});

test("PR34 per-sample production amounts: every sample amount labelled, bare 5000 example-only", () => {
  const i18n = read("public/i18n.js");
  const app = read("public/app.js");
  const LABEL = /\b(demo|sample|example|illustrative|illustration)\b|डेमो|उदाहरण|नमूना/i;
  // A segment carrying a sample amount must carry its own label in the same
  // segment — a label in a neighbouring heading/chunk does not count.
  const segmentOffences = (segments) => segments.filter((s) =>
    /(?:₹\s*[\d,]+|\b5000\s+each\b)/.test(s) && !LABEL.test(s));
  const grab = (re) => [...html.matchAll(re)].map((m) => m[0]);
  const segments = [
    ...grab(/<div class="story-card[^>]*>[\s\S]*?<\/div>/g),
    ...grab(/<div class="story-backup">[\s\S]*?<\/div>/g),
    ...grab(/<div class="story-money">[\s\S]*?<\/div>/g)[0]
      .match(/<span>[\s\S]*?<\/span>/g),
    ...grab(/<div><b id="money(?:Gross|Pays|Keeps)"[\s\S]*?<\/div>/g),
    ...grab(/<li><b>₹1,500<\/b>[\s\S]*?<\/li>/g),
  ];
  assert.equal(segments.length, 3 + 1 + 3 + 3 + 1, "sample amount segments changed");
  assert.deepEqual(segmentOffences(segments), [],
    "sample amount without its own demo/example label");
  // Isolated regressions: unlabelled sample caught, labelled passes, and
  // removing one real label is caught.
  assert.equal(segmentOffences(["<div>Salon A ₹5,000 each</div>"]).length, 1);
  assert.deepEqual(segmentOffences(["<div>Salon A ₹5,000 each · demo</div>"]), []);
  assert.equal(segmentOffences(segments.map((s, i) =>
    i === 0 ? s.replace(/demo/i, "") : s)).length, 1);
  // Component-level scan: EVERY rendered container carrying an amount
  // must carry its own demo/sample/example label inside that same
  // component — div/span/heading, but also section/article/aside/main/
  // header/footer/nav/figure/figcaption/blockquote/a/label/td/th/dt/dd/
  // summary/small/strong/... (a whitelist was the bypass: an amount moved
  // into an unlisted container inside a labelled <div> escaped the scan).
  // A label in a neighbouring heading/sibling/ancestor does NOT count.
  // Parent-own-text rule: an amount in an element's OWN text needs the
  // label in that same own text — a label buried in a descendant
  // ("<div>₹5,000 per guest <span>demo</span></div>") does not cover it,
  // and a parent-own label does not cover a descendant amount component.
  // Inline formatting (b/strong/em/i/u/mark/sub/sup) is not a component:
  // its amount belongs to the parent component, which must carry a label
  // outside any heading (real markup: "<b>₹10,000</b><small>demo</small>").
  // Exact budget-filter chips are the only unlabelled amounts allowed
  // (filter thresholds, not prices). HTML comments are stripped first:
  // a label inside a comment is not rendered and covers nothing.
  const AMOUNT = /(?:₹\s*[\d,]+|\b\d[\d,]*\s*(?:per\s+(?:guest|booking|person|client|salon)|each)\b)/i;
  const componentOffences = (src) => {
    // HTML comments (and bogus-comment declarations) are not rendered:
    // a label inside one must not excuse a real amount, and an amount
    // inside one is not production copy. Strip before tokenising, so a
    // ">" inside a comment cannot leak its text into the scan either.
    src = src.replace(/<!--[\s\S]*?(?:--!>|-->|$)/g, " ")
      .replace(/<![^>]*>/g, " ").replace(/<\?[^>]*>/g, " ");
    const offences = [], stack = [], pendingInline = [];
    const VOID = new Set(["img", "input", "br", "hr", "meta", "link", "source", "wbr", "col", "area", "base", "embed", "track"]);
    const SKIP = new Set(["script", "style", "head", "title", "template", "noscript"]);
    const INLINE = new Set(["b", "strong", "em", "i", "u", "s", "mark", "sub", "sup"]);
    const HEADING = /^h[1-6]$/;
    const excepted = (el) => el.attrs.includes('id="budgetChips"') ||
      (el.tagName === "button" && /data-budget="(?:10000|15000|25000|40000)"/.test(el.attrs));
    const closeEl = (el, parent) => {
      el.labelOutsideHeading = LABEL.test(el.own) || el.childLabel;
      // Resolve inline-formatting amounts deferred to this parent: the
      // parent component must carry a label outside any heading.
      for (let i = pendingInline.length - 1; i >= 0; i--) {
        if (pendingInline[i].parent !== el) continue;
        const [p] = pendingInline.splice(i, 1);
        if (!el.labelOutsideHeading) {
          offences.push(`<${p.el.tagName}> ${p.el.text.replace(/\s+/g, " ").trim().slice(0, 100)}`);
          el.childOffence = true;
        }
      }
      // Full-text check catches amounts split across children; exact
      // budget-chip thresholds are stripped so ancestors of the chips
      // are not flagged for the excepted filter amounts alone.
      el.amount = !excepted(el) && (AMOUNT.test(el.own) || el.childAmount ||
        AMOUNT.test(el.text.replace(/₹\s*(?:10,000|15,000|25,000|40,000)\b/g, "")));
      let offence = false;
      if (!excepted(el) && el.amount) {
        if (!INLINE.has(el.tagName) && AMOUNT.test(el.own) && !LABEL.test(el.own))
          offence = true; // parent own amount, label only in a descendant
        else if (INLINE.has(el.tagName) && !LABEL.test(el.text)) {
          if (parent) pendingInline.push({ el, parent });
          else offence = true;
        } else if (!INLINE.has(el.tagName) && !LABEL.test(el.text) && !el.childOffence)
          offence = true; // innermost unlabelled amount container
      }
      if (offence)
        offences.push(`<${el.tagName}> ${el.text.replace(/\s+/g, " ").trim().slice(0, 100)}`);
      if (parent) {
        parent.childAmount ||= el.amount;
        if (!HEADING.test(el.tagName)) parent.childLabel ||= el.labelOutsideHeading;
        parent.childOffence ||= offence || el.childOffence;
      }
    };
    let skipDepth = 0;
    for (const tok of src.split(/(<[^>]+>)/)) {
      const tag = tok.match(/^<\s*(\/?)\s*([a-z][a-z0-9-]*)([^>]*)>$/i);
      if (!tag) {
        if (!skipDepth && stack.length) {
          for (const el of stack) el.text += tok;
          stack[stack.length - 1].own += tok;
        }
        continue;
      }
      // Tag boundary is a word boundary: "<b>₹1,500</b><small>demo</small>"
      // must read "₹1,500 demo", not "₹1,500demo" (label would vanish).
      if (!skipDepth) {
        for (const el of stack) el.text += " ";
        if (stack.length) stack[stack.length - 1].own += " ";
      }
      const [, closing, name, attrs] = tag;
      const tagName = name.toLowerCase();
      if (SKIP.has(tagName)) { skipDepth = Math.max(0, skipDepth + (closing ? -1 : 1)); continue; }
      if (skipDepth || VOID.has(tagName) || /\/\s*$/.test(attrs)) continue;
      if (!closing) {
        stack.push({ tagName, attrs, text: "", own: "",
          childAmount: false, childLabel: false, childOffence: false });
        continue;
      }
      const idx = stack.map((e) => e.tagName).lastIndexOf(tagName);
      if (idx < 0) continue;
      // Pop through the match so implicitly-closed elements (li/p/td/tr)
      // are evaluated too, not silently discarded.
      while (stack.length > idx) {
        const el = stack.pop();
        closeEl(el, stack[stack.length - 1]);
      }
    }
    while (stack.length) { const el = stack.pop(); closeEl(el, stack[stack.length - 1]); }
    return offences;
  };
  assert.deepEqual(componentOffences(html), [],
    "amount component without its own demo/example label");
  // Bypass regressions: neighbour/ancestor label must not cover the amount.
  assert.equal(componentOffences(
    "<section><h2>Demo</h2><div>₹5,000 per guest</div></section>").length, 1);
  assert.equal(componentOffences(
    "<div>Demo example</div><div>5000 per guest</div>").length, 1);
  assert.equal(componentOffences(
    "<div class=\"card\"><small>demo</small><p>₹5,000 per guest</p></div>").length, 1);
  assert.deepEqual(componentOffences(
    "<div>₹5,000 per guest · demo example</div>"), []);
  assert.deepEqual(componentOffences(
    "<p>Example: 5000 per guest — enter your actual price</p>"), []);
  // Span/heading bypass regressions: an amount in a <span> or heading is a
  // component too — a label in a sibling heading or ancestor <div> does
  // not cover it; the label must be inside that span/heading itself.
  assert.equal(componentOffences("<span>₹5,000 per guest</span>").length, 1);
  assert.equal(componentOffences("<span>5000 per guest</span>").length, 1);
  for (const h of ["h1", "h2", "h3", "h4", "h5", "h6"])
    assert.equal(componentOffences(`<${h}>₹5,000 per guest</${h}>`).length, 1,
      `heading ${h} amount escaped component scan`);
  assert.equal(componentOffences(
    "<div><h2>Demo</h2><span>₹5,000 per guest</span></div>").length, 1);
  assert.equal(componentOffences(
    "<div>Demo example<h2>₹5,000 per guest</h2></div>").length, 1);
  assert.equal(componentOffences(
    "<div><span>demo</span><span>₹5,000 per guest</span></div>").length, 1);
  assert.deepEqual(componentOffences(
    "<span>₹5,000 per guest · demo example</span>"), []);
  assert.deepEqual(componentOffences(
    "<h2>Demo example: ₹5,000 per guest</h2>"), []);
  assert.deepEqual(componentOffences(
    "<div><h2>Demo</h2><span>₹5,000 per guest · demo</span></div>"), []);
  // All-containers regressions: no container type escapes the scan, and
  // an ancestor/sibling label does not cover an amount component.
  for (const c of ["section", "article", "aside", "main", "header", "footer",
    "nav", "figure", "figcaption", "blockquote", "a", "label", "td", "th",
    "dt", "dd", "summary", "details", "fieldset", "legend", "address",
    "caption", "small", "strong", "em", "li", "tr", "button", "form", "ul", "table"])
    assert.equal(componentOffences(`<${c}>₹5,000 per guest</${c}>`).length, 1,
      `container ${c} amount escaped component scan`);
  assert.equal(componentOffences(
    "<div>Demo <small>₹5,000 per guest</small></div>").length, 1);
  assert.equal(componentOffences(
    "<div>Demo <a href=\"#\">₹5,000 per guest</a></div>").length, 1);
  assert.equal(componentOffences(
    "<section><article><aside>₹5,000 per guest</aside></article></section>").length, 1);
  assert.equal(componentOffences("<ul><li>₹5,000 per guest<li>demo</ul>").length, 1);
  assert.equal(componentOffences("<div>₹5,000 per guest").length, 1);
  assert.deepEqual(componentOffences(
    "<article>₹5,000 per guest · demo example</article>"), []);
  assert.deepEqual(componentOffences(
    "<td>₹5,000 per guest · sample</td>"), []);
  // Parent-own-text / descendant-label bypass: an amount in the parent's
  // own text needs the label in that own text; a descendant label (span,
  // small, heading, inline) does not cover it. The reverse — parent-own
  // label, descendant amount component — is caught on the descendant.
  assert.equal(componentOffences(
    "<div>₹5,000 per guest <span>demo</span></div>").length, 1);
  assert.equal(componentOffences(
    "<div><span>demo</span> ₹5,000 per guest</div>").length, 1);
  assert.equal(componentOffences(
    "<p>5000 per guest <small>demo example</small></p>").length, 1);
  assert.equal(componentOffences(
    "<div>₹5,000 per guest <h2>Demo</h2></div>").length, 1);
  assert.equal(componentOffences(
    "<div>₹5,000 per guest <b>demo</b></div>").length, 1);
  assert.equal(componentOffences(
    "<section>Demo <article>₹5,000 per guest</article></section>").length, 1);
  assert.deepEqual(componentOffences(
    "<div>₹5,000 per guest · demo <span>extra</span></div>"), []);
  // Inline formatting amount belongs to the parent component: a label in
  // that parent (own text or non-heading descendant) covers it, a label
  // only in a heading or nowhere does not.
  assert.deepEqual(componentOffences(
    "<div><b>₹10,000</b><small>demo example</small></div>"), []);
  assert.deepEqual(componentOffences(
    "<span>Artist fee <b>₹4,500</b><small>demo example</small></span>"), []);
  assert.equal(componentOffences(
    "<div><h2>Demo</h2><b>₹5,000 per guest</b></div>").length, 1);
  assert.equal(componentOffences(
    "<section><b>₹5,000 per guest</b></section>").length, 1);
  assert.equal(componentOffences("<b>₹5,000 per guest</b>").length, 1);
  // HTML-comment bypass: comments are not rendered, so a demo/sample label
  // inside one (before, after, or splitting the amount) does not cover a
  // real unlabelled amount; an amount inside a comment is not copy.
  assert.equal(componentOffences(
    "<div><!-- demo -->₹5,000 per guest</div>").length, 1);
  assert.equal(componentOffences(
    "<div>₹5,000 per guest<!-- sample --></div>").length, 1);
  assert.equal(componentOffences(
    "<div>₹5,000 <!-- demo --> per guest</div>").length, 1);
  assert.equal(componentOffences(
    "<div><!-- demo > still comment -->₹5,000 per guest</div>").length, 1);
  assert.deepEqual(componentOffences(
    "<div><!-- ₹5,000 per guest demo --></div>"), []);
  assert.deepEqual(componentOffences(
    "<div>₹5,000 per guest · demo example<!-- note --></div>"), []);
  // Bare "5000 each" is allowed only as a labelled example on the same line.
  const bareOffences = (src) => src.split("\n").filter((line) =>
    /\b5000\s+each\b/.test(line) && !/example|उदाहरण/i.test(line));
  for (const [name, src] of [["index.html", html], ["i18n.js", i18n], ["app.js", app]])
    assert.deepEqual(bareOffences(src), [], `bare 5000 each in ${name}`);
  assert.equal(bareOffences("2 extra makeup Banjara Hills 4pm 5000 each").length, 1);
  assert.deepEqual(bareOffences("Example: 2 extra makeup Banjara Hills 4pm 5000 each"), []);
  // The example is a placeholder, never a prefilled/submittable price.
  assert.match(html, /<textarea id="chat"[^>]*placeholder="Example:[^"]*5000 each/);
  assert.doesNotMatch(html, /<textarea id="chat"[^>]*>[^<]*5000 each/);
  assert.match(html, /name="pricePer"[^>]*placeholder="Example: 5000/);
  assert.match(html, /id="calcPrice"[^>]*placeholder="Example: 5000/);
  assert.doesNotMatch(html, /(?:name="pricePer"|id="calcPrice")[^>]*value="5000"/);
  assert.doesNotMatch(app, /5000\s+each/, "share-link prefill invents a price");
  // Every i18n/app string carrying a sample amount labels it in that string
  // (dynamic calculator results from user inputs are not sample amounts).
  for (const [name, src] of [["i18n.js", i18n], ["app.js", app]]) {
    for (const line of src.split("\n")) {
      if (!/₹\s*[\d,]+/.test(line) || /savingsResult/.test(line)) continue;
      assert.ok(LABEL.test(line), `unlabelled sample amount in ${name}: ${line.trim().slice(0, 140)}`);
    }
  }
});
