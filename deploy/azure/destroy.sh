#!/usr/bin/env bash
# Remove the deployment: the resource group and everything in it, the soft-deleted Key Vault,
# and the two Entra app registrations.  See docs/deploy-azure.md, "Remove the environment".
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
load_config

echo "This permanently deletes resource group $RG, Key Vault $KEY_VAULT_NAME (purged),"
echo "and the app registrations ${API_APP_NAME} and ${WEB_APP_NAME}."
read -rp "Type the resource group name to confirm: " answer
[[ "$answer" == "$RG" ]] || { echo "Not confirmed; nothing deleted."; exit 1; }

run az group delete -n "$RG" --yes
# An RBAC vault is soft-deleted with its group; purge it so the name can be reused.
run az keyvault purge -n "$KEY_VAULT_NAME" -l "$LOCATION" || true
for id in "${WEB_APP_ID:-}" "${API_APP_ID:-}"; do
  [[ -n "$id" ]] && run az ad app delete --id "$id"
done
rm -f "$STATE_FILE"
cat <<'MSG'
Removed.  Outside Azure, remove what this deployment was granted:
  - Snowflake: the network policy entry for the environment's egress IP, and the service
    users' keys if they are no longer needed (docs/snowflake-operations.md).
  - The legacy SQL Server firewall or VPN rule for the egress IP, if one was added.
MSG
