#!/bin/bash
# Starts the fake services and a fresh server on :3930, then runs a test: bash tools/run.sh [tools/api-test.js | tools/ui-test.py]
cd "$(dirname "$0")/.."; pkill -f "tools/mocks.js 4801" 2>/dev/null; fuser -k 3930/tcp 2>/dev/null; sleep .4
node tools/mocks.js 4801 >/tmp/bs-mocks.log 2>&1 &
rm -rf /tmp/bsdata; DATA_DIR=/tmp/bsdata PORT=3930 TEST_MODE=1 SWEEP_EVERY_MS=99999999 MINIMAX_API_KEY=k MINIMAX_BASE_URL=http://localhost:4801 STRIPE_SECRET_KEY=sk_platform STRIPE_API=http://localhost:4801/v1/ RESEND_API_KEY=r RESEND_API=http://localhost:4801/emails ADMIN_EMAILS=admin@t.uk \
  GOOGLE_CLIENT_ID=gid GOOGLE_CLIENT_SECRET=gs GOOGLE_AUTH=http://localhost:4801/g/auth GOOGLE_TOKEN=http://localhost:4801/g/token GOOGLE_USERINFO=http://localhost:4801/g/userinfo node server.js >/tmp/bs-server.log 2>&1 &
sleep 1.2; T=${1:-tools/api-test.js}; if [[ $T == *.py ]]; then python3 $T ${@:2}; else node $T; fi; S=$?; grep -iE "error|failed" /tmp/bs-server.log | head -5; pkill -f "tools/mocks.js 4801"; fuser -k 3930/tcp 2>/dev/null; exit $S
