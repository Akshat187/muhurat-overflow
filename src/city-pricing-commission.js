// PR7 city/serviceability + enquiry/waitlist, PR8 pricing/quote snapshots,
// PR9 commission + founding-offer ledger.
//
// Safety contract (all fail closed):
// - Booking is city-by-city, Hyderabad first. Only Hyderabad is even a
//   launch candidate; every other Indian city is enquiry/waitlist +
//   artist applications until its own supply gates pass. A flag alone
//   can never make another city bookable.
// - FEATURE_CITY_BOOKING / FEATURE_REAL_BOOKING / FEATURE_COMMISSION /
//   FEATURE_FOUNDING_OFFER all default OFF (see config.js); quote
//   acceptance and commission recording refuse while OFF.
// - Money is integer paise. Artist price is read server-side from the
//   verified artist's own pricing profile; callers never supply the
//   service price, commission rate, or entitlement.
// - Commission is 10% of the completed service subtotal only (travel,
//   add-ons and tax excluded). Founding offer: first 10 verified
//   Hyderabad Party Makeup artists, 0% on first 3 completed bookings or
//   90 days after assignment, whichever first. No retroactive charge.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { featureEnabled } from "./config.js";
import { CATEGORY_REGISTRY } from "./categories.js";
import { phoneHashLast4 } from "./reservation.js";
import { validVerificationRecord } from "./verification.js";
import { ensureQuoteBookingLifecycle, transitionQuoteBooking } from "./lifecycle.js";

export const COMMISSION_RATE_BPS = 1000; // 10%
export const FOUNDING_MAX_ARTISTS = 10;
export const FOUNDING_FREE_BOOKINGS = 3;
export const FOUNDING_WINDOW_DAYS = 90;
export const COMMISSION_TERMS_VERSION = "commission-terms-v1";
export const ENQUIRY_CONSENT_VERSION = "enquiry-consent-v1";
export const QUOTE_TTL_HOURS = 48;

// Hyderabad is the only launch candidate. Other listed cities accept
// enquiries/waitlist and artist applications; unlisted Indian cities are
// accepted as enquiry-only too (India-wide enquiry, city-by-city booking).
export const CITY_REGISTRY = Object.freeze({
  hyderabad: { id: "hyderabad", name: "Hyderabad", state: "Telangana", launchCandidate: true },
  bengaluru: { id: "bengaluru", name: "Bengaluru", state: "Karnataka", launchCandidate: false },
  chennai: { id: "chennai", name: "Chennai", state: "Tamil Nadu", launchCandidate: false },
  mumbai: { id: "mumbai", name: "Mumbai", state: "Maharashtra", launchCandidate: false },
  pune: { id: "pune", name: "Pune", state: "Maharashtra", launchCandidate: false },
  delhi: { id: "delhi", name: "Delhi", state: "Delhi", launchCandidate: false },
  kolkata: { id: "kolkata", name: "Kolkata", state: "West Bengal", launchCandidate: false },
  ahmedabad: { id: "ahmedabad", name: "Ahmedabad", state: "Gujarat", launchCandidate: false },
  jaipur: { id: "jaipur", name: "Jaipur", state: "Rajasthan", launchCandidate: false },
  kochi: { id: "kochi", name: "Kochi", state: "Kerala", launchCandidate: false },
});

const clean = (v, max = 80) => String(v || "").trim().slice(0, max);

// Completion receipt integrity has two server-side layers:
// 1. The quote creator uploads the actual receipt artefact bytes. The
//    server stores those exact bytes (base64 in the snapshot/entity store),
//    computes SHA-256 over the decoded bytes, and binds the artefact row
//    to the booking, artist, quote and uploader. Caller-supplied hashes or
//    artefact ids are never trusted.
// 2. receiptRef is SHA-256 over a canonical, versioned confirmation record
//    including the artefact id, byte hash, size, type and file name.
// Validation reloads the stored artefact, strictly decodes its bytes,
// recomputes the byte hash, and recomputes receiptRef. Missing, fabricated,
// altered or mismatched artefact/confirmation data fails closed. This is
// integrity binding, not a secret/HMAC or proof that a receipt is truthful.
export const COMPLETION_RECEIPT_VERSION = "completion-receipt-v2";
export const RECEIPT_ARTEFACT_MAX_BYTES = 192 * 1024;
export const RECEIPT_ARTEFACT_TYPES = Object.freeze({
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "text/plain": [".txt"],
});
export function completionReceiptRef(record = {}) {
  const canonical = {
    version: COMPLETION_RECEIPT_VERSION,
    confirmationId: clean(record.id, 120) || null,
    bookingId: clean(record.bookingId, 120) || null,
    quoteId: clean(record.quoteId, 80) || null,
    artistVendorId: clean(record.artistVendorId, 80) || null,
    cityId: clean(record.cityId, 60) || null,
    guests: Number.isInteger(record.guests) ? record.guests : null,
    date: clean(record.date, 20) || null,
    categoryId: clean(record.categoryId, 40) || null,
    confirmedBy: clean(record.confirmedBy, 80) || null,
    confirmerRole: clean(record.confirmerRole, 40) || null,
    confirmedAt: clean(record.confirmedAt, 40) || null,
    source: clean(record.source, 60) || null,
    status: clean(record.status, 40) || null,
    serviceCompleted: record.serviceCompleted === true,
    receiptArtefactId: clean(record.receiptArtefactId, 120) || null,
    receiptSha256: clean(record.receiptSha256, 80) || null,
    receiptSizeBytes: Number.isInteger(record.receiptSizeBytes) ? record.receiptSizeBytes : null,
    receiptContentType: clean(record.receiptContentType, 60) || null,
    receiptFileName: clean(record.receiptFileName, 120) || null,
  };
  return `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`;
}
function completionReceiptMatches(record) {
  const actual = clean(record?.receiptRef, 100);
  const expected = completionReceiptRef(record || {});
  return actual.length === expected.length &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}
export const cityIdOf = (v) => clean(v, 60).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const err = (RuleError, code, message, status) => { const e = new RuleError(code, message); if (status) e.status = status; return e; };

export function ensureCityPricingStore(store) {
  store.enquiries = Array.isArray(store.enquiries) ? store.enquiries : [];
  store.quotes = Array.isArray(store.quotes) ? store.quotes : [];
  store.commissionLedger = Array.isArray(store.commissionLedger) ? store.commissionLedger : [];
  store.foundingEntitlements = Array.isArray(store.foundingEntitlements) ? store.foundingEntitlements : [];
  store.completedBookings = Array.isArray(store.completedBookings) ? store.completedBookings : [];
  store.completionConfirmations = Array.isArray(store.completionConfirmations) ? store.completionConfirmations : [];
  store.receiptArtefacts = Array.isArray(store.receiptArtefacts) ? store.receiptArtefacts : [];
  return store;
}

// Bookable only when BOTH booking flags are ON in an explicit environment
// AND the city is the Hyderabad launch candidate. Supply/legal gates are
// checked elsewhere; this never invents availability.
export function cityStatus(env, cityInput) {
  const id = cityIdOf(cityInput);
  const known = CITY_REGISTRY[id] || null;
  const bookable = !!known?.launchCandidate &&
    featureEnabled(env, "cityBooking") && featureEnabled(env, "realBooking");
  return {
    cityId: id || null,
    cityName: known?.name || clean(cityInput, 60) || null,
    known: !!known,
    status: bookable ? "bookable" : known?.launchCandidate ? "enquiry_open" : "waitlist_open",
    bookable,
    enquiryOpen: true,
    artistApplicationsOpen: true,
    message: bookable
      ? "Booking open in Hyderabad for verified Party Makeup artists."
      : known?.launchCandidate
        ? "Hyderabad enquiries are open. Booking opens only after verified artists, real prices and launch checks are ready."
        : "Enquiries and artist applications are open here. Booking is not open in this city yet — join the waitlist.",
  };
}

