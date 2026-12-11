#!/usr/bin/env bash
# One-time GitHub Pages setup for the Quasoria Launcher. Safe to re-run.
#
#   1. turns on GitHub Pages (deployed by Actions) for the launcher repo
#   2. creates the qb-1 … qb-N repos listed in data/shards.js (if missing), each holding only
#      a small workflow that deploys its share of the builds from the launcher repo
#   3. turns on Pages for each and starts every deploy
#
# Needs: gh (logged in as the repo owner, with the `repo` and `workflow` scopes) and node.
# The workflows (.github/workflows/) must already be on the branch given by REF
# (default: main), so merge it first.
#
#   scripts/setup-pages.sh                                # owner/repo taken from `git remote origin`
#   SOURCE=me/QuasoriaLauncher REF=main scripts/setup-pages.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# default: the GitHub repo this checkout was cloned from (e.g. MilkdromedaStudios/QuasoriaLauncher)
SOURCE=${SOURCE:-$(git remote get-url origin 2>/dev/null | sed -nE 's#^.*github\.com[:/]([^/]+/[^/]+)/?$#\1#p' | sed 's#\.git$##')}
if [[ "$SOURCE" != */* ]]; then
  echo "error: couldn't work out the GitHub repo from git remote origin; run SOURCE=<owner>/<repo> $0" >&2
  exit 1
fi
REF=${REF:-main}
OWNER=${SOURCE%%/*}
HOST="$(echo "$OWNER" | tr '[:upper:]' '[:lower:]').github.io"

say() { printf '\033[1;35m▸\033[0m %s\n' "$*"; }

if ! gh api "repos/$SOURCE/contents/.github/workflows/deploy.yml?ref=$REF" >/dev/null 2>&1; then
  echo "error: .github/workflows/deploy.yml is not on $SOURCE@$REF yet. Merge it first (or set REF=<branch>)." >&2
  exit 1
fi

enable_pages() {
  if gh api "repos/$1/pages" >/dev/null 2>&1; then
    gh api -X PUT "repos/$1/pages" -f build_type=workflow >/dev/null
  else
    gh api -X POST "repos/$1/pages" -f build_type=workflow >/dev/null
  fi
}

# create or update one file through the API (works on empty repos, no clone needed)
put_file() { # repo path message localfile
  local sha
  sha=$(gh api "repos/$1/contents/$2" --jq .sha 2>/dev/null || true)
  if [ -n "$sha" ] && [ "$(gh api "repos/$1/contents/$2" --jq .content | tr -d '\n' | base64 -d)" = "$(cat "$4")" ]; then
    return 0 # unchanged
  fi
  gh api -X PUT "repos/$1/contents/$2" -f message="$3" -f content="$(base64 -w0 < "$4")" ${sha:+-f sha="$sha"} >/dev/null
}

run_workflow() { # repo workflow [ref]
  for _ in 1 2 3 4 5 6; do
    if gh workflow run "$2" -R "$1" ${3:+--ref "$3"} >/dev/null 2>&1; then return 0; fi
    sleep 5 # a just-pushed workflow can take a few seconds to register
  done
  echo "warning: couldn't start $2 in $1. Run it from the repo's Actions tab." >&2
}

say "Launcher: $SOURCE"
enable_pages "$SOURCE"

SITES=$(node -e 'const w={};new Function("window",require("fs").readFileSync("data/shards.js","utf8"))(w);console.log(w.QUASORIA_SHARDS.sites.filter(Boolean).join(" "))')
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for site in $SITES; do
  n=${site##*-}
  repo="$OWNER/$site"
  say "Shard $n: $repo"
  if ! gh repo view "$repo" >/dev/null 2>&1; then
    gh repo create "$repo" --public \
      --description "Game builds for the Quasoria Launcher (part $n). Served at https://$HOST/$site/" >/dev/null
  fi

  sed -e "s|__SHARD__|$n|g" -e "s|__SOURCE__|$SOURCE|g" -e "s|__REF__|$REF|g" \
      -e "s|__CRON__|$((n * 11 % 60)) 4 * * $((n % 7))|g" deploy/shard-workflow.yml > "$tmp/deploy.yml"
  cat > "$tmp/README.md" <<EOF
# $site

Part $n of the [Quasoria Launcher](https://github.com/$SOURCE)'s game builds, served at
https://$HOST/$site/ so that the launcher (https://$HOST/${SOURCE#*/}/) can load them from
the same origin.

This repo stores no builds. Its workflow checks out its share of \`builds/\` from
[$SOURCE](https://github.com/$SOURCE) and deploys it to GitHub Pages
(see \`data/shards.js\` and \`.github/workflows/pages.yml\` there).
EOF
  put_file "$repo" ".github/workflows/deploy.yml" "Deploy Quasoria builds (part $n) to GitHub Pages" "$tmp/deploy.yml"
  put_file "$repo" "README.md" "Describe this repo" "$tmp/README.md"
  enable_pages "$repo"
  run_workflow "$repo" deploy.yml
done

say "Deploying the launcher"
run_workflow "$SOURCE" deploy.yml "$REF"

cat <<EOF

Done. Deploys are running now (watch them in each repo's Actions tab):
  launcher  https://$HOST/${SOURCE#*/}/
$(for s in $SITES; do echo "  builds    https://$HOST/$s/"; done)

Optional: to make shard sites redeploy automatically whenever the launcher deploys, add a
repo secret SHARDS_TOKEN to $SOURCE: a fine-grained token with "Actions: read and write"
on the ${SITES// /, } repos. Without it they refresh weekly on their own.
EOF
