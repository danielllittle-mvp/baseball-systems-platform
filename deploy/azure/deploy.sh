#!/usr/bin/env bash
# Deploy the platform to Azure Container Apps.  See docs/deploy-azure.md.
#
#   ./deploy.sh all                 every step below, in order
#   ./deploy.sh <step> [<step>...]  infra | roles | secrets | images | environment | apps | entra | auth
#                                   | access | monitoring | airflow
#   DRY_RUN=1 ./deploy.sh all       print the commands instead of running them
#   TAG=<commit> ./deploy.sh apps   deploy a specific image tag (default: the current commit)
#
# Steps are safe to re-run: each creates what is missing and updates what exists.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
load_config

step_infra() {
  log "Resource group, monitoring workspace, network, registry, identity, vault, storage"
  run az group create -n "$RG" -l "$LOCATION" --output none
  run az monitor log-analytics workspace create -g "$RG" -n "$ENVIRONMENT-logs" --retention-time 90 --output none
  save_state LOGS_WORKSPACE_ID "$(capture az monitor log-analytics workspace show -g "$RG" -n "$ENVIRONMENT-logs" --query customerId -o tsv)"
  save_state LOGS_RESOURCE_ID "$(capture az monitor log-analytics workspace show -g "$RG" -n "$ENVIRONMENT-logs" --query id -o tsv)"

  # The environment's subnet is delegated to Container Apps.  A NAT gateway gives all outbound
  # traffic one static public IP, which Snowflake's network policy (and the SQL Server firewall,
  # if it is reached over the internet) can allow.
  run az network vnet create -g "$RG" -n "$ENVIRONMENT-vnet" --address-prefixes "$VNET_CIDR" --output none
  run az network public-ip create -g "$RG" -n "$ENVIRONMENT-egress-ip" --sku Standard --allocation-method Static --output none
  run az network nat gateway create -g "$RG" -n "$ENVIRONMENT-nat" --public-ip-addresses "$ENVIRONMENT-egress-ip" --output none
  run az network vnet subnet create -g "$RG" --vnet-name "$ENVIRONMENT-vnet" -n aca \
    --address-prefixes "$ACA_SUBNET_CIDR" --delegations Microsoft.App/environments --nat-gateway "$ENVIRONMENT-nat" --output none
  save_state SUBNET_ID "$(capture az network vnet subnet show -g "$RG" --vnet-name "$ENVIRONMENT-vnet" -n aca --query id -o tsv)"
  save_state EGRESS_IP "$(capture az network public-ip show -g "$RG" -n "$ENVIRONMENT-egress-ip" --query ipAddress -o tsv)"

  run az acr create -g "$RG" -n "$ACR_NAME" --sku Basic --admin-enabled false --output none
  run az identity create -g "$RG" -n "$IDENTITY" --output none
  save_state IDENTITY_ID "$(capture az identity show -g "$RG" -n "$IDENTITY" --query id -o tsv)"
  save_state IDENTITY_PRINCIPAL_ID "$(capture az identity show -g "$RG" -n "$IDENTITY" --query principalId -o tsv)"
  run az keyvault create -g "$RG" -n "$KEY_VAULT_NAME" --enable-rbac-authorization true --output none
  save_state KEY_VAULT_URI "$(capture az keyvault show -n "$KEY_VAULT_NAME" --query properties.vaultUri -o tsv)"
  run az storage account create -g "$RG" -n "$STORAGE_ACCOUNT" --sku Standard_LRS --kind StorageV2 \
    --min-tls-version TLS1_2 --allow-blob-public-access false --output none
}