export const publicCities = (env) => Object.values(CITY_REGISTRY).map((c) => cityStatus(env, c.id));

export function serviceability(env, body = {}, RuleError) {
  if (!cityIdOf(body.city)) throw err(RuleError, "BAD_CITY", "City required");
  const categoryId = clean(body.categoryId || body.category || "party-makeup", 40);
  const category = CATEGORY_REGISTRY[categoryId];
  if (!category) throw err(RuleError, "BAD_CATEGORY", "Unknown category");
  const city = cityStatus(env, body.city);
  const categoryBookable = category.live === true && !category.placeholder;
  return { ...city, locality: clean(body.locality || body.area, 80) || null,
    categoryId, categoryLive: categoryBookable,
    bookable: city.bookable && categoryBookable,
    status: city.bookable && categoryBookable ? "bookable" : city.status };
}

// ---- PR7 enquiry / city waitlist (no booking, no payment, no price) ----
export function createEnquiry(store, body = {}, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  const kind = body.kind === "waitlist" ? "waitlist" : "enquiry";
  const categoryId = clean(body.categoryId || body.category || "party-makeup", 40);
  if (!CATEGORY_REGISTRY[categoryId]) throw err(RuleError, "BAD_CATEGORY", "Unknown category");
  if (!cityIdOf(body.city)) throw err(RuleError, "BAD_CITY", "City required");
  const email = clean(body.email, 160).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err(RuleError, "BAD_EMAIL", "Valid email required");
  if (body.consent !== true) throw err(RuleError, "CONSENT_REQUIRED", "Explicit consent required so we can contact you about this enquiry");
  const phone = body.phone ? phoneHashLast4(body.phone) : { phoneHash: null, phoneLast4: null };
  if (body.phone && !phone.phoneHash) throw err(RuleError, "BAD_PHONE", "Enter a valid 10-digit Indian mobile number");
  const preferredDate = /^\d{4}-\d{2}-\d{2}$/.test(body.preferredDate || "") ? body.preferredDate : null;
  const guests = body.guests == null || body.guests === "" ? null : Number(body.guests);
  if (guests !== null && (!Number.isInteger(guests) || guests < 1 || guests > 500))
    throw err(RuleError, "BAD_GUESTS", "Guests must be a whole number between 1 and 500");
  const city = cityStatus({}, body.city);
  const duplicate = store.enquiries.find((x) => x.kind === kind && x.email === email &&
    x.cityId === city.cityId && x.categoryId === categoryId &&
    (x.preferredDate || null) === preferredDate && x.status !== "CLOSED");
  if (duplicate) return { enquiry: duplicate, duplicate: true };
  const enquiry = { id: randomUUID(), kind, categoryId, cityId: city.cityId,
    cityName: city.cityName, locality: clean(body.locality || body.area, 80) || null,
    name: clean(body.name, 80) || null, email, ...phone, preferredDate, guests,
    note: clean(body.note, 500) || null,
    consent: { given: true, version: ENQUIRY_CONSENT_VERSION, at: now.toISOString(),
      purpose: kind === "waitlist" ? "city launch updates" : "reply to this enquiry" },
    status: "NEW", createdAt: now.toISOString() };
  store.enquiries.push(enquiry);
  return { enquiry, duplicate: false };
}
export const publicEnquiry = (e, duplicate = false) => ({ id: e.id, kind: e.kind,
  cityId: e.cityId, cityName: e.cityName, categoryId: e.categoryId, status: e.status,
  duplicate, createdAt: e.createdAt,
  message: e.kind === "waitlist"
    ? "You are on the city waitlist. No booking or payment taken."
    : "Enquiry received. This is not a booking and no payment is taken; we reply only when a verified artist can serve your date." });
export const adminEnquiry = (e) => ({ id: e.id, kind: e.kind, categoryId: e.categoryId,
  cityId: e.cityId, cityName: e.cityName, locality: e.locality, name: e.name, email: e.email,
  phoneLast4: e.phoneLast4 || null, preferredDate: e.preferredDate, guests: e.guests,
  note: e.note, status: e.status, createdAt: e.createdAt,
  consentVersion: e.consent?.version || null });
export const ENQUIRY_STATUSES = new Set(["NEW", "CONTACTED", "QUOTED", "CLOSED"]);

// ---- PR8 artist pricing profile + quote snapshots (integer paise) ----
const paise = (v, RuleError, field, { min = 0, max = 100_000_000 } = {}) => {
  if (!Number.isInteger(v) || v < min || v > max)
    throw err(RuleError, "BAD_PRICE_PAISE", `${field} must be a whole number of paise between ${min} and ${max}`);
  return v;
};

// Owner-artist sets own price. Caller-supplied commission/entitlement
// fields are ignored: pricing never carries commission terms.
export function setArtistPricing(vendor, body = {}, RuleError, now = new Date()) {
  if (!vendor || vendor.type !== "artist") throw err(RuleError, "NOT_ARTIST", "Only an artist profile can set artist pricing", 403);
  const perGuestPricePaise = paise(body.perGuestPricePaise, RuleError, "perGuestPricePaise", { min: 100 });
  const travelFeePaise = body.travelFeePaise == null ? 0 : paise(body.travelFeePaise, RuleError, "travelFeePaise");
  const taxRateBps = body.taxRateBps == null ? 0 : body.taxRateBps;
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000)
    throw err(RuleError, "BAD_TAX_RATE", "taxRateBps must be a whole number between 0 and 10000");
  const addonsIn = Array.isArray(body.addons) ? body.addons : [];
  if (addonsIn.length > 20) throw err(RuleError, "BAD_ADDONS", "At most 20 add-ons");
  const seen = new Set();
  const addons = addonsIn.map((a) => {
    const id = cityIdOf(a?.id || a?.label);
    if (!id || seen.has(id)) throw err(RuleError, "BAD_ADDONS", "Each add-on needs a unique id/label");
    seen.add(id);
    return { id, label: clean(a.label || id, 80), pricePaise: paise(a.pricePaise, RuleError, "add-on pricePaise", { min: 1 }) };
  });
  vendor.pricing = { perGuestPricePaise, travelFeePaise, taxRateBps, addons,
    currency: "INR", updatedAt: now.toISOString() };
  return vendor.pricing;
}

// Round half up on integer arithmetic (no float money).
export const bpsOf = (amountPaise, bps) => Math.floor((amountPaise * bps + 5000) / 10000);

function assertQuotableArtist(vendor, RuleError) {
  if (!vendor || vendor.demo || vendor.type !== "artist")
    throw err(RuleError, "ARTIST_NOT_QUOTABLE", "Quotes need a real verified artist", 422);
  if (vendor.status !== "approved" || !validVerificationRecord(vendor) ||
      vendor.listingConsent !== true || !vendor.listingConsentAt)
    throw err(RuleError, "ARTIST_NOT_VERIFIED", "Artist is not verified and approved for listing yet", 422);
  if (!vendor.pricing || !Number.isInteger(vendor.pricing.perGuestPricePaise))
    throw err(RuleError, "ARTIST_PRICE_MISSING", "Artist has not set a real per-guest price yet", 422);
}

