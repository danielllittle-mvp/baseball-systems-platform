# Deploying to Azure

A reference deployment of the application containers to Azure Container Apps.  The pipelines can run on a managed Airflow service or on the Airflow image in `docker/airflow`.

## Resources

| Resource | Purpose |
|---|---|
| Azure Container Registry | API and web images, built by CI |
| Azure Container Apps environment | Runs `api` (internal ingress) and `web` (external ingress) |
| Azure Key Vault | Snowflake private key for the API service user; optional Anthropic API key |
| User-assigned managed identity | Lets the container apps pull images and read Key Vault secrets without stored credentials |
| Log Analytics workspace | Container logs; the API writes one JSON line per request |

## Steps

```bash
RG=baseball-ops-rg; LOC=westus3; ACR=baseballopsacr; ENV=baseball-ops-env

az group create -n $RG -l $LOC
az acr create -g $RG -n $ACR --sku Basic
az acr build -r $ACR -t baseball-ops-api:$(git rev-parse --short HEAD) app/api
az acr build -r $ACR -t baseball-ops-web:$(git rev-parse --short HEAD) app/web

az identity create -g $RG -n baseball-ops-id
az keyvault create -g $RG -n baseball-ops-kv --enable-rbac-authorization true
az keyvault secret set --vault-name baseball-ops-kv -n snowflake-app-key --file app_rsa_key.p8
# Grant the identity AcrPull on the registry and Key Vault Secrets User on the vault.

az containerapp env create -g $RG -n $ENV -l $LOC
# The API requires tokens (see "Sign-in and roles" below for the values).
az containerapp create -g $RG -n api --environment $ENV \
  --image $ACR.azurecr.io/baseball-ops-api:<tag> --registry-server $ACR.azurecr.io \
  --user-assigned baseball-ops-id --registry-identity <identity-resource-id> \
  --ingress internal --target-port 4000 --min-replicas 1 --max-replicas 3 \
  --secrets "sf-key=keyvaultref:<vault-uri>/secrets/snowflake-app-key,identityref:<identity-resource-id>" \
  --secret-volume-mount /secrets \
  --env-vars SNOWFLAKE_ACCOUNT=<account> SNOWFLAKE_APP_USER=BASEBALL_APP_SVC \
             SNOWFLAKE_APP_PRIVATE_KEY_PATH=/secrets/sf-key HOST=0.0.0.0 \
             AUTH_MODE=oidc OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0 \
             OIDC_AUDIENCE=api://baseball-systems-api \
             OIDC_JWKS_URI=https://login.microsoftonline.com/<tenant-id>/discovery/v2.0/keys
az containerapp create -g $RG -n web --environment $ENV \
  --image $ACR.azurecr.io/baseball-ops-web:<tag> --registry-server $ACR.azurecr.io \
  --user-assigned baseball-ops-id --registry-identity <identity-resource-id> \
  --ingress external --target-port 8080
```

The web container's nginx configuration proxies `/api` to the `api` host name, which resolves inside the Container Apps environment.

## Sign-in and roles (Microsoft Entra ID)

1. **Register the API.**  Create an app registration for the API, set its Application ID URI (for example `api://baseball-systems-api`, the `OIDC_AUDIENCE` value), expose a delegated scope such as `access_as_user`, and define four app roles with the values `viewer`, `scouting`, `ops`, and `assistant`.  App roles arrive in the token's `roles` claim, which is the API's default `OIDC_ROLE_CLAIM`.  (To use security groups instead, set `OIDC_ROLE_CLAIM=groups` and map group object ids with `ROLE_MAP`.)
2. **Assign people.**  In the API's enterprise application, assign users or groups to roles: everyone who should use the application gets `viewer`; scouting staff also get `scouting`; data engineering gets `ops`; `assistant` goes to whoever may use the AI assistant.
3. **Put sign-in in front of the web app.**  Enable Container Apps authentication on the `web` app with the Microsoft identity provider, require authentication for every request, and request the API's scope (`api://baseball-systems-api/access_as_user`) at sign-in so the platform obtains an access token for the API.  The platform passes it to the web container in `X-MS-TOKEN-AAD-ACCESS-TOKEN`, and the web container's nginx forwards it to the API as `Authorization: Bearer`.  Check Microsoft's current Container Apps authentication documentation for the exact settings (token store, login parameters) that make the access token available.
4. **Configure the API** with `AUTH_MODE=oidc`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, and `OIDC_JWKS_URI` as above.  The API verifies every token itself; it does not trust the proxy's headers.
5. **Snowflake roles for the service user.**  Grant `BASEBALL_APP_READER` and `BASEBALL_SCOUTING_READER` to `BASEBALL_APP_SVC`.  The API uses the scouting role only for users who hold the `scouting` app role.
6. **Audit events** are written to standard output and land in Log Analytics with the container logs.  For example: `ContainerAppConsoleLogs_CL | where Log_s has '"type":"audit"'`.

## Practices

* Images are tagged with the commit hash; production never runs `latest`.
* Secrets are referenced from Key Vault, never placed in environment variables in plain text or committed.
* Restrict web ingress to the club network or put it behind single sign-on (Container Apps authentication with Microsoft Entra ID).
* Leave `ANTHROPIC_API_KEY` unset on any deployment that is reachable outside the organization unless its usage limits are acceptable.
