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

test("auth shows only login, register and demo tabs; admin uses normal login", () => {
  for (const tab of ["login", "register", "demo"]) {
    assert.match(html, new RegExp(`data-auth-tab="${tab}"`));
    assert.match(html, new RegExp(`data-auth-panel="${tab}"`));
  }
  // No separate admin page/tab: admin uses normal login; bootstrap is
  // hidden behind a small first-time-setup link; #auth-claim redirects.
  assert.doesNotMatch(html, /data-auth-tab="claim"/);
  assert.doesNotMatch(html, /authPanel-claim/);
  assert.match(html, /<details id="adminBootstrapDetails"/);
  assert.match(html, /<summary>Admin first-time setup<\/summary>/);
  assert.match(js, /auth-claim[\s\S]*setAuthTab\("login"\)/);
  assert.match(html, /role="tablist" aria-label="Account options"/);
  assert.match(js, /function setAuthTab\(tab\)/);
  assert.match(js, /p\.hidden = p\.dataset\.authPanel !== active/);
  // Deep links open the right tab
  assert.match(js, /name\.startsWith\("auth-"\)/);
});

test("all existing auth forms and handlers survive the redesign", () => {
  for (const id of ["loginForm", "registerForm", "adminBootstrapDetails", "recoverAdminBtn", "otpPhone", "otpCode", "otpRequestBtn", "otpLoginBtn", "registerRole", "accountPanel", "authMsg"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(js, /\$\("#loginForm"\)\.onsubmit/);
  assert.match(js, /\$\("#registerForm"\)\.onsubmit/);
  assert.match(js, /claim-production/);
  // Auth demo is Salon + Artist only (homepage judge demo admin is separate); no admin option
  const authSection = html.slice(html.indexOf('id="view-auth"'), html.indexOf('id="view-vendor"'));
  assert.equal((authSection.match(/data-demo-role=/g) || []).length, 2);
  assert.doesNotMatch(authSection, /data-demo-role="admin"/);
  assert.doesNotMatch(html, /<option value="admin">/);
  // Salon / Artist role cards, synced to the register role select
  assert.match(html, /data-role-choice="salon"/);
  assert.match(html, /data-role-choice="artist"/);
  assert.match(html, /data-register-role="salon"/);
  assert.match(html, /data-register-role="artist"/);
  assert.match(js, /function syncRegisterRole/);
});

test("auth page is mobile-friendly", () => {
  assert.match(css, /@media\(max-width:860px\)\{\s*\.auth-shell\{grid-template-columns:1fr/);
  assert.match(css, /\.auth-tabs\{grid-template-columns:repeat\(3,1fr\)/);
  assert.match(css, /\.auth-tabs button\{[^}]*white-space:nowrap/);
});