// Immutable snapshot: later price edits never change an issued quote.
// Service price comes only from the artist profile; the request may pick
// add-on ids and guest count, never amounts.
export function createQuote(store, body = {}, actor, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  const vendor = store.vendors.get(clean(body.artistVendorId, 80));
  assertQuotableArtist(vendor, RuleError);
  const guests = Number(body.guests);
  if (!Number.isInteger(guests) || guests < 1 || guests > 500)
    throw err(RuleError, "BAD_GUESTS", "Guests must be a whole number between 1 and 500");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || "") ? body.date : null;
  if (!date) throw err(RuleError, "BAD_DATE", "Quote date (YYYY-MM-DD) required");
  const city = cityStatus({}, body.city || vendor.city || "Hyderabad");
  const addonIds = Array.isArray(body.addonIds) ? [...new Set(body.addonIds.map((x) => cityIdOf(x)))] : [];
  const addons = addonIds.map((id) => {
    const found = (vendor.pricing.addons || []).find((a) => a.id === id);
    if (!found) throw err(RuleError, "BAD_ADDON", `Unknown add-on for this artist: ${id}`, 422);
    return { ...found };
  });
  const serviceSubtotalPaise = vendor.pricing.perGuestPricePaise * guests;
  const addonsPaise = addons.reduce((s, a) => s + a.pricePaise, 0);
  const travelPaise = vendor.pricing.travelFeePaise || 0;
  const taxPaise = bpsOf(serviceSubtotalPaise + addonsPaise, vendor.pricing.taxRateBps || 0);
  const quote = { id: randomUUID(), status: "issued", categoryId: "party-makeup",
    artistVendorId: vendor.id, artistName: vendor.shopName, cityId: city.cityId,
    locality: clean(body.locality || body.area || vendor.area, 80) || null,
    date, guests, currency: "INR",
    perGuestPricePaise: vendor.pricing.perGuestPricePaise,
    serviceSubtotalPaise, addons, addonsPaise, travelPaise,
    taxRateBps: vendor.pricing.taxRateBps || 0, taxPaise,
    totalPaise: serviceSubtotalPaise + addonsPaise + travelPaise + taxPaise,
    priceSource: "artist_profile", createdBy: actor?.id || null,
    enquiryId: clean(body.enquiryId, 80) || null,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + QUOTE_TTL_HOURS * 3600e3).toISOString(),
    acceptedAt: null,
    bookingLifecycle: { state: "held", version: 1,
      history: [{ from: null, to: "held", reason: "quote_issued", actorId: actor?.id || null,
        at: now.toISOString(), version: 1 }] },
    note: "Quote only — not a booking. No payment is taken until booking opens and you accept final terms." };
  store.quotes.push(quote);
  return quote;
}
export const publicQuote = (q) => ({ ...q, addons: (q.addons || []).map((a) => ({ ...a })),
  bookingLifecycle: q.bookingLifecycle ? { ...q.bookingLifecycle,
    history: (q.bookingLifecycle.history || []).map((h) => ({ ...h })) } : null });

// Acceptance is the booking gate: refuses while booking flags are OFF or
// the city is not bookable, and after expiry. Partial pools never reprice
// an accepted quote (snapshot is immutable).
export function acceptQuote(store, quoteId, actor, env, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  const quote = store.quotes.find((q) => q.id === quoteId);
  if (!quote) throw err(RuleError, "NO_QUOTE", "Quote not found", 404);
  if (actor?.role !== "admin" && quote.createdBy !== actor?.id)
    throw err(RuleError, "FORBIDDEN", "Only the quote creator or an admin can accept this quote", 403);
  if (quote.status === "accepted") { const lc = ensureQuoteBookingLifecycle(quote, now);
    if (lc.state === "held") transitionQuoteBooking(quote, "confirmed", { reason: "quote_accepted", actorId: actor?.id || null, now });
    return quote; }
  if (quote.status !== "issued") throw err(RuleError, "QUOTE_NOT_ACCEPTABLE", `Quote is ${quote.status}`, 422);
  if (Date.parse(quote.expiresAt) <= now.getTime()) {
    quote.status = "expired";
    if (ensureQuoteBookingLifecycle(quote, now).state === "held")
      transitionQuoteBooking(quote, "cancelled", { reason: "quote_expired", actorId: actor?.id || null, now });
    throw err(RuleError, "QUOTE_EXPIRED", "Quote has expired; request a fresh quote at the artist's current price", 422);
  }
  const city = cityStatus(env, quote.cityId);
  if (!city.bookable)
    throw err(RuleError, "BOOKING_NOT_OPEN", "Booking is not open yet for this city. The quote stays an enquiry until launch gates pass.", 403);
  transitionQuoteBooking(quote, "confirmed",
    { reason: "quote_accepted", actorId: actor?.id || null, now });
  quote.status = "accepted";
  quote.acceptedAt = now.toISOString();
  quote.bookingId = `booking-${quote.id}`;
  return quote;
}

// PR11 booking lifecycle actions on an accepted quote booking.
// Cancel/no-show/dispute are safety exits: they stay available even if
// booking flags are later turned OFF. A cancelled/no-show/disputed
// booking cannot be completion-confirmed or commission-recorded until
// an admin resolves a dispute back to confirmed.
export const BOOKING_LIFECYCLE_ACTIONS = Object.freeze({
  cancel: "cancelled", no_show: "no_show", dispute: "disputed", resolve_dispute: "confirmed",
});
export function transitionBookingLifecycle(store, body = {}, actor, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  const quote = store.quotes.find((q) => q.id === clean(body.quoteId, 80));
  if (!quote) throw err(RuleError, "NO_QUOTE", "Quote not found", 404);
  const action = clean(body.action, 40);
  const to = BOOKING_LIFECYCLE_ACTIONS[action];
  if (!to) throw err(RuleError, "BAD_BOOKING_ACTION",
    "Action must be cancel, no_show, dispute or resolve_dispute", 422);
  const artistOwnerId = store.vendors.get(quote.artistVendorId)?.ownerUserId || null;
  const isCreator = actor?.id && quote.createdBy === actor.id;
  const isArtist = actor?.id && artistOwnerId === actor.id;
  if (!actor || (actor.role !== "admin" && !isCreator && !isArtist))
    throw err(RuleError, "FORBIDDEN",
      "Only the quote creator, the booked artist or an admin can change this booking", 403);
  if (action === "resolve_dispute" && actor.role !== "admin")
    throw err(RuleError, "FORBIDDEN", "Only an admin can resolve a booking dispute", 403);
  if (action === "no_show" && actor.role !== "admin" && !isCreator)
    throw err(RuleError, "FORBIDDEN", "Only the quote creator or an admin can mark no-show", 403);
  const lifecycle = ensureQuoteBookingLifecycle(quote, now);
  if (lifecycle.state === to) return { quote, lifecycle, duplicate: true };
  if (quote.status === "completed" || lifecycle.state === "completed")
    throw err(RuleError, "BOOKING_ALREADY_COMPLETED",
      "A completed booking cannot be cancelled, marked no-show or disputed here", 409);
  if (!["accepted", "disputed"].includes(quote.status) && lifecycle.state !== "disputed")
    throw err(RuleError, "BOOKING_NOT_CONFIRMED",
      "Only an accepted (confirmed) booking can enter this lifecycle action", 422);
  const reason = clean(body.reason, 200);
  if (action !== "resolve_dispute" && !reason)
    throw err(RuleError, "BOOKING_REASON_REQUIRED", "A reason is required for cancel, no-show and dispute", 422);
  const expectedVersion = body.expectedVersion == null ? null : body.expectedVersion;
  let result;
  try {
    result = transitionQuoteBooking(quote, to, { reason: reason || action,
      actorId: actor.id, expectedVersion,
      idempotencyKey: clean(body.idempotencyKey, 120) || null, now });
  } catch (e) {
    if (e?.code) { e.status = e.code === "BOOKING_VERSION_CONFLICT" ? 409 : 422; }
    throw e;
  }
  quote.status = to === "confirmed" ? "accepted" : to;
  if (to === "cancelled") quote.cancelledAt = now.toISOString();
  if (to === "no_show") quote.noShowAt = now.toISOString();
  if (to === "disputed") quote.disputedAt = now.toISOString();
  return { quote, lifecycle: result.lifecycle, duplicate: result.duplicate };
}