step_roles() {
  log "Role assignments"
  local acr_id kv_id me
  acr_id="$(capture az acr show -n "$ACR_NAME" --query id -o tsv)"
  kv_id="$(capture az keyvault show -n "$KEY_VAULT_NAME" --query id -o tsv)"
  me="$(capture az ad signed-in-user show --query id -o tsv)"
  # The apps' identity pulls images and reads secrets; nothing else.
  run az role assignment create --assignee-object-id "$IDENTITY_PRINCIPAL_ID" --assignee-principal-type ServicePrincipal \
    --role AcrPull --scope "$acr_id" --output none
  run az role assignment create --assignee-object-id "$IDENTITY_PRINCIPAL_ID" --assignee-principal-type ServicePrincipal \
    --role "Key Vault Secrets User" --scope "$kv_id" --output none
  # The person deploying writes the secrets (an RBAC vault grants nobody that by default).
  run az role assignment create --assignee-object-id "$me" --assignee-principal-type User \
    --role "Key Vault Secrets Officer" --scope "$kv_id" --output none
  echo "  Role assignments can take a few minutes to take effect."
}

step_secrets() {
  log "Secrets (Key Vault)"
  [[ -f "$SNOWFLAKE_APP_KEY_FILE" || "${DRY_RUN:-0}" == 1 ]] || { echo "Missing $SNOWFLAKE_APP_KEY_FILE" >&2; exit 1; }
  run az keyvault secret set --vault-name "$KEY_VAULT_NAME" -n snowflake-app-key --file "$SNOWFLAKE_APP_KEY_FILE" --output none
}

step_images() {
  log "Images, tagged $TAG (never latest)"
  run az acr build -r "$ACR_NAME" -t "baseball-ops-api:$TAG" "$REPO/app/api"
  run az acr build -r "$ACR_NAME" -t "baseball-ops-web:$TAG" "$REPO/app/web"
  if [[ "$DEPLOY_AIRFLOW" == true ]]; then
    run az acr build -r "$ACR_NAME" -t "baseball-airflow:$TAG" -f "$REPO/docker/airflow/Dockerfile" "$REPO"
  fi
}

step_environment() {
  log "Container Apps environment (workload profiles, in the subnet, logs to the workspace)"
  local key
  key="$(capture az monitor log-analytics workspace get-shared-keys -g "$RG" -n "$ENVIRONMENT-logs" --query primarySharedKey -o tsv)"
  run az containerapp env create -g "$RG" -n "$ENVIRONMENT" -l "$LOCATION" --enable-workload-profiles \
    --infrastructure-subnet-resource-id "$SUBNET_ID" \
    --logs-destination log-analytics --logs-workspace-id "$LOGS_WORKSPACE_ID" --logs-workspace-key "$key" --output none
  save_state ENVIRONMENT_ID "$(capture az containerapp env show -g "$RG" -n "$ENVIRONMENT" --query id -o tsv)"
}

step_apps() {
  log "API, then web (nginx resolves the API's name when it starts)"
  [[ -n "${API_APP_ID:-}" ]] || { echo "Run the entra step first (the API needs its client id)" >&2; exit 1; }
  # Deploy only images that exist: a tag with no image would leave the apps unable to start.
  if [[ "${DRY_RUN:-0}" != 1 ]]; then
    for repo in baseball-ops-api baseball-ops-web; do
      az acr repository show-tags -n "$ACR_NAME" --repository "$repo" -o tsv | grep -qx "$TAG" \
        || { echo "Image $repo:$TAG is not in $ACR_NAME.  Run the images step first (TAG=$TAG ./deploy.sh images)." >&2; exit 1; }
    done
  fi
  apply_app baseball-api api.yaml
  apply_app baseball-web web.yaml
  save_state WEB_FQDN "$(capture az containerapp show -g "$RG" -n baseball-web --query properties.configuration.ingress.fqdn -o tsv)"
  save_state DEPLOYED_TAG "$TAG"
  echo "  Web app: https://$WEB_FQDN"
}

