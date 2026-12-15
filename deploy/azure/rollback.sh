#!/usr/bin/env bash
# Roll the API and web apps back to an earlier image.  See docs/deploy-azure.md, "Roll back".
#
#   ./rollback.sh               list the revisions (image tag, created, active, health)
#   ./rollback.sh <tag>         redeploy both apps at <tag> (a commit hash already in the registry)
#
# This rolls back the application only.  Data releases are rolled back separately, with
# `python -m bbdp.pipelines rollback-gold` (docs/runbook.md).
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
load_config

if [[ $# -eq 0 ]]; then
  for app in baseball-api baseball-web; do
    echo "== $app (deployed tag: ${DEPLOYED_TAG:-unknown})"
    az containerapp revision list -g "$RG" -n "$app" --all -o table \
      --query "reverse(sort_by([].{revision:name, image:properties.template.containers[0].image, created:properties.createdTime, active:properties.active, health:properties.healthState}, &created))"
  done
  exit 0
fi

tag="$1"
for repo in baseball-ops-api baseball-ops-web; do
  az acr repository show-tags -n "$ACR_NAME" --repository "$repo" -o tsv | grep -qx "$tag" \
    || { echo "Image $repo:$tag is not in $ACR_NAME" >&2; exit 1; }
done
TAG="$tag"; export TAG
apply_app baseball-api api.yaml
apply_app baseball-web web.yaml
save_state DEPLOYED_TAG "$tag"
echo "Rolled back to $tag.  Verify with ./verify.sh"
