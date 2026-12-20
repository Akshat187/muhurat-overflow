import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveMapPoint, googlePlaceEmbedUrl, googleDirectionsEmbedUrl, googleDirectionsLink, googlePlaceLink } from "../public/google-map.js";

const A = { lat: 17.4156, lng: 78.4347 }, B = { lat: 17.4239, lng: 78.4738 }, C = { lat: 17.4483, lng: 78.3915 };

test("keyless place embed is a real Google Maps embed with encoded coords", () => {
  const u = new URL(googlePlaceEmbedUrl(A));
  assert.equal(u.origin + u.pathname, "https://www.google.com/maps");
  assert.equal(u.searchParams.get("q"), "17.415600,78.434700");
  assert.equal(u.searchParams.get("output"), "embed");
  assert.equal(u.searchParams.get("key"), null);
});

test("keyless directions embed carries A to B to C route", () => {
  const u = new URL(googleDirectionsEmbedUrl([A, B, C]));
  assert.equal(u.searchParams.get("saddr"), "17.415600,78.434700");
  assert.equal(u.searchParams.get("daddr"), "17.423900,78.473800 to:17.448300,78.391500");
  assert.equal(u.searchParams.get("output"), "embed");
});

test("official Embed API used only when owner key configured", () => {
  const u = new URL(googleDirectionsEmbedUrl([A, B, C], "OWNER_KEY"));
  assert.equal(u.pathname, "/maps/embed/v1/directions");
  assert.equal(u.searchParams.get("key"), "OWNER_KEY");
  assert.equal(u.searchParams.get("waypoints"), "17.423900,78.473800");
  assert.equal(new URL(googlePlaceEmbedUrl(A, "OWNER_KEY")).pathname, "/maps/embed/v1/place");
});

test("open-in-Google-Maps links use api=1 directions/search", () => {
  const d = new URL(googleDirectionsLink([A, B, C]));
  assert.equal(d.pathname, "/maps/dir/");
  assert.equal(d.searchParams.get("waypoints"), "17.423900,78.473800");
  assert.equal(new URL(googlePlaceLink(A)).searchParams.get("query"), "17.415600,78.434700");
});

test("unknown location blocked: no fake pin, no embed URL", () => {
  assert.equal(resolveMapPoint({ area: "Nowhere Nagar" }), null);
  assert.equal(resolveMapPoint({ lat: 17.4, lng: 78.4, coordSource: "unknown-location" }), null);
  assert.equal(googlePlaceEmbedUrl(null), null);
  assert.equal(googleDirectionsEmbedUrl([A, null]), null);
  assert.equal(googleDirectionsEmbedUrl([A]), null);
  assert.equal(googlePlaceEmbedUrl({ lat: 999, lng: 0 }), null);
});

test("known area fallback labelled, real coords preferred", () => {
  assert.equal(resolveMapPoint({ area: "Madhapur" }).source, "area-coordinates-fallback");
  assert.equal(resolveMapPoint({ ...A, area: "Madhapur" }).source, "salon-coordinates");
});

test("no Google API key hardcoded; CSP allows Google Maps frame; lazy iframe", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const cfg = readFileSync(new URL("../public/config.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  assert.doesNotMatch(app + cfg, /AIza[0-9A-Za-z_-]{10,}/);
  assert.match(cfg, /MUHURAT_GOOGLE_MAPS_API_KEY = ""/);
  assert.match(server, /frame-src https:\/\/www\.google\.com https:\/\/maps\.google\.com/);
  assert.match(app, /data-google-map[^>]*loading="lazy"/);
  assert.match(app, /routeMapHtml\(p, stops\)/);
  assert.match(app, /renderFindMap\(shown\)/);
});
