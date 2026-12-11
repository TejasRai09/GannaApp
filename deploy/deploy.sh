#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# GannaApp — deploy / redeploy.
# Run from anywhere on the Lightsail instance:  bash ~/GannaApp/deploy/deploy.sh
# Pulls latest code, installs deps, builds frontend + backend, restarts service.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
echo "==> Deploying from ${ROOT}"

if [ ! -f .env ]; then
  echo "!! .env not found. Run:  cp .env.example .env  && nano .env"
  exit 1
fi

# JWT_SECRET must be real in production — the app refuses to log anyone in without it.
if ! grep -qE '^JWT_SECRET=.+' .env; then
  echo "!! JWT_SECRET is empty in .env. Generate one:  openssl rand -base64 48"
  exit 1
fi

echo "==> Pulling latest code"
git fetch origin
git merge --ff-only origin/main

# The pull above can rewrite THIS script. Bash has already read the old copy
# from disk, so any step added by the pull would be silently skipped — which is
# exactly how a release once went out with its schema migration never applied.
# Re-exec once, under a guard, so the rest of the deploy always runs the version
# that was just pulled.
if [ "${DEPLOY_REEXEC:-}" != "1" ]; then
  echo "==> Re-running with the freshly pulled script"
  DEPLOY_REEXEC=1 exec bash "${ROOT}/deploy/deploy.sh" "$@"
fi

# Build and test in an isolated directory while the current release is served.
RELEASES="${GANNA_RELEASES_DIR:-$HOME/ganna-releases}"
mkdir -p "$RELEASES"
STAGE=$(mktemp -d "$RELEASES/$(git rev-parse --short HEAD).XXXXXX")
git archive HEAD src frontend package.json package-lock.json tsconfig.json _replay/decision_safeguards.test.cjs | tar -x -C "$STAGE"
for env_file in frontend/.env frontend/.env.local frontend/.env.production frontend/.env.production.local; do
  if [ -f "$env_file" ]; then
    install -m 600 "$env_file" "$STAGE/$env_file"
  fi
done
echo "==> Building and testing $STAGE"
(
  cd "$STAGE"
  npm ci --include=dev
  npm run build
  cd frontend
  npm ci --include=dev
  npm run build
  cd ..
  node --test _replay/decision_safeguards.test.cjs
)
test -s "$STAGE/dist/server.js"
test -s "$STAGE/frontend/dist/index.html"

# Schema migrations. Every file in deploy/migrations must be safe to re-run
# (CREATE TABLE IF NOT EXISTS, column-exists guards, UPDATE ... WHERE col IS
# NULL), so the whole directory is simply applied in order on every deploy.
# That keeps a tracking table out of the picture, which is the right trade for
# an app this size — but it does mean a non-idempotent migration would be
# re-applied, so new ones must keep that property.
if compgen -G "deploy/migrations/*.sql" > /dev/null; then
  echo "==> Applying schema migrations"
  # Sourced inside a SUBSHELL on purpose. `set -a` exports everything in .env,
  # including NODE_ENV=production — which makes the `npm ci` below skip
  # devDependencies, so TypeScript disappears and the build dies on `npx tsc`.
  # A subshell also keeps the database password out of the rest of the deploy.
  (
    # shellcheck disable=SC1091
    set -a; . ./.env; set +a
    for f in $(ls deploy/migrations/*.sql | sort); do
      echo "    - $(basename "$f")"
      mysql --host="${DB_HOST}" --port="${DB_PORT:-3306}" \
            --user="${DB_USER}" --password="${DB_PASSWORD}" \
            "${DB_NAME}" < "$f"
    done
  )
fi

# Preserve the old bundle and frontend as a rollback target on first use.
if [ ! -L "$ROOT/dist" ] && [ -d "$ROOT/dist" ]; then
  LEGACY=$(mktemp -d "$RELEASES/legacy.XXXXXX")
  ln -s "$ROOT/node_modules" "$LEGACY/node_modules"
  ln -s "$ROOT/frontend" "$LEGACY/frontend"
  mv "$ROOT/dist" "$LEGACY/dist"
  ln -s "$LEGACY/dist" "$ROOT/dist"
fi
PREVIOUS=$(readlink -f "$ROOT/dist" || true)

activate() {
  local link="$ROOT/.ganna-dist-$$"
  ln -s "$1" "$link"
  mv -Tf "$link" "$ROOT/dist"
}

check_release() {
  curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:4000/api/health &&
    curl -fsS http://127.0.0.1:4000/api/db-test &&
    (curl -fsS http://127.0.0.1:4000/ | cmp -s - "$STAGE/frontend/dist/index.html")
}

echo "==> Activating release"
activate "$STAGE/dist"
if sudo systemctl restart gannaapp && check_release; then
  echo "Deploy OK. Active release $STAGE"
else
  echo "Release check failed. Restoring previous build." >&2
  if [ -n "$PREVIOUS" ] && [ -s "$PREVIOUS/server.js" ]; then
    activate "$PREVIOUS"
    sudo systemctl restart gannaapp
    curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:4000/api/health
  fi
  exit 1
fi
