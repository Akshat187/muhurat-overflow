// Environment + feature-flag separation for the real-production migration.
//
// Safety contract:
// - Every real-production flag defaults OFF. Only the exact string "1"
//   enables a flag; missing/unknown/misspelled values fail closed.
// - Provider credentials alone never enable a real-production feature.
//   In an explicitly named staging/production environment, the matching
//   flag AND provider configuration are both required (see production.js).
// - MUHURAT_ENV unset is production-like for demo: seed/reset fail closed.
//   Labelled demo requires explicit development/staging + FEATURE_DEMO=1.
// - This module never returns secret values, only names/booleans.

export const ENVIRONMENTS = ["development", "staging", "production"];

const FLAG_ENV = {
  realBooking: "FEATURE_REAL_BOOKING",
  realPooling: "FEATURE_REAL_POOLING",
  mehndi: "FEATURE_MEHNDI",
  otherCategories: "FEATURE_OTHER_CATEGORIES",
  cityBooking: "FEATURE_CITY_BOOKING",
  commission: "FEATURE_COMMISSION",
  foundingOffer: "FEATURE_FOUNDING_OFFER",
  manualUpi: "FEATURE_MANUAL_UPI",
  livePayments: "FEATURE_LIVE_PAYMENTS",
  sms: "FEATURE_SMS",
  whatsapp: "FEATURE_WHATSAPP",
  emailMarketing: "FEATURE_EMAIL_MARKETING",
  bedrock: "FEATURE_BEDROCK",
  reviews: "FEATURE_REVIEWS",
  demo: "FEATURE_DEMO",
  providerSandbox: "FEATURE_PROVIDER_SANDBOX",
  emailTransactional: "FEATURE_EMAIL_TRANSACTIONAL",
  support: "FEATURE_SUPPORT",
  analytics: "FEATURE_ANALYTICS",
};

export const FEATURE_FLAG_ENV = Object.freeze({ ...FLAG_ENV });

export function resolveEnvironment(env = process.env) {
  const raw = String(env.MUHURAT_ENV || "").trim().toLowerCase();
  if (!raw) return { name: "pilot-legacy", explicit: false, valid: true, realProduction: false };
  const aliases = { dev: "development", development: "development", stage: "staging", staging: "staging", prod: "production", production: "production" };
  const name = aliases[raw];
  if (!name) return { name: "invalid", explicit: true, valid: false, realProduction: false };
  return { name, explicit: true, valid: true, realProduction: name === "production" };
}

export function resolveFlags(env = process.env) {
  return Object.freeze(Object.fromEntries(
    Object.entries(FLAG_ENV).map(([flag, envName]) => [flag, env[envName] === "1"]),
  ));
}

export function buildSha(env = process.env) {
  const candidate = String(env.BUILD_SHA || env.GIT_COMMIT || env.AWS_COMMIT_ID || "").trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(candidate) ? candidate : "unknown";
}

// Analytics collector must stay first-party. The server publishes only a
// root-relative path (never an absolute/cross-origin URL, credentials, query
// or fragment); the browser re-validates it against the page origin.
export function analyticsEndpoint(env = process.env) {
  const raw = String(env.ANALYTICS_ENDPOINT || "").trim();
  return /^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(raw) && !raw.includes("//") ? raw : "";
}

// Public-safe summary: environment, build identity, flag booleans and the
// server-derived analytics switch/endpoint only. The browser must derive
// analytics enablement from this response, never from deploy-time JS config.
export function publicConfig(env = process.env) {
  const environment = resolveEnvironment(env);
  const analyticsOn = featureEnabled(env, "analytics");
  return {
    environment: environment.name,
    environmentExplicit: environment.explicit,
    environmentValid: environment.valid,
    buildSha: buildSha(env),
    flags: resolveFlags(env),
    analytics: {
      enabled: analyticsOn,
      endpoint: analyticsOn ? analyticsEndpoint(env) : "",
    },
  };
}

// True when a real-production feature may run: explicit valid environment,
// flag ON. Provider/key checks stay with the provider code.
export function featureEnabled(env, flag) {
  const environment = resolveEnvironment(env);
  return environment.valid && environment.explicit && resolveFlags(env)[flag] === true;
}

// Legacy pilot compatibility applies only when MUHURAT_ENV is unset.
// Once staging/production is named, flags fail closed.
export function legacyPilot(env = process.env) {
  return !resolveEnvironment(env).explicit;
}

// Demo seed/reset fail-closed: unset/invalid/production env NEVER enables
// demo (a production-like deploy that forgot MUHURAT_ENV must not seed or
// reset). Only explicit development/staging + FEATURE_DEMO=1, or the test
// runner (NODE_ENV=test, never set in Lambda), may enable it.
export function demoEnabled(env = process.env) {
  const e = resolveEnvironment(env);
  if (e.explicit && e.valid && e.name !== "production") return env.FEATURE_DEMO === "1";
  if (!e.explicit && env.NODE_ENV === "test") return true;
  return false;
}

// PR10: real (non-demo) pooling in an explicit environment needs all
// three gates. Legacy pilot (MUHURAT_ENV unset) keeps supervised-pilot
// behaviour; demo pools are isolated and labelled separately.
export function realPoolingEnabled(env = process.env) {
  if (legacyPilot(env)) return true;
  return featureEnabled(env, "realBooking") &&
    featureEnabled(env, "cityBooking") && featureEnabled(env, "realPooling");
}