// ---- Real booking completion lifecycle ----
// An accepted quote is the booking reservation. Completion evidence is a
// SERVER record, never an admin-supplied string: the salon that created
// the quote confirms service receipt through an authenticated endpoint,
// which stamps quote/artist/guests/city/date from the quote snapshot and
// a server timestamp, and stores the uploaded receipt artefact bytes with
// a server-computed SHA-256. Admin completion must reference that record;
// a fabricated id, another booking's confirmation, or any tampered field
// is refused. The same record is re-verified before commission accrual.
const kolkataDate = (now) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata",
  year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

const receiptFileName = (value) => clean(String(value || "").split(/[\\/]/).pop(), 120);
function receiptMagicMatches(contentType, bytes) {
  if (contentType === "application/pdf")
    return bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (contentType === "image/jpeg")
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === "image/png")
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (contentType === "image/webp")
    return bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP";
  if (contentType === "text/plain") {
    if (bytes.includes(0)) return false;
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; }
    catch { return false; }
  }
  return false;
}
function decodeReceiptBytes(dataBase64, RuleError, code = "RECEIPT_ARTEFACT_INVALID") {
  const encoded = typeof dataBase64 === "string" ? dataBase64 : "";
  // Canonical base64 only: no whitespace, URL-safe substitutions, missing
  // padding, or non-canonical trailing bits. Re-encoding must round-trip.
  if (!encoded || encoded.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
    throw err(RuleError, code, "Receipt artefact dataBase64 must be canonical base64 bytes", 422);
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64") !== encoded)
    throw err(RuleError, code, "Receipt artefact dataBase64 must be canonical base64 bytes", 422);
  return bytes;
}
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Parse and hash the actual uploaded bytes. Any caller-supplied id/hash is
// ignored as authority; if present and different from the server-computed
// values it is a mismatch rather than evidence.
function parseReceiptArtefactUpload(body, quote, actor, RuleError, now) {
  const upload = body.receiptArtefact || body.receipt || null;
  if (!upload || typeof upload !== "object" || Array.isArray(upload))
    throw err(RuleError, "RECEIPT_ARTEFACT_REQUIRED",
      "Completion confirmation requires receiptArtefact {fileName, contentType, dataBase64} with the actual receipt bytes", 422);
  const fileName = receiptFileName(upload.fileName);
  const contentType = clean(upload.contentType, 60).toLowerCase();
  const extensions = RECEIPT_ARTEFACT_TYPES[contentType];
  if (!fileName || !extensions || !extensions.some((ext) => fileName.toLowerCase().endsWith(ext)))
    throw err(RuleError, "RECEIPT_ARTEFACT_INVALID",
      "Receipt artefact needs a PDF, JPEG, PNG, WebP or plain-text file name matching its contentType", 422);
  const bytes = decodeReceiptBytes(upload.dataBase64, RuleError);
  if (bytes.length > RECEIPT_ARTEFACT_MAX_BYTES)
    throw err(RuleError, "RECEIPT_ARTEFACT_TOO_LARGE",
      `Receipt artefact must be at most ${RECEIPT_ARTEFACT_MAX_BYTES} bytes`, 422);
  if (!receiptMagicMatches(contentType, bytes))
    throw err(RuleError, "RECEIPT_ARTEFACT_INVALID",
      "Receipt artefact bytes do not match the declared contentType", 422);
  const sha256 = sha256Hex(bytes);
  const claimedSha = clean(upload.sha256 || upload.receiptSha256, 80).replace(/^sha256:/, "");
  if (claimedSha && claimedSha !== sha256)
    throw err(RuleError, "RECEIPT_ARTEFACT_MISMATCH",
      "Claimed receipt SHA-256 does not match the uploaded receipt bytes", 422);
  if (upload.id || upload.receiptArtefactId)
    throw err(RuleError, "RECEIPT_ARTEFACT_MISMATCH",
      "Receipt artefact ids are assigned by the server after upload, not supplied by the caller", 422);
  return { id: randomUUID(), status: "stored",
    bookingId: `booking-${quote.id}`, quoteId: quote.id,
    artistVendorId: quote.artistVendorId, uploadedBy: actor.id,
    uploaderRole: actor.role, fileName, contentType,
    sizeBytes: bytes.length, sha256, dataBase64: bytes.toString("base64"),
    uploadedAt: now.toISOString() };
}

// Reload the stored artefact and prove it is still the exact byte sequence
// bound into the confirmation. This is called before completion and again
// before commission, so deleting/altering bytes after confirmation fails.
function validateStoredReceiptArtefact(store, confirmation, quote, expectedBookingId, RuleError) {
  const artefactId = clean(confirmation.receiptArtefactId, 120);
  if (!artefactId || !clean(confirmation.receiptSha256, 80))
    throw err(RuleError, "RECEIPT_ARTEFACT_REQUIRED",
      "Completion evidence has no stored receipt artefact; legacy/assertion-only evidence is refused", 422);
  const artefact = store.receiptArtefacts.find((x) => x.id === artefactId);
  if (!artefact)
    throw err(RuleError, "RECEIPT_ARTEFACT_NOT_FOUND",
      "Stored receipt artefact is missing; fabricated or deleted evidence is refused", 422);
  let bytes;
  try { bytes = decodeReceiptBytes(artefact.dataBase64, RuleError, "RECEIPT_ARTEFACT_MISMATCH"); }
  catch (e) { throw err(RuleError, "RECEIPT_ARTEFACT_MISMATCH", e.message, 422); }
  const actualSha256 = sha256Hex(bytes);
  const uploadedMs = Date.parse(artefact.uploadedAt || "");
  const mismatch =
    artefact.status !== "stored" ||
    artefact.bookingId !== expectedBookingId || artefact.quoteId !== quote.id ||
    artefact.artistVendorId !== quote.artistVendorId ||
    artefact.uploadedBy !== confirmation.confirmedBy ||
    artefact.uploaderRole !== confirmation.confirmerRole ||
    artefact.fileName !== confirmation.receiptFileName ||
    artefact.contentType !== confirmation.receiptContentType ||
    artefact.sizeBytes !== bytes.length || artefact.sizeBytes !== confirmation.receiptSizeBytes ||
    bytes.length > RECEIPT_ARTEFACT_MAX_BYTES ||
    !receiptMagicMatches(artefact.contentType, bytes) ||
    artefact.sha256 !== actualSha256 || confirmation.receiptSha256 !== actualSha256 ||
    !Number.isFinite(uploadedMs) || uploadedMs > Date.parse(confirmation.confirmedAt || "");
  if (mismatch)
    throw err(RuleError, "RECEIPT_ARTEFACT_MISMATCH",
      "Stored receipt artefact bytes/hash/binding do not match this booking, artist and quote", 422);
  return artefact;
}
export const publicReceiptArtefact = (a) => a ? ({ id: a.id, status: a.status,
  bookingId: a.bookingId, quoteId: a.quoteId, artistVendorId: a.artistVendorId,
  fileName: a.fileName, contentType: a.contentType, sizeBytes: a.sizeBytes,
  sha256: a.sha256, uploadedAt: a.uploadedAt }) : null;

export function createCompletionConfirmation(store, body = {}, actor, env, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  const quote = store.quotes.find((q) => q.id === clean(body.quoteId, 80));
  if (!quote) throw err(RuleError, "NO_QUOTE", "Quote not found", 404);
  // Only the salon/customer party that created the quote can confirm
  // receipt. The artist cannot self-confirm and an admin cannot mint
  // evidence for a booking they did not receive.
  if (!actor || actor.role === "admin" || quote.createdBy !== actor.id)
    throw err(RuleError, "COMPLETION_CONFIRMER_FORBIDDEN",
      "Only the salon that created this quote can confirm service completion", 403);
  if (quote.status === "expired" || (Date.parse(quote.expiresAt) <= now.getTime() && quote.status !== "accepted"))
    throw err(RuleError, "QUOTE_EXPIRED", "An expired quote cannot be confirmed completed", 422);
  if (quote.status !== "accepted" || ensureQuoteBookingLifecycle(quote, now).state !== "confirmed")
    throw err(RuleError, "QUOTE_NOT_ACCEPTED",
      "Only a confirmed (not cancelled/no-show/disputed) quote booking can be confirmed completed", 422);
  if (!cityStatus(env, quote.cityId).bookable)
    throw err(RuleError, "BOOKING_NOT_OPEN", "Booking is not open yet for this city", 403);
  if (body.serviceCompleted !== true)
    throw err(RuleError, "SERVICE_COMPLETION_REQUIRED", "Explicit serviceCompleted confirmation required", 422);
  if (quote.date > kolkataDate(now))
    throw err(RuleError, "BOOKING_NOT_DUE", `Service date ${quote.date} has not been reached yet`, 422);
  // Actual receipt bytes are mandatory. Parse/hash before any mutation;
  // a missing, fabricated-hash, wrong-type or oversized artefact stores
  // neither an artefact nor a confirmation.
  const artefact = parseReceiptArtefactUpload(body, quote, actor, RuleError, now);
  const existing = store.completionConfirmations.find((x) => x.quoteId === quote.id && x.status === "confirmed");
  if (existing) {
    resolveCompletionEvidence(store, quote, existing.id, RuleError,
      { bookingId: existing.bookingId || `booking-${quote.id}`, now });
    if (existing.receiptSha256 !== artefact.sha256 ||
        existing.receiptSizeBytes !== artefact.sizeBytes ||
        existing.receiptContentType !== artefact.contentType ||
        existing.receiptFileName !== artefact.fileName)
      throw err(RuleError, "RECEIPT_ARTEFACT_MISMATCH",
        "This booking was already confirmed with a different receipt artefact", 422);
    return { confirmation: existing, duplicate: true };
  }
  const confirmation = { id: randomUUID(), status: "confirmed", serviceCompleted: true,
    bookingId: `booking-${quote.id}`,
    quoteId: quote.id, artistVendorId: quote.artistVendorId, cityId: quote.cityId,
    guests: quote.guests, date: quote.date, categoryId: quote.categoryId,
    confirmedBy: actor.id, confirmerRole: actor.role,
    confirmedAt: now.toISOString(), source: "quote_creator_confirmation",
    receiptArtefactId: artefact.id, receiptSha256: artefact.sha256,
    receiptSizeBytes: artefact.sizeBytes, receiptContentType: artefact.contentType,
    receiptFileName: artefact.fileName,
    consumedByBookingId: null };
  confirmation.receiptRef = completionReceiptRef(confirmation);
  // Store artefact bytes and confirmation together; validation above has
  // already passed, so no partial evidence is created on bad uploads.
  store.receiptArtefacts.push(artefact);
  store.completionConfirmations.push(confirmation);
  return { confirmation, duplicate: false };
}
export const publicCompletionConfirmation = (c) => ({ ...c });

// Resolve + fully validate the server evidence record for a quote (and,
// when given, the completed booking claiming it). Every snapshot field
// must match; caller-supplied strings are never evidence by themselves.
export function resolveCompletionEvidence(store, quote, evidenceId, RuleError, { bookingId = null, now = new Date() } = {}) {
  ensureCityPricingStore(store);
  const id = clean(evidenceId, 120);
  if (!id)
    throw err(RuleError, "COMPLETION_EVIDENCE_REQUIRED",
      "Completion requires evidenceId of a server completion-confirmation record", 422);
  const record = store.completionConfirmations.find((x) => x.id === id);
  if (!record)
    throw err(RuleError, "COMPLETION_EVIDENCE_NOT_FOUND",
      "No server completion-confirmation record exists for this evidenceId; fabricated evidence is refused", 422);
  const confirmedMs = Date.parse(record.confirmedAt || "");
  const expectedBookingId = bookingId || `booking-${quote.id}`;
  const mismatch =
    record.status !== "confirmed" || record.serviceCompleted !== true ||
    record.source !== "quote_creator_confirmation" ||
    record.bookingId !== expectedBookingId || !completionReceiptMatches(record) ||
    record.quoteId !== quote.id || record.artistVendorId !== quote.artistVendorId ||
    record.cityId !== quote.cityId || record.guests !== quote.guests ||
    record.date !== quote.date || record.categoryId !== quote.categoryId ||
    !record.confirmedBy || record.confirmedBy !== quote.createdBy ||
    record.confirmerRole === "admin" || !Number.isFinite(confirmedMs) ||
    confirmedMs > now.getTime() ||
    (quote.acceptedAt && confirmedMs < Date.parse(quote.acceptedAt)) ||
    (record.consumedByBookingId && bookingId && record.consumedByBookingId !== bookingId);
  if (mismatch)
    throw err(RuleError, "COMPLETION_EVIDENCE_MISMATCH",
      "Completion evidence does not match this quote/booking server record", 422);
  validateStoredReceiptArtefact(store, record, quote, expectedBookingId, RuleError);
  return record;
}

export function completeBooking(store, body = {}, actor, env, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  if (body.completedAt != null)
    throw err(RuleError, "COMPLETED_AT_SERVER_ONLY", "completedAt is set by the server at completion, not by the request", 422);
  const quote = store.quotes.find((q) => q.id === clean(body.quoteId, 80));
  if (!quote) throw err(RuleError, "NO_QUOTE", "Quote not found", 404);
  // Legacy free-text evidenceRef is not evidence. It is accepted only as
  // an alias when it exactly equals the server record id in evidenceId.
  const evidenceId = clean(body.evidenceId, 120) || null;
  if (body.evidenceRef != null && clean(body.evidenceRef, 200) !== evidenceId)
    throw err(RuleError, "COMPLETION_EVIDENCE_MISMATCH",
      "evidenceRef must be the server completion-confirmation id (evidenceId), not a free-text reference", 422);
  const existing = store.completedBookings.find((b) => b.quoteId === quote.id);
  if (existing) {
    if (existing.id !== `booking-${quote.id}` || existing.status !== "completed")
      throw err(RuleError, "BOOKING_COMPLETION_CONFLICT", "A different completion record already exists for this quote", 409);
    // Idempotent retry must present the same verifiable evidence.
    const evidence = resolveCompletionEvidence(store, quote, evidenceId, RuleError, { bookingId: existing.id, now });
    if (existing.completionEvidenceId !== evidenceId ||
        (existing.receiptRef || existing.completionReceiptRef) !== evidence.receiptRef ||
        existing.receiptArtefactId !== evidence.receiptArtefactId ||
        existing.receiptSha256 !== evidence.receiptSha256)
      throw err(RuleError, "COMPLETION_EVIDENCE_MISMATCH", "This booking was completed with different evidence", 422);
    return { booking: existing, duplicate: true };
  }
  if (quote.status === "expired" || Date.parse(quote.expiresAt) <= now.getTime() && quote.status !== "accepted")
    throw err(RuleError, "QUOTE_EXPIRED", "An expired quote cannot become a completed booking", 422);
  if (quote.status !== "accepted" || ensureQuoteBookingLifecycle(quote, now).state !== "confirmed")
    throw err(RuleError, "QUOTE_NOT_ACCEPTED",
      "Only a confirmed (not cancelled/no-show/disputed) quote booking can be completed", 422);
  if (!cityStatus(env, quote.cityId).bookable)
    throw err(RuleError, "BOOKING_NOT_OPEN", "Booking is not open yet for this city", 403);
  if (body.serviceCompleted !== true)
    throw err(RuleError, "SERVICE_COMPLETION_REQUIRED", "Explicit serviceCompleted attestation required", 422);
  const evidence = resolveCompletionEvidence(store, quote, evidenceId, RuleError, { now });
  if (quote.date > kolkataDate(now))
    throw err(RuleError, "BOOKING_NOT_DUE", `Service date ${quote.date} has not been reached yet`, 422);
  const vendor = store.vendors.get(quote.artistVendorId);
  if (!vendor || vendor.demo)
    throw err(RuleError, "ARTIST_NOT_QUOTABLE", "Booking artist is not a real artist", 422);
  const booking = { id: `booking-${quote.id}`, status: "completed", quoteId: quote.id,
    artistVendorId: quote.artistVendorId, cityId: quote.cityId, guests: quote.guests,
    date: quote.date, categoryId: quote.categoryId, demo: false,
    completedAt: now.toISOString(), completedBy: actor?.id || null,
    completionEvidenceId: evidence.id, completionEvidenceRef: evidence.id,
    receiptRef: evidence.receiptRef, completionReceiptRef: evidence.receiptRef,
    receiptArtefactId: evidence.receiptArtefactId, receiptSha256: evidence.receiptSha256,
    completionConfirmedBy: evidence.confirmedBy, completionConfirmedAt: evidence.confirmedAt,
    lifecycleState: "completed",
    lifecycleVersion: (quote.bookingLifecycle?.version || 1) + 1,
    source: "accepted_quote_lifecycle" };
  transitionQuoteBooking(quote, "completed",
    { reason: "service_completed", actorId: actor?.id || null, now });
  booking.lifecycleVersion = quote.bookingLifecycle.version;
  booking.lifecycleHistory = quote.bookingLifecycle.history.map((h) => ({ ...h }));
  store.completedBookings.push(booking);
  evidence.consumedByBookingId = booking.id;
  quote.status = "completed"; quote.completedAt = booking.completedAt; quote.bookingId = booking.id;
  return { booking, duplicate: false };
}
export const publicCompletedBooking = (b) => ({ ...b });

// ---- PR9 commission terms, founding entitlement, ledger (OFF default) ----
// Artist owner accepts commission terms in writing (server timestamp).
export function acceptCommissionTerms(vendor, body = {}, RuleError, now = new Date()) {
  if (!vendor || vendor.type !== "artist") throw err(RuleError, "NOT_ARTIST", "Only an artist can accept commission terms", 403);
  if (body.accept !== true || body.termsVersion !== COMMISSION_TERMS_VERSION)
    throw err(RuleError, "COMMISSION_TERMS_REQUIRED",
      `Explicit acceptance of ${COMMISSION_TERMS_VERSION} required: 10% of completed service subtotal; founding offer where assigned`, 422);
  vendor.commissionTerms = { version: COMMISSION_TERMS_VERSION, acceptedAt: now.toISOString(),
    rateBps: COMMISSION_RATE_BPS };
  return vendor.commissionTerms;
}

function foundingEligible(vendor) {
  return !!vendor && !vendor.demo && vendor.type === "artist" &&
    cityIdOf(vendor.city || "Hyderabad") === "hyderabad" &&
    (vendor.categories || [vendor.workType || "party-makeup"]).includes("party-makeup") &&
    vendor.status === "approved" && validVerificationRecord(vendor) &&
    vendor.commissionTerms?.version === COMMISSION_TERMS_VERSION && !!vendor.commissionTerms?.acceptedAt;
}
function assertFoundingEligible(vendor, RuleError) {
  if (!vendor || vendor.demo || vendor.type !== "artist" ||
      cityIdOf(vendor.city || "Hyderabad") !== "hyderabad" ||
      !(vendor.categories || [vendor.workType || "party-makeup"]).includes("party-makeup"))
    throw err(RuleError, "FOUNDING_NOT_ELIGIBLE", "Founding offer is only for verified Hyderabad Party Makeup artists", 422);
  if (vendor.status !== "approved" || !validVerificationRecord(vendor))
    throw err(RuleError, "FOUNDING_NOT_VERIFIED", "Artist must be verified and approved before a founding slot", 422);
  if (vendor.commissionTerms?.version !== COMMISSION_TERMS_VERSION || !vendor.commissionTerms?.acceptedAt)
    throw err(RuleError, "COMMISSION_TERMS_REQUIRED", "Artist must accept commission terms before a founding slot", 422);
}
// Eligibility instant = when the last gate passed (listing approval or
// commission-terms acceptance, whichever later). Queue order is that
// instant, tie-broken by vendor insertion order (registration order), so
// "first 10" is deterministic even within the same millisecond.
const foundingEligibleSince = (vendor) => Math.max(
  Date.parse(vendor.verification?.decidedAt || "") || 0,
  Date.parse(vendor.commissionTerms?.acceptedAt || "") || 0);
export function foundingQueue(store) {
  ensureCityPricingStore(store);
  const assigned = new Set(store.foundingEntitlements.map((x) => x.artistVendorId));
  return [...store.vendors.values()]
    .map((vendor, index) => ({ vendor, index, since: foundingEligibleSince(vendor) }))
    .filter(({ vendor }) => foundingEligible(vendor) && !assigned.has(vendor.id))
    .sort((a, b) => a.since - b.since || a.index - b.index)
    .map(({ vendor, since }) => ({ artistVendorId: vendor.id, eligibleSince: new Date(since).toISOString() }));
}

// Exactly 10 slots, in eligible order, assigned once per artist, only
// while the founding flag is ON in an explicit environment. The whole
// check-and-assign is one synchronous critical section (Lambda persists
// with a conditional write and replays on conflict), so concurrent
// assigns cannot overshoot 10, duplicate a slot, or let the 11th in.
// Salon/team slots are not assigned here (Akshat has not approved salon
// founding eligibility).
export function assignFounding(store, body = {}, env, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  if (!featureEnabled(env, "foundingOffer"))
    throw err(RuleError, "FOUNDING_OFFER_OFF", "Founding offer is OFF", 403);
  const vendor = store.vendors.get(clean(body.artistVendorId, 80));
  assertFoundingEligible(vendor, RuleError);
  const existing = store.foundingEntitlements.find((x) => x.artistVendorId === vendor.id);
  if (existing) return { entitlement: existing, duplicate: true };
  if (store.foundingEntitlements.length >= FOUNDING_MAX_ARTISTS)
    throw err(RuleError, "FOUNDING_FULL", "All 10 founding artist slots are assigned", 422);
  const slots = store.foundingEntitlements.map((x) => x.slot);
  if (new Set(slots).size !== slots.length || slots.some((n) => !Number.isInteger(n) || n < 1 || n > FOUNDING_MAX_ARTISTS))
    throw err(RuleError, "FOUNDING_SLOT_CONFLICT", "Existing founding slots are inconsistent; refusing to assign", 409);
  const queue = foundingQueue(store);
  const position = queue.findIndex((x) => x.artistVendorId === vendor.id);
  const remaining = FOUNDING_MAX_ARTISTS - store.foundingEntitlements.length;
  if (position < 0 || position >= remaining)
    throw err(RuleError, "FOUNDING_QUEUE_ORDER",
      `Founding slots go to the first ${FOUNDING_MAX_ARTISTS} eligible artists in order; this artist is #${position + 1} in the eligible queue with ${remaining} slot(s) left`, 422);
  if (position !== 0)
    throw err(RuleError, "FOUNDING_QUEUE_ORDER",
      `Founding slots are assigned in eligible order; ${position} earlier eligible artist(s) must be assigned first`, 422);
  const entitlement = { id: randomUUID(), artistVendorId: vendor.id,
    slot: Math.max(0, ...slots) + 1, assignedAt: now.toISOString(),
    eligibleSince: queue[0].eligibleSince,
    expiresAt: new Date(now.getTime() + FOUNDING_WINDOW_DAYS * 86400e3).toISOString(),
    freeBookingsTotal: FOUNDING_FREE_BOOKINGS, freeBookingsUsed: 0, status: "active" };
  store.foundingEntitlements.push(entitlement);
  return { entitlement, duplicate: false };
}

// Founding window is half-open: assignedAt <= completedAt < expiresAt.
// Usage is derived from the ledger (authoritative), never trusted from the
// mutable counter, so a tampered/reset counter cannot mint extra free slots.
const foundingUsedFromLedger = (store, entitlementId) => store.commissionLedger
  .filter((x) => x.kind === "commission" && x.foundingApplied && x.foundingEntitlementId === entitlementId).length;
const foundingActive = (store, artistVendorId, at) => {
  const e = store.foundingEntitlements.find((x) => x.artistVendorId === artistVendorId);
  if (!e || e.status !== "active") return null;
  const assignedAt = Date.parse(e.assignedAt), expiresAt = Date.parse(e.expiresAt);
  if (!Number.isFinite(assignedAt) || !Number.isFinite(expiresAt)) return null;
  if (!(assignedAt <= at.getTime() && at.getTime() < expiresAt)) return null;
  if (foundingUsedFromLedger(store, e.id) >= (e.freeBookingsTotal ?? FOUNDING_FREE_BOOKINGS)) return null;
  return e;
};

// Authoritative completed booking: a pre-existing server-side record only.
// The commission request can never create one — an invented bookingRef,
// caller-supplied completedAt, or a merely accepted quote is not a booking.
// Sources: store.completedBookings / store.bookings (booking lifecycle,
// PR11) and completed pools with an assigned artist.
function findAuthoritativeBooking(store, bookingRef) {
  const rows = [...(store.completedBookings || []),
    ...(Array.isArray(store.bookings) ? store.bookings : store.bookings instanceof Map ? [...store.bookings.values()] : [])];
  for (const b of rows) {
    const id = clean(b?.id || b?.bookingId || b?.bookingRef, 120);
    if (id && id === bookingRef) return { id, status: clean(b.status, 40).toLowerCase(),
      quoteId: clean(b.quoteId, 80) || null,
      artistVendorId: clean(b.artistVendorId || b.artistId, 80) || null,
      completedAt: b.completedAt || null, cityId: b.cityId ? cityIdOf(b.cityId) : null,
      guests: Number.isInteger(b.guests) ? b.guests : Number.isInteger(b.guestCount) ? b.guestCount : null,
      completionEvidenceId: clean(b.completionEvidenceId, 120) || null,
      receiptRef: clean(b.receiptRef || b.completionReceiptRef, 100) || null,
      receiptArtefactId: clean(b.receiptArtefactId, 120) || null,
      receiptSha256: clean(b.receiptSha256, 80) || null,
      lifecycleState: clean(b.lifecycleState, 40) || null, demo: !!b.demo };
  }
  for (const pool of store.pools?.values?.() || []) {
    if (pool.id === bookingRef) return { id: pool.id, status: clean(pool.status, 40).toLowerCase(),
      quoteId: clean(pool.quoteId || pool.assignment?.quoteId, 80) || null,
      artistVendorId: clean(pool.assignment?.artist?.id, 80) || null,
      completedAt: pool.completedAt || pool.assignment?.completedAt || null,
      cityId: pool.cityId ? cityIdOf(pool.cityId) : null,
      guests: (pool.bookings || []).reduce((n, b) => n + (b.count || 0), 0) || null,
      demo: (pool.bookings || []).length > 0 && pool.bookings.every((b) => b.demo) };
    for (const b of pool.bookings || []) {
      const id = clean(b.bookingId || b.id, 120);
      if (id && id === bookingRef) return { id, status: clean(b.status || pool.status, 40).toLowerCase(),
        quoteId: clean(b.quoteId || pool.quoteId, 80) || null,
        artistVendorId: clean(b.artistVendorId || pool.assignment?.artist?.id, 80) || null,
        completedAt: b.completedAt || pool.completedAt || null,
        cityId: pool.cityId ? cityIdOf(pool.cityId) : null,
        guests: Number.isInteger(b.count) ? b.count : null,
        lifecycleState: clean(b.lifecycleState, 40) || null, demo: !!b.demo };
    }
  }
  return null;
}

// Record commission for one authoritative completed booking. Booking,
// quote, artist, guests, city and completedAt must all match server-side
// records; amounts derive only from the accepted quote snapshot. One
// commission per booking and one booking per quote: an exact retry returns
// the same entry, any different pairing is a conflict. Founding claim +
// ledger append happen in one synchronous critical section (Lambda saves
// the snapshot with a conditional write), so free slots cannot double-spend.
export function recordCommission(store, body = {}, env, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  if (!featureEnabled(env, "commission"))
    throw err(RuleError, "COMMISSION_OFF", "Commission is OFF; no ledger entry created", 403);
  const bookingRef = clean(body.bookingRef || body.bookingId, 120);
  if (!bookingRef) throw err(RuleError, "BAD_BOOKING_REF", "bookingRef required");
  const requestedQuoteId = clean(body.quoteId, 80) || null;
  const existing = store.commissionLedger.find((x) => x.kind === "commission" && x.bookingRef === bookingRef);
  if (existing) {
    if (requestedQuoteId && requestedQuoteId !== existing.quoteId)
      throw err(RuleError, "COMMISSION_BOOKING_CONFLICT", "This booking already has commission from a different quote", 409);
    return { entry: existing, duplicate: true };
  }
  const booking = findAuthoritativeBooking(store, bookingRef);
  if (!booking)
    throw err(RuleError, "BOOKING_NOT_FOUND", "No authoritative booking record exists for this bookingRef; commission cannot be recorded for an invented reference", 404);
  if (booking.demo || booking.status !== "completed" ||
      (booking.lifecycleState && booking.lifecycleState !== "completed"))
    throw err(RuleError, "BOOKING_NOT_COMPLETED", "Commission needs a completed, non-demo booking", 422);
  if (!booking.quoteId)
    throw err(RuleError, "BOOKING_QUOTE_MISSING", "Completed booking has no linked quote snapshot", 422);
  if (requestedQuoteId && requestedQuoteId !== booking.quoteId)
    throw err(RuleError, "QUOTE_BOOKING_MISMATCH", "Quote does not match the completed booking", 422);
  const quote = store.quotes.find((q) => q.id === booking.quoteId);
  if (quote?.bookingLifecycle &&
      ["cancelled", "no_show", "disputed"].includes(quote.bookingLifecycle.state))
    throw err(RuleError, "BOOKING_NOT_COMPLETED", "Commission needs a completed, non-demo booking", 422);
  if (!quote || !["accepted", "completed"].includes(quote.status))
    throw err(RuleError, "QUOTE_NOT_ACCEPTED", "Commission needs the booking's accepted quote snapshot", 422);
  // Commission re-verifies the server completion evidence: a completed
  // booking row without a matching quote-creator confirmation record
  // (fabricated, tampered, or another booking's evidence) never accrues.
  const evidence = resolveCompletionEvidence(store, quote, booking.completionEvidenceId,
    RuleError, { bookingId: booking.id, now });
  if (booking.receiptRef !== evidence.receiptRef ||
      booking.receiptArtefactId !== evidence.receiptArtefactId ||
      booking.receiptSha256 !== evidence.receiptSha256)
    throw err(RuleError, "COMPLETION_EVIDENCE_MISMATCH",
      "Completed booking receipt artefact does not match the stored receipt bytes/hash", 422);
  if (Date.parse(evidence.confirmedAt) > Date.parse(booking.completedAt || ""))
    throw err(RuleError, "COMPLETION_EVIDENCE_MISMATCH", "Completion was recorded before service was confirmed", 422);
  if (store.commissionLedger.some((x) => x.kind === "commission" && x.quoteId === quote.id))
    throw err(RuleError, "QUOTE_ALREADY_USED", "This quote already funded commission for another booking; quotes cannot be reused", 409);
  if (!booking.artistVendorId || booking.artistVendorId !== quote.artistVendorId)
    throw err(RuleError, "QUOTE_ARTIST_MISMATCH", "Booking artist does not match the quote artist", 422);
  if (booking.cityId && booking.cityId !== quote.cityId)
    throw err(RuleError, "QUOTE_CITY_MISMATCH", "Booking city does not match the quote city", 422);
  if (booking.guests !== null && booking.guests !== quote.guests)
    throw err(RuleError, "QUOTE_GUESTS_MISMATCH", "Booking guest count does not match the quote", 422);
  const completedMs = Date.parse(booking.completedAt || "");
  if (!Number.isFinite(completedMs))
    throw err(RuleError, "BOOKING_COMPLETED_AT_MISSING", "Completed booking has no valid server completedAt", 422);
  if (body.completedAt && Date.parse(body.completedAt) !== completedMs)
    throw err(RuleError, "COMPLETED_AT_MISMATCH", "completedAt is taken from the booking record, not the request", 422);
  const completedAt = new Date(completedMs);
  if (completedMs > now.getTime())
    throw err(RuleError, "BOOKING_COMPLETED_IN_FUTURE", "Booking completion time is in the future", 422);
  if (quote.acceptedAt && Date.parse(quote.acceptedAt) > completedMs)
    throw err(RuleError, "QUOTE_ACCEPTED_AFTER_COMPLETION", "Quote was accepted after booking completion", 422);
  const vendor = store.vendors.get(quote.artistVendorId);
  if (!vendor || vendor.demo || vendor.commissionTerms?.version !== COMMISSION_TERMS_VERSION ||
      !vendor.commissionTerms?.acceptedAt || Date.parse(vendor.commissionTerms.acceptedAt) > completedMs)
    throw err(RuleError, "COMMISSION_TERMS_REQUIRED", "Artist had not accepted commission terms before completion", 422);
  // Atomic founding claim: eligibility re-check, counter sync and ledger
  // append with no await/yield between them; roll back on any failure.
  const entitlement = featureEnabled(env, "foundingOffer")
    ? foundingActive(store, vendor.id, completedAt) : null;
  const rateBps = entitlement ? 0 : COMMISSION_RATE_BPS;
  const serviceSubtotalPaise = quote.serviceSubtotalPaise;
  const commissionPaise = bpsOf(serviceSubtotalPaise, rateBps);
  const entry = { id: randomUUID(), kind: "commission", bookingRef, bookingId: booking.id, quoteId: quote.id,
    completionEvidenceId: evidence.id, receiptRef: evidence.receiptRef,
    receiptArtefactId: evidence.receiptArtefactId, receiptSha256: evidence.receiptSha256,
    artistVendorId: vendor.id, cityId: quote.cityId, currency: "INR",
    serviceSubtotalPaise, excludedPaise: quote.addonsPaise + quote.travelPaise + quote.taxPaise,
    rateBps, commissionPaise, artistNetServicePaise: serviceSubtotalPaise - commissionPaise,
    foundingApplied: !!entitlement, foundingEntitlementId: entitlement?.id || null,
    status: "accrued", completedAt: completedAt.toISOString(), createdAt: now.toISOString() };
  const priorUsed = entitlement?.freeBookingsUsed;
  try {
    if (entitlement) {
      const used = foundingUsedFromLedger(store, entitlement.id);
      if (used >= (entitlement.freeBookingsTotal ?? FOUNDING_FREE_BOOKINGS))
        throw err(RuleError, "FOUNDING_EXHAUSTED", "Founding free bookings are exhausted", 422);
      entitlement.freeBookingsUsed = used + 1;
      entitlement.version = (entitlement.version || 0) + 1;
    }
    store.commissionLedger.push(entry);
    quote.commissionEntryId = entry.id;
    quote.commissionBookingRef = bookingRef;
  } catch (e) {
    if (entitlement) entitlement.freeBookingsUsed = priorUsed;
    const i = store.commissionLedger.indexOf(entry);
    if (i >= 0) store.commissionLedger.splice(i, 1);
    throw e;
  }
  return { entry, duplicate: false };
}

// Partial cancellation/refund: adjustment entry reduces commission in
// proportion to the refunded service subtotal; never below zero total,
// and a founding 0% entry stays 0 (no retroactive charge).
export function adjustCommission(store, body = {}, env, RuleError, now = new Date()) {
  ensureCityPricingStore(store);
  if (!featureEnabled(env, "commission"))
    throw err(RuleError, "COMMISSION_OFF", "Commission is OFF", 403);
  const original = store.commissionLedger.find((x) => x.id === clean(body.entryId, 80) && x.kind === "commission");
  if (!original) throw err(RuleError, "NO_LEDGER_ENTRY", "Commission entry not found", 404);
  const refundedSubtotalPaise = paise(body.refundedSubtotalPaise, RuleError, "refundedSubtotalPaise", { min: 1 });
  const alreadyRefunded = store.commissionLedger
    .filter((x) => x.kind === "adjustment" && x.originalEntryId === original.id)
    .reduce((s, x) => s + x.refundedSubtotalPaise, 0);
  if (alreadyRefunded + refundedSubtotalPaise > original.serviceSubtotalPaise)
    throw err(RuleError, "REFUND_EXCEEDS_SUBTOTAL", "Refunded subtotal exceeds the booking service subtotal", 422);
  const adjustmentPaise = -bpsOf(refundedSubtotalPaise, original.rateBps);
  const entry = { id: randomUUID(), kind: "adjustment", originalEntryId: original.id,
    bookingRef: original.bookingRef, artistVendorId: original.artistVendorId,
    currency: "INR", refundedSubtotalPaise, rateBps: original.rateBps,
    commissionPaise: adjustmentPaise, reason: clean(body.reason, 200) || "partial_refund",
    status: "accrued", createdAt: now.toISOString() };
  store.commissionLedger.push(entry);
  return entry;
}

export const publicLedgerEntry = (e) => ({ ...e });
export const publicEntitlement = (e) => ({ ...e });
