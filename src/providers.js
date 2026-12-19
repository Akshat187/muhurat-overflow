// Real provider adapters. All network calls go through an injectable fetch
// so tests use mocks and no real keys/money/SMS are touched in CI.
// Keys come from Lambda env only, entered by the owner, never in chat/code.
import { createHmac, timingSafeEqual } from "node:crypto";

const timeoutFetch = async (fetchImpl, url, options = {}, ms = 8000) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return await fetchImpl(url, { ...options, signal: ctl.signal }); }
  finally { clearTimeout(timer); }
};
const jsonBody = async (res) => { try { return await res.json(); } catch { return {}; } };

// ---- OTP delivery: MSG91 (India DLT) or Twilio SMS ----
export async function sendOtpSms({ phone, code, env = process.env, fetchImpl = globalThis.fetch }) {
  const provider = String(env.OTP_PROVIDER || "").toLowerCase();
  if (!provider || !env.OTP_API_KEY) return { sent: false, delivery: "provider_not_configured" };
  try {
    if (provider === "msg91") {
      if (!env.OTP_TEMPLATE_ID) return { sent: false, delivery: "provider_missing_template" };
      const res = await timeoutFetch(fetchImpl, env.OTP_API_URL || "https://control.msg91.com/api/v5/otp", {
        method: "POST",
        headers: { "content-type": "application/json", authkey: env.OTP_API_KEY },
        body: JSON.stringify({ template_id: env.OTP_TEMPLATE_ID, mobile: `91${phone}`, otp: code,
          sender: env.OTP_SENDER_ID || undefined }),
      });
      const data = await jsonBody(res);
      const ok = res.ok && (data.type === "success" || data.message);
      return { sent: !!ok, delivery: ok ? "msg91_sent" : "msg91_failed",
        providerRef: data.request_id || data.message || null, status: res.status };
    }
    if (provider === "twilio") {
      if (!env.OTP_ACCOUNT_SID || !env.OTP_FROM) return { sent: false, delivery: "provider_missing_config" };
      const auth = Buffer.from(`${env.OTP_ACCOUNT_SID}:${env.OTP_API_KEY}`).toString("base64");
      const res = await timeoutFetch(fetchImpl,
        env.OTP_API_URL || `https://api.twilio.com/2010-04-01/Accounts/${env.OTP_ACCOUNT_SID}/Messages.json`, {
          method: "POST",
          headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ To: `+91${phone}`, From: env.OTP_FROM,
            Body: `Muhurat Overflow OTP: ${code}. Valid 5 minutes. Do not share.` }).toString(),
        });
      const data = await jsonBody(res);
      const ok = res.ok && !!data.sid;
      return { sent: ok, delivery: ok ? "twilio_sent" : "twilio_failed",
        providerRef: data.sid || null, providerStatus: data.status || null, status: res.status };
    }
    return { sent: false, delivery: "provider_unknown" };
  } catch (e) {
    return { sent: false, delivery: "provider_error", error: e.name === "AbortError" ? "timeout" : "network" };
  }
}

// ---- Razorpay Orders API ----
export async function createRazorpayOrder({ amountPaise, receipt, notes, env = process.env, fetchImpl = globalThis.fetch }) {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET)
    return { ok: false, status: "provider_disabled" };
  try {
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
    const res = await timeoutFetch(fetchImpl, env.RAZORPAY_API_URL || "https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, "content-type": "application/json" },
      body: JSON.stringify({ amount: amountPaise, currency: "INR", receipt, notes, payment_capture: 1 }),
    });
    const data = await jsonBody(res);
    if (!res.ok || !data.id) return { ok: false, status: "provider_error", httpStatus: res.status,
      error: data.error?.description || "Razorpay order failed" };
    return { ok: true, status: "order_created", order: data };
  } catch (e) {
    return { ok: false, status: "provider_error", error: e.name === "AbortError" ? "timeout" : "network" };
  }
}

// ---- Razorpay Refunds API ----
// POST /v1/payments/{payment_id}/refund. Response is validated by caller
// against the local payment (id, payment_id, amount, currency, status).
export async function createRazorpayRefund({ razorpayPaymentId, amountPaise, receipt, notes, env = process.env, fetchImpl = globalThis.fetch }) {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET)
    return { ok: false, status: "provider_disabled" };
  if (!razorpayPaymentId) return { ok: false, status: "provider_error", error: "Missing Razorpay payment id" };
  try {
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
    const base = (env.RAZORPAY_API_BASE || "https://api.razorpay.com/v1").replace(/\/$/, "");
    const url = env.RAZORPAY_REFUND_API_URL ||
      `${base}/payments/${encodeURIComponent(razorpayPaymentId)}/refund`;
    const res = await timeoutFetch(fetchImpl, url, {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, "content-type": "application/json" },
      body: JSON.stringify({ amount: amountPaise, speed: "normal", receipt, notes }),
    });
    const data = await jsonBody(res);
    if (!res.ok || !data.id) return { ok: false, status: "provider_error", httpStatus: res.status,
      error: data.error?.description || "Razorpay refund failed" };
    return { ok: true, status: data.status || "pending", refund: data };
  } catch (e) {
    return { ok: false, status: "provider_error", error: e.name === "AbortError" ? "timeout" : "network" };
  }
}

// Checkout success signature: HMAC_SHA256(order_id + "|" + payment_id, secret)
export function verifyCheckoutSignature({ orderId, paymentId, signature, secret }) {
  if (!orderId || !paymentId || !signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest();
  const hex = String(signature).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  const given = Buffer.from(hex, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ---- OSRM routing (free public demo server / self-hosted via OSRM_BASE_URL).
// Road distance/duration, NO live traffic. Caller falls back to haversine. ----
export async function osrmRoute({ from, to, env = process.env, fetchImpl = globalThis.fetch }) {
  if (env.OSRM_ENABLED === "0") return null;
  const base = (env.OSRM_BASE_URL || "https://router.project-osrm.org").replace(/\/$/, "");
  const url = `${base}/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=false`;
  try {
    const res = await timeoutFetch(fetchImpl, url, { headers: { accept: "application/json" } }, 5000);
    const data = await jsonBody(res);
    const route = data.routes?.[0];
    if (!res.ok || data.code !== "Ok" || !route) return null;
    return { distanceKm: Math.round(route.distance / 100) / 10,
      travelMins: Math.max(1, Math.ceil(route.duration / 60)), source: "osrm-road-no-traffic" };
  } catch { return null; }
}
