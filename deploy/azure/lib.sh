# Shared helpers for the Azure deployment scripts (sourced, not run).
# shellcheck shell=bash

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
STATE_FILE="$HERE/.state.env"   # outputs of earlier steps (app ids, FQDNs); git-ignored

load_config() {
  local config="${CONFIG:-$HERE/config.env}"
  [[ -f "$config" ]] || { echo "Missing $config (copy config.example.env)" >&2; exit 1; }
  set -a
  # shellcheck disable=SC1090
  source "$config"
  # shellcheck disable=SC1090
  [[ -f "$STATE_FILE" ]] && source "$STATE_FILE"
  set +a
  resolve_tag
  if [[ "${DRY_RUN:-0}" != 1 ]]; then
    az account set --subscription "$SUBSCRIPTION_ID"
  fi
}

# The image tag names exactly the code an image was built from (docs/deploy-azure.md, "Image tags").
# Default: the 12-character commit hash, and only from a clean working tree, because `az acr build`
# uploads the working tree as it is, so uncommitted changes would be deployed under a commit that
# does not contain them.  Without git history (an installation from a ZIP archive), or to deploy
# an image already in the registry, set TAG explicitly.
resolve_tag() {
  if [[ -n "${TAG:-}" ]]; then export TAG; return; fi
  if ! git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "No git history in $REPO (installed from a ZIP archive?).  Set the image tag explicitly," >&2
    echo "for example: TAG=v1-\$(date +%Y%m%d%H%M) ./deploy.sh all" >&2
    exit 1
  fi
  if [[ -n "$(git -C "$REPO" status --porcelain --untracked-files=no)" ]]; then
    echo "The working tree has uncommitted changes, so the images would not match commit" >&2
    echo "$(git -C "$REPO" rev-parse --short=12 HEAD).  Commit or stash them, or set TAG explicitly." >&2
    exit 1
  fi
  TAG="$(git -C "$REPO" rev-parse --short=12 HEAD)"
  export TAG
}

# Record a value for later steps (and for verify.sh, rollback.sh and destroy.sh).
save_state() {
  local key="$1" value="$2"
  touch "$STATE_FILE"
  grep -v "^${key}=" "$STATE_FILE" > "$STATE_FILE.tmp" || true
  printf '%s=%q\n' "$key" "$value" >> "$STATE_FILE.tmp"
  mv "$STATE_FILE.tmp" "$STATE_FILE"
  export "$key=$value"
}

log() { printf '\n== %s\n' "$*"; }

# Run a command that changes something.  DRY_RUN=1 prints it instead.
run() {
  if [[ "${DRY_RUN:-0}" == 1 ]]; then
    printf '  + %s\n' "$*"
  else
    "$@"
  fi
}

# Run a command whose output is needed (an id, a FQDN).  DRY_RUN=1 prints it and returns a
# placeholder, so the whole flow can be exercised without a subscription.
capture() {
  if [[ "${DRY_RUN:-0}" == 1 ]]; then
    printf '  + %s\n' "$*" >&2
    printf 'dry-run-%s' "$(printf '%s' "$*" | cksum | cut -d' ' -f1)"
  else
    "$@"
  fi
}

# Render a template, replacing ${NAME} with the environment's value; an unset name is an error.
render() {
  python3 - "$1" <<'PY'
import os, re, sys
text = open(sys.argv[1]).read()
missing = sorted({m for m in re.findall(r"\$\{(\w+)\}", text) if m not in os.environ})
if missing:
    sys.exit(f"{sys.argv[1]}: no value for {', '.join(missing)}")
sys.stdout.write(re.sub(r"\$\{(\w+)\}", lambda m: os.environ[m.group(1)], text))
PY
}

# Create a container app from a YAML template, or update it if it exists.
apply_app() {
  local name="$1" template="$2" rendered
  rendered="$(mktemp)"
  render "$HERE/templates/$template" > "$rendered"
  if [[ "${DRY_RUN:-0}" == 1 ]]; then
    printf '  + az containerapp create-or-update -n %s --yaml (rendered %s)\n' "$name" "$template"
    rm -f "$rendered"
    return
  fi
  if az containerapp show -g "$RG" -n "$name" --query name -o tsv >/dev/null 2>&1; then
    az containerapp update -g "$RG" -n "$name" --yaml "$rendered" --output none
  else
    az containerapp create -g "$RG" -n "$name" --yaml "$rendered" --output none
  fi
  rm -f "$rendered"
}