step_entra() {
  log "Microsoft Entra ID: API registration (roles, scope, v2 tokens) and web registration (sign-in)"
  local ids
  if [[ -z "${API_APP_ID:-}" ]]; then
    save_state API_APP_ID "$(capture az ad app create --display-name "$API_APP_NAME" --sign-in-audience AzureADMyOrg --query appId -o tsv)"
    ids="$(python3 -c 'import uuid; print(" ".join(str(uuid.uuid4()) for _ in range(5)))')"
    # shellcheck disable=SC2034  # read indirectly through ${!v} below
    read -r SCOPE_ID ROLE_VIEWER_ID ROLE_SCOUTING_ID ROLE_OPS_ID ROLE_ASSISTANT_ID <<< "$ids"
    for v in SCOPE_ID ROLE_VIEWER_ID ROLE_SCOUTING_ID ROLE_OPS_ID ROLE_ASSISTANT_ID; do save_state "$v" "${!v}"; done
  fi
  local api_object body
  api_object="$(capture az ad app show --id "$API_APP_ID" --query id -o tsv)"
  body="$(mktemp)"
  render "$HERE/templates/api-app-registration.json" > "$body"
  run az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$api_object" \
    --headers Content-Type=application/json --body "@$body"
  rm -f "$body"
  run az ad sp create --id "$API_APP_ID" --output none || true   # the enterprise application, for role assignment

  if [[ -z "${WEB_APP_ID:-}" ]]; then
    save_state WEB_APP_ID "$(capture az ad app create --display-name "$WEB_APP_NAME" --sign-in-audience AzureADMyOrg \
      --enable-id-token-issuance true --query appId -o tsv)"
  fi
  run az ad sp create --id "$WEB_APP_ID" --output none || true
  run az ad app permission add --id "$WEB_APP_ID" --api "$API_APP_ID" --api-permissions "$SCOPE_ID=Scope"
  echo "  An administrator grants consent once: az ad app permission admin-consent --id $WEB_APP_ID"
}

step_auth() {
  log "Sign-in on the web app, with the access token for the API made available to nginx"
  [[ -n "${WEB_FQDN:-}" ]] || { echo "Run the apps step first" >&2; exit 1; }
  run az ad app update --id "$WEB_APP_ID" --web-redirect-uris "https://$WEB_FQDN/.auth/login/aad/callback"
  local secret sas expiry
  secret="$(capture az ad app credential reset --id "$WEB_APP_ID" --display-name container-apps-auth --years 1 \
    --append --query password -o tsv)"
  run az containerapp secret set -g "$RG" -n baseball-web --secrets "microsoft-provider-authentication-secret=$secret" --output none
  run az containerapp auth microsoft update -g "$RG" -n baseball-web --client-id "$WEB_APP_ID" \
    --client-secret-name microsoft-provider-authentication-secret \
    --issuer "https://login.microsoftonline.com/$TENANT_ID/v2.0" --yes --output none

  # Token store: Container Apps keeps each session's tokens in a private blob container and
  # passes the access token to the app in X-MS-TOKEN-AAD-ACCESS-TOKEN.  The SAS needs read,
  # write and delete; it expires, so rotate it before the date below (docs/deploy-azure.md).
  run az storage container create --account-name "$STORAGE_ACCOUNT" -n token-store --auth-mode login --output none
  expiry="$(python3 -c 'import datetime as d; print((d.date.today() + d.timedelta(days=365)).isoformat())')"
  sas="$(capture az storage container generate-sas --account-name "$STORAGE_ACCOUNT" -n token-store \
    --permissions rwdl --expiry "$expiry" --https-only -o tsv)"
  run az containerapp secret set -g "$RG" -n baseball-web \
    --secrets "token-store-sas=https://$STORAGE_ACCOUNT.blob.core.windows.net/token-store?$sas" --output none
  save_state TOKEN_STORE_SAS_EXPIRY "$expiry"
  run az containerapp auth update -g "$RG" -n baseball-web --enabled true \
    --unauthenticated-client-action RedirectToLoginPage --redirect-provider azureactivedirectory \
    --require-https true --token-store true --sas-url-secret-name token-store-sas --output none

  # Ask for the API's scope at sign-in, so the session holds an access token for the API.
  if [[ "${DRY_RUN:-0}" == 1 ]]; then
    echo "  + set loginParameters scope=openid profile email offline_access $API_APP_ID_URI/access_as_user"
  else
    local app_id config
    app_id="$(az containerapp show -g "$RG" -n baseball-web --query id -o tsv)"
    config="$(mktemp)"
    az rest --method GET --uri "https://management.azure.com$app_id/authConfigs/current?api-version=2024-03-01" > "$config"
    python3 - "$config" "$API_APP_ID_URI" <<'PY'
import json, sys
path, api_uri = sys.argv[1], sys.argv[2]
cfg = json.load(open(path))
aad = cfg["properties"].setdefault("identityProviders", {}).setdefault("azureActiveDirectory", {})
aad.setdefault("login", {})["loginParameters"] = [f"scope=openid profile email offline_access {api_uri}/access_as_user"]
json.dump({"properties": cfg["properties"]}, open(path, "w"))
PY
    az rest --method PUT --uri "https://management.azure.com$app_id/authConfigs/current?api-version=2024-03-01" \
      --headers Content-Type=application/json --body "@$config" --output none
    rm -f "$config"
  fi
}

