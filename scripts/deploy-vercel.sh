#!/usr/bin/env bash
# One-shot free deployment: Turso database + Vercel hosting + hosted AI question generation.
#
# Before running, log in once (each opens your browser; sign in with GitHub, no card needed):
#   ~/.turso/turso auth signup      (or: turso auth login)
#   npx vercel login
# Free AI key (pick one, Groq recommended):  https://console.groq.com/keys
#
# Then:  GROQ_API_KEY=gsk_... bash scripts/deploy-vercel.sh
# Also accepted instead of Groq: GEMINI_API_KEY=... or GITHUB_MODELS_TOKEN=...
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

[ -x "$TURSO" ] || die "Turso CLI missing. Install: curl -sSfL https://get.tur.so/install.sh | bash"
"$TURSO" auth whoami >/dev/null 2>&1 || die "Not logged in to Turso. Run: $TURSO auth signup   (or auth login)"
"${VERCEL[@]}" whoami >/dev/null 2>&1 || die "Not logged in to Vercel. Run: npx vercel login"

mkdir -p .vercel
# shellcheck disable=SC1090
[ -f "$SECRETS_FILE" ] && . "$SECRETS_FILE"

step "Turso database '$DB'"
if ! "$TURSO" db show "$DB" >/dev/null 2>&1; then
  "$TURSO" db create "$DB" --wait
fi
TURSO_DATABASE_URL="$("$TURSO" db show "$DB" --url)"
TURSO_AUTH_TOKEN="${TURSO_AUTH_TOKEN:-$("$TURSO" db tokens create "$DB")}"
echo "  $TURSO_DATABASE_URL"

SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
SETUP_CODE="${SETUP_CODE:-$(openssl rand -hex 8)}"

# Remember the AI key from a previous run if none is passed now.
GROQ_API_KEY="${GROQ_API_KEY:-}"; GEMINI_API_KEY="${GEMINI_API_KEY:-}"; GITHUB_MODELS_TOKEN="${GITHUB_MODELS_TOKEN:-}"
if [ -z "$GROQ_API_KEY$GEMINI_API_KEY$GITHUB_MODELS_TOKEN" ] && command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  # Fallback: GitHub Models accepts your GitHub CLI login token (lower daily limits than Groq).
  GITHUB_MODELS_TOKEN="$(gh auth token)"
  echo "  No AI key given; using your GitHub login for GitHub Models."
fi

umask 077
cat > "$SECRETS_FILE" <<EOF
SESSION_SECRET='$SESSION_SECRET'
SETUP_CODE='$SETUP_CODE'
TURSO_AUTH_TOKEN='$TURSO_AUTH_TOKEN'
GROQ_API_KEY='$GROQ_API_KEY'
GEMINI_API_KEY='$GEMINI_API_KEY'
GITHUB_MODELS_TOKEN='$GITHUB_MODELS_TOKEN'
EOF

step "Vercel project '$PROJECT'"
[ -f .vercel/project.json ] || "${VERCEL[@]}" link --yes --project "$PROJECT"

set_env() { # name value
  [ -n "$2" ] || return 0
  "${VERCEL[@]}" env rm "$1" production --yes >/dev/null 2>&1 || true
  printf '%s' "$2" | "${VERCEL[@]}" env add "$1" production >/dev/null
  echo "  set $1"
}
set_env SESSION_SECRET "$SESSION_SECRET"
set_env SETUP_CODE "$SETUP_CODE"
set_env TURSO_DATABASE_URL "$TURSO_DATABASE_URL"
set_env TURSO_AUTH_TOKEN "$TURSO_AUTH_TOKEN"
set_env GROQ_API_KEY "$GROQ_API_KEY"
set_env GEMINI_API_KEY "$GEMINI_API_KEY"
set_env GITHUB_MODELS_TOKEN "$GITHUB_MODELS_TOKEN"
[ -n "$GROQ_API_KEY$GEMINI_API_KEY$GITHUB_MODELS_TOKEN" ] || echo "  ! No AI key set: AI question generation stays off until you add GROQ_API_KEY."

step "Deploying to production"
URL="$("${VERCEL[@]}" deploy --prod --yes | tail -n1)"

step "Health check"
curl -fsS "$URL/api/health" && echo

cat <<EOF

✓ Live at: $URL
  Create the first admin: $URL/#/dashboard
  Setup code: $SETUP_CODE   (also saved in $SECRETS_FILE)
EOF
