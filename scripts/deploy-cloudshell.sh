#!/usr/bin/env bash
# Muhurat Overflow demo deploy for AWS CloudShell.
# This creates real AWS resources. Akshat approved an under-$1 demo deploy;
# the guard below prevents accidental execution from a copied command.
set -euo pipefail

if [[ "${CONFIRM_UNDER_1:-}" != "YES" ]]; then
  echo "STOP: set CONFIRM_UNDER_1=YES only after confirming the under-\$1 demo cost."
  exit 2
fi

REGION="${AWS_REGION:-ap-south-1}"
STACK_NAME="${STACK_NAME:-muhurat-overflow-demo}"
AMPLIFY_APP_NAME="${AMPLIFY_APP_NAME:-muhurat-overflow-demo}"
BRANCH_NAME="${BRANCH_NAME:-main}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

command -v aws >/dev/null || { echo "AWS CLI not found"; exit 1; }
command -v sam >/dev/null || { echo "AWS SAM CLI not found"; exit 1; }
command -v python3 >/dev/null || { echo "python3 not found"; exit 1; }
command -v zip >/dev/null || { echo "zip not found"; exit 1; }
command -v curl >/dev/null || { echo "curl not found"; exit 1; }

echo "AWS identity (account ID is not printed):"
aws sts get-caller-identity --region "$REGION" --query Arn --output text
echo "Region: $REGION"
echo "Stack:  $STACK_NAME"
echo "Cost guard: demo only, expected under \$1; delete the stack/app after judging if not needed."

sam deploy \
  --template-file backend-template.yaml \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --no-confirm-changeset \
  --no-fail-on-empty-changeset

API_URL="$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text)"
if [[ -z "$API_URL" || "$API_URL" == "None" ]]; then
  echo "Could not read ApiUrl output"; exit 1
fi
echo "API URL: $API_URL"
curl -fsS "$API_URL/healthz" >/dev/null
echo "API health check passed."

# Bake the real API Gateway URL into the static frontend, then re-zip it.
cat > frontend/config.js <<EOF
window.MUHURAT_API_BASE = "$API_URL";
EOF
rm -f amplify-frontend.zip
(cd frontend && zip -qr ../amplify-frontend.zip .)

APP_ID="${AMPLIFY_APP_ID:-}"
if [[ -z "$APP_ID" ]]; then
  APP_ID="$(aws amplify list-apps --region "$REGION" \
    --query "apps[?name=='$AMPLIFY_APP_NAME'].appId | [0]" --output text)"
fi
if [[ -z "$APP_ID" || "$APP_ID" == "None" ]]; then
  APP_ID="$(aws amplify create-app --region "$REGION" \
    --name "$AMPLIFY_APP_NAME" --platform WEB \
    --query 'app.appId' --output text)"
fi

if ! aws amplify get-branch --region "$REGION" --app-id "$APP_ID" \
      --branch-name "$BRANCH_NAME" >/dev/null 2>&1; then
  aws amplify create-branch --region "$REGION" --app-id "$APP_ID" \
    --branch-name "$BRANCH_NAME" --stage PRODUCTION >/dev/null
fi

DEPLOY_JSON="$(aws amplify create-deployment --region "$REGION" \
  --app-id "$APP_ID" --branch-name "$BRANCH_NAME" --output json)"
read -r JOB_ID UPLOAD_URL < <(python3 -c \
  'import json,sys; d=json.load(sys.stdin); print(d["jobSummary"]["jobId"], d["zipUploadUrl"])' \
  <<<"$DEPLOY_JSON")
curl -fsS -T amplify-frontend.zip "$UPLOAD_URL" >/dev/null
aws amplify start-deployment --region "$REGION" --app-id "$APP_ID" \
  --branch-name "$BRANCH_NAME" --job-id "$JOB_ID" >/dev/null

DEFAULT_DOMAIN="$(aws amplify get-app --region "$REGION" --app-id "$APP_ID" \
  --query 'app.defaultDomain' --output text)"
FRONTEND_URL="https://${BRANCH_NAME}.${DEFAULT_DOMAIN}"
echo "Amplify deployment started: job $JOB_ID"
echo "Frontend URL (wait for Amplify job to succeed): $FRONTEND_URL"
echo "Verify: open the frontend, confirm 4/6, add Salon C 2 @16:00, confirm 6/6 + split."
echo "Cleanup later: delete Amplify app $APP_ID and CloudFormation stack $STACK_NAME in $REGION."