step_access() {
  log "Ingress restrictions on the web app (optional)"
  if [[ -z "${WEB_ALLOWED_CIDRS:-}" ]]; then
    echo "  WEB_ALLOWED_CIDRS is empty: the web app is reachable from anywhere, behind sign-in."
    return
  fi
  local i=0 cidr
  IFS=',' read -ra cidrs <<< "$WEB_ALLOWED_CIDRS"
  for cidr in "${cidrs[@]}"; do
    i=$((i + 1))
    run az containerapp ingress access-restriction set -g "$RG" -n baseball-web --rule-name "allow-$i" \
      --ip-address "$cidr" --action Allow --output none
  done
}

step_monitoring() {
  log "Alerts: API server errors, container restarts, pipeline failure alerts"
  run az monitor action-group create -g "$RG" -n baseball-ops-alerts --short-name bbops \
    --action email data-engineering "$ALERT_EMAIL" --output none
  local ag
  ag="$(capture az monitor action-group show -g "$RG" -n baseball-ops-alerts --query id -o tsv)"
  alert() {  # name, severity, KQL returning rows when something is wrong
    run az monitor scheduled-query create -g "$RG" -n "$1" --scopes "$LOGS_RESOURCE_ID" --severity "$2" \
      --condition "count 'Q' > 0" --condition-query Q="$3" \
      --evaluation-frequency 5m --window-size 5m --action-groups "$ag" --output none
  }
  # The API logs one JSON line per request ({"method", "path", "status", "ms", "user"}):
  alert api-server-errors 2 'ContainerAppConsoleLogs_CL | where ContainerAppName_s == "baseball-api" | where Log_s matches regex "\"status\":5[0-9][0-9]"'
  # Crash loops and failed probes on any app:
  alert container-restarts 2 'ContainerAppSystemLogs_CL | where Reason_s in ("BackOff", "ProbeFailed", "ContainerCrashing")'
  # bbdp.runlog.alert writes "ALERT:" for every failed task, gate, or late vendor file:
  alert pipeline-alerts 1 'ContainerAppConsoleLogs_CL | where ContainerAppName_s startswith "baseball-airflow" | where Log_s has "ALERT:"'
}

