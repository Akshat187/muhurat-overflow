# Persistent Dual-Write Monitoring — Cost Plan & Options

Status: **Plan written; zero AWS infra/IAM/alarm changes applied.**
Code-only DynamoDB health-item hooks are implemented behind `STORAGE_MODE=dual` (current live mode is `STORAGE_MODE=snapshot`, which makes **0 extra DynamoDB calls** and costs **\$0.00/mo**).

## Problem
Previously `dualWriteHealth` in `src/production.js` lived only in Lambda container memory:
- Cold starts reset `ok: true` and `failures: 0`, hiding an ongoing entity dual-write outage.
- Multiple concurrent Lambda containers disagreed on health status.
- No durable error history or proactive alert existed.

## Options & Monthly Cost Estimate (`ap-southeast-2` Sydney)

Pricing reference: DynamoDB On-Demand `PAY_PER_REQUEST` (`~$1.425` / 1M WRU, `~$0.285` / 1M RRU, `~$0.285`/GB-month; 25 GB storage Free Tier); CloudWatch custom metric (`$0.30`/metric/mo, 10 metrics Free Tier) + alarm (`$0.10`/alarm/mo, 10 alarms Free Tier); SNS email (`$0.00` for first 1,000 emails/mo).

| Option | Infra change? | Writes / mo (pilot) | Reads / mo (pilot) | Est. cost / mo | Survives cold start & multi-container? | Proactive alert? |
| --- | --- | --- | --- | --- | --- | --- |
| **A. Existing DynamoDB item** (`PK=HEALTH#production`, `SK=DUALWRITE`) | **None** (reuses `MuhuratOverflow` table & existing IAM) | 0 in `snapshot`; ~24–100 WRU in `dual` (transition + hourly tick only) | 0 in `snapshot`; ~720–2,000 RRU in `dual` (60s-cached admin/tick reads) | **\$0.00** (`snapshot`) / **< \$0.01** (`dual`) | **Yes** | Panel only (Admin Health) |
| **B. Option A + CloudWatch Custom Metric + Alarm + SNS email** | **Yes** (requires Akshat approval: `cloudwatch:PutMetricData` IAM, Alarm, SNS topic/subscription) | Same DDB writes + ~1–720 metric points | Same | **\$0.00** if within Free Tier, else **~\$0.40/mo** | **Yes** | **Yes** (email within ~5 min) |
| **C. Existing CloudWatch Logs metric filter on `dual_write_failed` JSON** | **Yes** (requires Akshat approval: MetricFilter + Alarm + SNS, no Lambda IAM change) | 0 extra DDB writes | 0 | **\$0.00** if within Free Tier, else **~\$0.10–\$0.40/mo** (log ingestion already paid) | **Yes** | **Yes** (email within ~5 min) |

## What Is Implemented Now (Zero Infra Cost)
- `src/lambda.js` (`dynamoPersistence`): adds `loadDualWriteStatus()` and `saveDualWriteStatus(status)` targeting `PK=HEALTH#production, SK=DUALWRITE` in the existing `MuhuratOverflow` table.
- `src/production.js`: adds `hydrateDualWriteStatus()`, `persisted`, and `storage` (`"in-memory"` vs `"dynamodb-health-item"`) surfaced in `monitoring().dualWrite` and `monitoring().health.checks.dualWrite`.
- Strictly gated to `STORAGE_MODE=dual`:
  - On `saveEntities` failure: hydrates existing record (if not yet loaded in this container), increments `failures`, and writes the health item.
  - On `saveEntities` success: writes only on unhealthy → healthy recovery transition or hourly `scheduled` tick (no write amplification on steady-state traffic).
  - On `scheduled` tick or authenticated `/api/state`: hydrates from DynamoDB at most once every 60s per container.
  - In current `STORAGE_MODE=snapshot`: **0 reads, 0 writes, \$0.0000/mo**.

## Separate Approval Gate (Amplify Gen 3 HTTP Response Headers)
Live check on 27 Dec 2026 confirmed **both** `https://muhurat.amplify.app` and `https://pr-1-fjak--muhurat.amplify.app` ignore `customHttp.yml` (AWS Amplify Gen 3 deprecated `customHttp.yml` and console custom headers for pure static HTML/CSS/JS sites). This PR adds `<meta http-equiv="Content-Security-Policy">` and `<meta name="referrer" content="no-referrer">` (live immediately at \$0 cost), **but `<meta>` cannot enforce `frame-ancestors`, `X-Frame-Options`, `Permissions-Policy`, or `Cache-Control`**.

Options requiring Akshat's approval:
1. **CloudFront + S3 static hosting** with a **Response Headers Policy** (Response Headers Policy itself is \$0; CloudFront Free Tier covers 1 TB/mo + 10M requests/mo) — emits full HTTP headers cleanly.
2. **Thin framework wrapper (Astro/Next.js/SvelteKit)** on Amplify Gen 3 with edge header config/middleware — keeps Amplify Gen 3, adds build tooling.

## Recommendation
1. Keep Option A active in code now (already safe at \$0 in `snapshot` mode).
2. When flipping `STORAGE_MODE=dual`, approve **Option C** (Logs MetricFilter on existing `dual_write_failed` JSON + Alarm + SNS email, ~\$0.00–\$0.40/mo, zero Lambda IAM expansion) for proactive alerting.
3. Separately approve S3 + CloudFront (with Response Headers Policy) or a thin framework wrapper to get real HTTP `X-Frame-Options` / `frame-ancestors` / `Permissions-Policy` / `Cache-Control` headers.
