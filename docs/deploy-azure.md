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
az containerapp create -g $RG -n api --environment $ENV \
  --image $ACR.azurecr.io/baseball-ops-api:<tag> --registry-server $ACR.azurecr.io \
  --user-assigned baseball-ops-id --registry-identity <identity-resource-id> \
  --ingress internal --target-port 4000 --min-replicas 1 --max-replicas 3 \
  --secrets "sf-key=keyvaultref:<vault-uri>/secrets/snowflake-app-key,identityref:<identity-resource-id>" \
  --secret-volume-mount /secrets \
  --env-vars SNOWFLAKE_ACCOUNT=<account> SNOWFLAKE_APP_USER=BASEBALL_APP_SVC \
             SNOWFLAKE_APP_PRIVATE_KEY_PATH=/secrets/sf-key
az containerapp create -g $RG -n web --environment $ENV \
  --image $ACR.azurecr.io/baseball-ops-web:<tag> --registry-server $ACR.azurecr.io \
  --user-assigned baseball-ops-id --registry-identity <identity-resource-id> \
  --ingress external --target-port 8080
```

The web container's nginx configuration proxies `/api` to the `api` host name, which resolves inside the Container Apps environment.

## Practices

* Images are tagged with the commit hash; production never runs `latest`.
* Secrets are referenced from Key Vault, never placed in environment variables in plain text or committed.
* Restrict web ingress to the club network or put it behind single sign-on (Container Apps authentication with Microsoft Entra ID).
* Leave `ANTHROPIC_API_KEY` unset on any deployment that is reachable outside the organization unless its usage limits are acceptable.