step_airflow() {
  [[ "$DEPLOY_AIRFLOW" == true ]] || { log "Airflow skipped (DEPLOY_AIRFLOW=false)"; return; }
  log "Airflow: metadata database, shared data volume, secrets, init job, scheduler, webserver"
  local db_password fernet web_secret key
  # Airflow's metadata database (scheduling state only; no platform data), reachable from the
  # environment's egress IP only.
  db_password="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
  run az postgres flexible-server create -g "$RG" -n "$AIRFLOW_DB_SERVER" -l "$LOCATION" --tier Burstable \
    --sku-name Standard_B1ms --storage-size 32 --version 16 --admin-user airflow --admin-password "$db_password" \
    --public-access None --yes --output none
  run az postgres flexible-server firewall-rule create -g "$RG" -n "$AIRFLOW_DB_SERVER" --rule-name aca-egress \
    --start-ip-address "$EGRESS_IP" --end-ip-address "$EGRESS_IP" --output none
  run az postgres flexible-server db create -g "$RG" -s "$AIRFLOW_DB_SERVER" -d airflow --output none
  run az keyvault secret set --vault-name "$KEY_VAULT_NAME" -n airflow-db-conn --output none \
    --value "postgresql+psycopg2://airflow:$db_password@$AIRFLOW_DB_SERVER.postgres.database.azure.com:5432/airflow?sslmode=require"
  fernet="$(python3 -c 'import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())')"
  web_secret="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
  run az keyvault secret set --vault-name "$KEY_VAULT_NAME" -n airflow-fernet-key --value "$fernet" --output none
  run az keyvault secret set --vault-name "$KEY_VAULT_NAME" -n airflow-webserver-secret --value "$web_secret" --output none
  run az keyvault secret set --vault-name "$KEY_VAULT_NAME" -n snowflake-engineer-key --file "$SNOWFLAKE_ENGINEER_KEY_FILE" --output none
  if [[ "${DRY_RUN:-0}" != 1 ]]; then
    read -rsp "  SQL Server password for $MSSQL_USER (stored in Key Vault): " MSSQL_PASSWORD; echo
    az keyvault secret set --vault-name "$KEY_VAULT_NAME" -n mssql-password --value "$MSSQL_PASSWORD" --output none
  fi

  # Extracts and task logs on an Azure Files share, mounted at BBDP_DATA_DIR.
  run az storage share-rm create -g "$RG" --storage-account "$STORAGE_ACCOUNT" -n airflow-data --quota 100 --output none
  key="$(capture az storage account keys list -g "$RG" -n "$STORAGE_ACCOUNT" --query '[0].value' -o tsv)"
  run az containerapp env storage set -g "$RG" -n "$ENVIRONMENT" --storage-name airflow-data \
    --azure-file-account-name "$STORAGE_ACCOUNT" --azure-file-account-key "$key" --azure-file-share-name airflow-data \
    --access-mode ReadWrite --output none

  local job
  job="$(mktemp)"
  render "$HERE/templates/airflow-init-job.yaml" > "$job"
  run az containerapp job create -g "$RG" -n baseball-airflow-init --yaml "$job" --output none \
    || run az containerapp job update -g "$RG" -n baseball-airflow-init --yaml "$job" --output none
  rm -f "$job"
  run az containerapp job start -g "$RG" -n baseball-airflow-init --output none
  echo "  Wait for the init job to succeed: az containerapp job execution list -g $RG -n baseball-airflow-init -o table"
  apply_app baseball-airflow-scheduler airflow-scheduler.yaml
  apply_app baseball-airflow-web airflow-webserver.yaml
  echo "  Create an Airflow admin user from the scheduler: see docs/deploy-azure.md, Airflow."
}

STEPS=(infra roles secrets images environment entra apps auth access monitoring airflow)
[[ $# -gt 0 ]] || { sed -n '2,10p' "$0"; exit 1; }
if [[ "$1" == all ]]; then set -- "${STEPS[@]}"; fi
for step in "$@"; do
  declare -F "step_$step" >/dev/null || { echo "Unknown step: $step (steps: ${STEPS[*]})" >&2; exit 1; }
  "step_$step"
done
log "Done.  Next: ./verify.sh"
