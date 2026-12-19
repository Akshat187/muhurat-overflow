import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

test("auth is a dedicated full-screen page, not part of the long home page", () => {
  assert.match(html, /id="view-auth" class="auth-page"/);
  assert.match(html, /class="auth-shell"/);
  assert.match(html, /class="auth-visual"/);
  assert.match(html, /class="auth-panel"/);
  // Site chrome hidden while auth is open
  assert.match(css, /body\[data-view="auth"\] header,/);
  assert.match(css, /body\[data-view="auth"\] \.bottomnav\{display:none!important\}/);
  assert.match(css, /\.auth-shell\{display:grid;[^}]*min-height:100dvh/);
  // Maroon / ivory / gold, real bride image kept
  assert.match(html, /auth-visual-img" src="assets\/bride-hero\.webp"/);
  assert.match(css, /\.auth-visual\{[^}]*background:var\(--burgundy\)/);
});

test("auth has login, register, demo and admin-claim tabs, one panel at a time", () => {
  for (const tab of ["login", "register", "demo", "claim"]) {
    assert.match(html, new RegExp(`data-auth-tab="${tab}"`));
    assert.match(html, new RegExp(`data-auth-panel="${tab}"`));
  }
  assert.match(html, /role="tablist" aria-label="Account options"/);
  assert.match(js, /function setAuthTab\(tab\)/);
  assert.match(js, /p\.hidden = p\.dataset\.authPanel !== active/);
  // Deep links open the right tab
  assert.match(js, /name\.startsWith\("auth-"\)/);
});

test("all existing auth forms and handlers survive the redesign", () => {
  for (const id of ["loginForm", "registerForm", "claimAdminForm", "otpPhone", "otpCode", "otpRequestBtn", "otpLoginBtn", "registerRole", "accountPanel", "authMsg"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(js, /\$\("#loginForm"\)\.onsubmit/);
  assert.match(js, /\$\("#registerForm"\)\.onsubmit/);
  assert.match(js, /claim-production/);
  // Demo roles still one-click inside the demo tab, public admin still absent
  assert.equal((html.match(/data-demo-role=/g) || []).length, 6);
  assert.doesNotMatch(html, /<option value="admin">/);
  assert.match(html, /no public admin registration/i);
});

test("auth page is mobile-friendly", () => {
  assert.match(css, /@media\(max-width:860px\)\{\s*\.auth-shell\{grid-template-columns:1fr/);
  assert.match(css, /\.auth-tabs\{display:grid;grid-template-columns:repeat\(4,1fr\)/);
  assert.match(css, /\.auth-tabs button\{[^}]*white-space:nowrap/);
});
