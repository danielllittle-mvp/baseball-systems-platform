#!/usr/bin/env bash
# Verify a deployment.  See docs/deploy-azure.md, "Verify".
#
#   ./verify.sh                       infrastructure, revisions, and that sign-in is enforced
#   SESSION_COOKIE='AppServiceAuthSession=...' ./verify.sh
#                                     also an authenticated request through the public hostname
#                                     (copy the cookie from the browser after signing in)
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
load_config
[[ -n "${DEPLOYED_TAG:-}" ]] || { echo "No deployment recorded in .state.env: run ./deploy.sh all first." >&2; exit 1; }
failures=0
check() {  # description, command that must succeed
  if eval "$2" >/dev/null 2>&1; then echo "PASS  $1"; else echo "FAIL  $1"; failures=$((failures + 1)); fi
}
value() { az containerapp show -g "$RG" -n "$1" --query "$2" -o tsv; }

for app in baseball-api baseball-web; do
  check "$app provisioned and running" \
    "[[ \$(value $app properties.provisioningState) == Succeeded && \$(value $app properties.runningStatus) == Running ]]"
  check "$app runs image tag $DEPLOYED_TAG" "value $app 'properties.template.containers[0].image' | grep -q ':$DEPLOYED_TAG\$'"
  check "$app latest revision is healthy" \
    "[[ \$(az containerapp revision show -g $RG -n $app --revision \$(value $app properties.latestRevisionName) --query properties.healthState -o tsv) == Healthy ]]"
done
check "API ingress is internal only" "[[ \$(value baseball-api properties.configuration.ingress.external) == false ]]"
check "web app sends API calls to the API app" \
  "value baseball-web \"properties.template.containers[0].env[?name=='API_UPSTREAM'].value | [0]\" | grep -qx 'http://baseball-api'"
check "sign-in is required on the web app" \
  "[[ \$(az containerapp auth show -g $RG -n baseball-web --query globalValidation.unauthenticatedClientAction -o tsv) == RedirectToLoginPage ]]"

# Without a session, the public hostname redirects to sign-in and never reaches the API.
code="$(curl -s -o /dev/null -w '%{http_code}' "https://$WEB_FQDN/api/config")"
check "unauthenticated /api/config is redirected to sign-in (HTTP $code)" "[[ $code == 302 || $code == 401 ]]"

if [[ -n "${SESSION_COOKIE:-}" ]]; then
  body="$(mktemp)"; headers="$(mktemp)"
  code="$(curl -s -D "$headers" -o "$body" -w '%{http_code}' -H "Cookie: $SESSION_COOKIE" "https://$WEB_FQDN/api/config")"
  check "authenticated /api/config through the public hostname returns 200 (HTTP $code)" "[[ $code == 200 ]]"
  # /api/config returns {"user": {"name": ..., "roles": [...]}, "release": ...}.
  check "the API identified the user and their roles" "python3 -c 'import json; u=json.load(open(\"$body\"))[\"user\"]; assert u[\"name\"] and u[\"roles\"]'"
  check "the response names the live GOLD release" "grep -qi '^x-gold-release: [0-9]' '$headers'"
  echo "      $(python3 -c "import json; c=json.load(open('$body')); u=c['user']; print('user:', u['name'], '| roles:', ', '.join(u['roles']), '| release:', c.get('release'))" 2>/dev/null || true)"
  rm -f "$body" "$headers"
else
  echo "SKIP  authenticated request (set SESSION_COOKIE; see docs/deploy-azure.md)"
fi
echo
if [[ $failures -ne 0 ]]; then echo "$failures check(s) failed."; exit 1; fi
echo "All checks passed."
