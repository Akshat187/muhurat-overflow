import test from "node:test"; import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const css=readFileSync(new URL("../public/redesign.css",import.meta.url),"utf8");
const app=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
test("round1: trust + demo journey + grouped registration",()=>{
 assert.match(html,/class="trust-section/); assert.match(html,/Proof of work required/);
 assert.match(html,/class="demo-journey/); assert.equal((html.match(/class="reg-group/g)||[]).length,4);
 assert.match(html,/1 · Your account/); assert.match(html,/3 · Artist profile/);
});
test("round1: disabled OTP and admin setup hidden publicly",()=>{
 assert.match(html,/<details id="adminBootstrapDetails" class="admin-bootstrap" hidden>/);
 assert.match(css,/#otpComingSoon\{display:none!important\}/);
 assert.match(app,/soon\.hidden = true/); assert.match(app,/d\.hidden = false/);
});
test("round1: varied images + marketing/app separation",()=>{
 for(const f of ["salon-a.webp","artist.webp","kit.webp"]) assert.ok(html.includes(f),f);
 assert.match(app,/findImgs\[i%findImgs\.length\]/);
 assert.match(css,/body\[data-view="admin"\] \.demo-banner\{display:none\}/);
 assert.match(css,/\.trust-grid/); assert.match(css,/\.reg-group legend/);
});
