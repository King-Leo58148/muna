#!/usr/bin/env bash
# One-shot free deployment: Turso database + Vercel hosting + hosted AI question generation.
#
# Before running, log in once (each opens your browser; sign in with GitHub, no card needed):
#   ~/.turso/turso auth signup      (or: turso auth login)
#   npx vercel login
# Free AI keys (one is enough, more = automatic failover when one hits its free limit):
#   GROQ_API_KEY        https://console.groq.com/keys          (recommended)
#   CEREBRAS_API_KEY    https://cloud.cerebras.ai
#   GEMINI_API_KEY      https://aistudio.google.com/apikey
#   OPENROUTER_API_KEY  https://openrouter.ai/keys
#   MISTRAL_API_KEY     https://console.mistral.ai/api-keys
#   GITHUB_MODELS_TOKEN (or just be logged in with `gh auth login`)
#
# Then:  GROQ_API_KEY=gsk_... CEREBRAS_API_KEY=csk-... bash scripts/deploy-vercel.sh
# Free email (verification links + mentees' marks), e.g. Gmail with an App Password (~500 emails/day):
#   SMTP_URL='smtps://you%40gmail.com:APP_PASSWORD@smtp.gmail.com:465' SMTP_FROM='Muna <you@gmail.com>'
# or Brevo's free plan (300/day): SMTP_URL='smtp://LOGIN:SMTP_KEY@smtp-relay.brevo.com:587'
# Safe to re-run: it reuses the database and secrets and just redeploys.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT="${VERCEL_PROJECT:-muna}"
DB="${TURSO_DB:-muna}"
SECRETS_FILE=".vercel/muna-secrets.env"   # .vercel/ is git-ignored; keeps secrets stable across re-runs

TURSO="$(command -v turso || echo "$HOME/.turso/turso")"
VERCEL=(npx --yes vercel@latest)

die() { echo "✗ $*" >&2; exit 1; }
step() { echo; echo "▸ $*"; }

# Retry a command a few times: on a flaky connection one timed-out request should not stop the deploy.
retry() { local n; for n in 1 2 3 4 5; do "$@" && return 0; echo "  (network hiccup, retrying $n/5…)" >&2; sleep 5; done; return 1; }

[ -x "$TURSO" ] || die "Turso CLI missing. Install: curl -sSfL https://get.tur.so/install.sh | bash"
retry "$TURSO" auth whoami >/dev/null 2>&1 || die "Not logged in to Turso. Run: $TURSO auth signup   (or auth login)"
retry "${VERCEL[@]}" whoami >/dev/null 2>&1 || die "Not logged in to Vercel. Run: npx vercel login"

mkdir -p .vercel
# Values saved by an earlier run fill in anything not passed now; keys passed on the command line win.
AI_KEYS=(GROQ_API_KEY CEREBRAS_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY MISTRAL_API_KEY GITHUB_MODELS_TOKEN)
MAIL_KEYS=(SMTP_URL SMTP_FROM GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET)
if [ -f "$SECRETS_FILE" ]; then
  while IFS='=' read -r k v; do
    if [ -n "$k" ] && [ -z "${!k:-}" ]; then printf -v "$k" '%s' "${v//\'/}"; fi
  done < "$SECRETS_FILE"
fi

step "Turso database '$DB'"
if ! retry "$TURSO" db show "$DB" >/dev/null 2>&1; then
  retry "$TURSO" db create "$DB" --wait
fi
TURSO_DATABASE_URL="$(retry "$TURSO" db show "$DB" --url)"
TURSO_AUTH_TOKEN="${TURSO_AUTH_TOKEN:-$(retry "$TURSO" db tokens create "$DB")}"
echo "  $TURSO_DATABASE_URL"

SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
SETUP_CODE="${SETUP_CODE:-$(openssl rand -hex 8)}"

for k in "${AI_KEYS[@]}" "${MAIL_KEYS[@]}"; do printf -v "$k" '%s' "${!k:-}"; done
if [ -z "$GITHUB_MODELS_TOKEN" ] && command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  # Fallback: GitHub Models accepts your GitHub CLI login token (lower daily limits than Groq).
  GITHUB_MODELS_TOKEN="$(gh auth token)"
  echo "  Adding your GitHub login as a GitHub Models fallback."
fi

umask 077
cat > "$SECRETS_FILE" <<EOF
SESSION_SECRET='$SESSION_SECRET'
SETUP_CODE='$SETUP_CODE'
TURSO_AUTH_TOKEN='$TURSO_AUTH_TOKEN'
EOF
for k in "${AI_KEYS[@]}" "${MAIL_KEYS[@]}"; do printf "%s='%s'\n" "$k" "${!k}" >> "$SECRETS_FILE"; done

step "Vercel project '$PROJECT'"
[ -f .vercel/project.json ] || retry "${VERCEL[@]}" link --yes --project "$PROJECT"

set_env() { # name value
  [ -n "$2" ] || return 0
  retry sh -c 'n=$1; v=$2; shift 2; printf "%s" "$v" | "$@" env add "$n" --environment production --force --sensitive >/dev/null' _ "$1" "$2" "${VERCEL[@]}"
  echo "  set $1"
}
set_env SESSION_SECRET "$SESSION_SECRET"
set_env SETUP_CODE "$SETUP_CODE"
set_env TURSO_DATABASE_URL "$TURSO_DATABASE_URL"
set_env TURSO_AUTH_TOKEN "$TURSO_AUTH_TOKEN"
ANY_AI_KEY=""
for k in "${AI_KEYS[@]}"; do set_env "$k" "${!k}"; ANY_AI_KEY+="${!k}"; done
for k in "${MAIL_KEYS[@]}"; do set_env "$k" "${!k}"; done
[ -n "$SMTP_URL" ] || echo "  ! No SMTP_URL: verification links show on screen and 'Email marks' stays off."
[ -n "$ANY_AI_KEY" ] || echo "  ! No AI key set: AI question generation stays off until you add GROQ_API_KEY."

step "Deploying to production"
URL="$(retry "${VERCEL[@]}" deploy --prod --yes 2>&1 | grep -Eo 'https://[a-z0-9.-]+\.vercel\.app' | tail -n1)"

step "Health check"
retry curl -fsS "$URL/api/health" && echo

cat <<EOF

✓ Live at: $URL
  Create the first admin: $URL/#/dashboard
  Setup code: $SETUP_CODE   (also saved in $SECRETS_FILE)
EOF
