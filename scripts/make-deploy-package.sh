#!/usr/bin/env bash
# Build a verified, console/CloudShell-ready Muhurat Overflow deploy package.
# This script does NOT call AWS and does NOT use any cloud credit.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-$APP_DIR/../deploy-package-2026-12-17}"
API_BASE="${API_BASE:-}"
cd "$APP_DIR"

case "$OUT_DIR" in
  *deploy-package*) ;;
  *) echo "Refusing unexpected output dir: $OUT_DIR"; exit 2 ;;
esac

TEST_LOG="$(mktemp)"
trap 'rm -f "$TEST_LOG"' EXIT
if [[ "${SKIP_TESTS:-}" != "1" ]]; then
  npm test 2>&1 | tee "$TEST_LOG"
fi
TEST_SUMMARY="$(grep -E '^ℹ (tests|pass|fail) ' "$TEST_LOG" | tr '\n' ' ' || true)"

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/frontend" "$OUT_DIR/lambda/src"

cp public/index.html public/style.css public/redesign.css public/app.js public/redesign.js public/i18n.js public/config.js public/demo-engine.js public/google-map.js public/classical-state.js public/journey-state.js public/favicon.svg public/favicon.ico "$OUT_DIR/frontend/"
mkdir -p "$OUT_DIR/frontend/assets" && cp public/assets/*.webp "$OUT_DIR/frontend/assets/"
if [[ -n "$API_BASE" ]]; then
  printf 'window.MUHURAT_API_BASE = "%s";\n' "${API_BASE%/}" > "$OUT_DIR/frontend/config.js"
fi

cp package.json "$OUT_DIR/lambda/"
cp src/api.js src/auth.js src/aws-plan.js src/categories.js src/contact-vault.js src/entity-store.js src/lambda.js src/lifecycle.js src/persistence.js src/production.js src/providers.js src/ratelimit.js src/reservation.js src/route-validator.js src/reservation-dynamo.js src/rules.js src/server.js src/trace.js src/waitlist.js "$OUT_DIR/lambda/src/"

# SAM template for the package layout (lambda/ sits beside the template).
sed -e 's#CodeUri: ../#CodeUri: ./lambda#' \
    -e 's#DO NOT DEPLOY without Akshat.*#Deploy only with Akshat approval of the under-$1 demo cost.#' \
    infra/template.yaml > "$OUT_DIR/backend-template.yaml"

cp scripts/deploy-cloudshell.sh "$OUT_DIR/deploy-cloudshell.sh"
chmod +x "$OUT_DIR/deploy-cloudshell.sh"
cp README.md "$OUT_DIR/APP-README.md"

GIT_COMMIT="$(git rev-parse HEAD 2>/dev/null || echo unknown)"
GIT_DIRTY="$(git status --porcelain | wc -l | tr -d ' ')"
CREATED_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

cat > "$OUT_DIR/README-DEPLOY.md" <<EOF
# Muhurat Overflow — AWS deploy package

Created: $CREATED_UTC
Source commit: $GIT_COMMIT (uncommitted files at packaging: $GIT_DIRTY)
Region: ap-south-1 (Mumbai)
Approved demo cost: under US\$1 expected; no AWS resource was created by packaging.

## What is inside
- \`backend-template.yaml\` — SAM stack: DynamoDB + HTTP API + Lambda + Bedrock IAM + EventBridge hourly tick.
- \`lambda/\` — Node 20 Lambda code (zero npm dependencies; AWS SDK v3 is in the Lambda runtime).
- \`frontend/\` — static website for Amplify manual deployment.
- \`amplify-frontend.zip\` — frontend zip. If \`config.js\` is empty, the CloudShell script bakes in the API URL before upload.
- \`lambda.zip\` — Lambda code zip for inspection/manual upload.
- \`deploy-cloudshell.sh\` — guarded deploy script for AWS CloudShell.
- \`muhurat-overflow-aws-source.zip\` — whole package source for CloudShell upload.
- \`MANIFEST.json\`, \`SHA256SUMS.txt\`, \`VERIFICATION.md\` — contents, checksums, checks run.

## Deploy in AWS CloudShell (after approval)
1. Upload \`muhurat-overflow-aws-source.zip\` to CloudShell and unzip it.
2. Enter the unzipped folder.
3. Run: \`CONFIRM_UNDER_1=YES ./deploy-cloudshell.sh\`
4. Wait for the Amplify job to succeed, open the printed frontend URL.
5. Verify: 4/6 seeded → Salon C adds 2 at 16:00 → 6/6, route 10:00→13:00→16:00, split ₹1,500 / keeps ₹8,500.
6. Also check English/Hindi toggle, Join Vendor pending flow, artist reject → backup Neha.

## Honest limits
- State persists as a versioned DynamoDB snapshot with conditional writes; this is demo-grade, not a multi-table production data model.
- Bedrock Nova Micro is language-only with strict JSON validation and local-parser fallback. If model access is unavailable in the account/region, parsing still works locally and is labelled as fallback.
- Demo vendors/artists are labelled. No OTP, payment, SMS, or WhatsApp sending is claimed.
- Delete the Amplify app and CloudFormation stack after judging if the demo is no longer needed.
EOF

python3 - "$OUT_DIR/MANIFEST.json" "$CREATED_UTC" "$GIT_COMMIT" "$GIT_DIRTY" "$API_BASE" <<'PY'
import json, sys
path, created, commit, dirty, api_base = sys.argv[1:]
manifest = {
  "name": "muhurat-overflow-aws-deploy-package",
  "createdUtc": created,
  "sourceCommit": commit,
  "uncommittedFilesAtPackaging": int(dirty),
  "region": "ap-south-1",
  "approvedDemoCost": "under USD 1 expected",
  "apiBaseBakedIntoFrontend": api_base or None,
  "services": ["Amplify Hosting", "API Gateway HTTP API", "Lambda nodejs20.x",
               "DynamoDB PAY_PER_REQUEST", "Bedrock Nova Micro", "EventBridge Scheduler"],
  "entryPoints": {"frontend": "frontend/index.html", "lambda": "lambda/src/lambda.js",
                  "template": "backend-template.yaml", "deploy": "deploy-cloudshell.sh"},
  "awsResourcesCreatedByPackaging": False,
}
open(path, "w").write(json.dumps(manifest, indent=2) + "\n")
PY

(cd "$OUT_DIR/frontend" && zip -qr ../amplify-frontend.zip .)
(cd "$OUT_DIR/lambda" && zip -qr ../lambda.zip .)

node scripts/verify-deploy-package.mjs "$OUT_DIR" | tee "$OUT_DIR/VERIFICATION.md"
printf '\nTest summary: %s\n' "${TEST_SUMMARY:-tests skipped by SKIP_TESTS=1}" >> "$OUT_DIR/VERIFICATION.md"

# Source zip last, excluding itself; checksums cover the final artefacts.
(cd "$OUT_DIR" && zip -qr muhurat-overflow-aws-source.zip . -x muhurat-overflow-aws-source.zip SHA256SUMS.txt)
(cd "$OUT_DIR" && sha256sum amplify-frontend.zip lambda.zip muhurat-overflow-aws-source.zip backend-template.yaml deploy-cloudshell.sh > SHA256SUMS.txt)

echo "Deploy package ready: $OUT_DIR"
ls -lh "$OUT_DIR"/*.zip "$OUT_DIR"/README-DEPLOY.md "$OUT_DIR"/VERIFICATION.md
