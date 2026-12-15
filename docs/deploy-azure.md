# Deploying to Azure

The application (API and web app) and, optionally, the pipelines (Airflow) run on Azure Container Apps.  Everything below is scripted in `deploy/azure/`; this document explains what the scripts do, what to prepare, and how to verify, roll back and remove a deployment.

| Script | Purpose |
|---|---|
| `deploy.sh all` (or one step at a time) | Create or update every resource; safe to re-run |
| `verify.sh` | Check the deployment, including an authenticated request through the public hostname |
| `rollback.sh [<tag>]` | List revisions, or redeploy the application at an earlier image tag |
| `destroy.sh` | Remove the deployment |
| `templates/*.yaml` | Declarative definitions of each container app (image, secrets, probes, ingress) |

`DRY_RUN=1 ./deploy.sh all` prints every command without running it.  CI runs that dry run, `shellcheck`, and a check that every template renders and that every secret an app uses is defined.  The scripts have not been run against a subscription from this repository's CI, which has no Azure credentials; the first real deployment should be followed by `./verify.sh`, and any difference reported.

## Architecture

```mermaid
flowchart LR
  user[Browser] -->|HTTPS| auth[Container Apps sign-in\nMicrosoft Entra ID]
  auth --> web[baseball-web\nnginx, external ingress]
  web -->|http://baseball-api\nBearer token| api[baseball-api\ninternal ingress]
  api -->|key pair| sf[(Snowflake GOLD)]
  sched[baseball-airflow-scheduler] -->|key pair| sf
  sched --> mssql[(Legacy SQL Server)]
  sched --- files[(Azure Files: extracts, task logs)]
  sched --- meta[(Airflow metadata DB)]
  subgraph env[Container Apps environment, in its own subnet]
    web
    api
    sched
  end
  env -->|NAT gateway, one static egress IP| sf
```

| Resource | Purpose |
|---|---|
| Resource group | Holds everything; `destroy.sh` deletes it |
| Virtual network, subnet `aca` | The Container Apps environment's subnet (delegated to `Microsoft.App/environments`; workload profiles environments need at least a /27) |
| NAT gateway and static public IP | All outbound traffic leaves from one IP, which Snowflake's network policy and the SQL Server firewall can allow |
| Log Analytics workspace | Container console and system logs, kept 90 days; alert queries run here |
| Container registry | Images tagged with the commit hash, built by `az acr build` |
| User-assigned managed identity | Pulls images (`AcrPull`) and reads secrets (`Key Vault Secrets User`); nothing else |
| Key Vault (RBAC) | Snowflake private keys, Airflow secrets, SQL Server password |
| Storage account | The sign-in token store (blob container) and the Airflow data share (Azure Files) |
| Container Apps environment | `baseball-api` (internal), `baseball-web` (external), and optionally Airflow |
| Two Entra app registrations | The API (roles and scope) and the web app (sign-in) |
| Action group and alert rules | Email on API server errors, container restarts and pipeline alerts |

## Before you start

* The Azure CLI 2.60 or later with the `containerapp` extension (`az extension add -n containerapp --upgrade`), signed in with `az login` as a user who can create resources and role assignments in the subscription (Owner, or Contributor plus User Access Administrator), and register applications in Entra ID.  Granting tenant-wide admin consent needs an administrator (step 6).
* Python 3 and `curl` on the machine running the scripts.
* The Snowflake setup in [snowflake-operations.md](snowflake-operations.md) completed: the API service user `BASEBALL_APP_SVC` with its key pair, granted `BASEBALL_APP_READER` and `BASEBALL_SCOUTING_READER`; for Airflow, a pipeline service user with the engineer role.
* A clone of the repository with no uncommitted changes, or an explicit image tag (see [Image tags](#image-tags)).
* `cp deploy/azure/config.example.env deploy/azure/config.env` and fill it in.  `config.env` and the state file the scripts write (`.state.env`, which records ids and host names for later steps) are git-ignored.

## Deploy

Run from `deploy/azure/`.  `./deploy.sh all` runs these steps in order; each can also run alone.

| Step | What it does |
|---|---|
| `infra` | Resource group, workspace, network with NAT gateway, registry, identity, Key Vault, storage account |
| `roles` | `AcrPull` and `Key Vault Secrets User` for the apps' identity on exactly the registry and the vault; `Key Vault Secrets Officer` for you, to write secrets.  Assignments take a few minutes to apply. |
| `secrets` | The API's Snowflake private key into Key Vault |
| `images` | Builds the API, web and (if enabled) Airflow images in the registry, tagged as described in [Image tags](#image-tags) |
| `environment` | The Container Apps environment in the subnet, with workload profiles, logging to the workspace |
| `entra` | The two app registrations (below) |
| `apps` | `baseball-api`, then `baseball-web`, from `templates/api.yaml` and `templates/web.yaml`, after checking that both images exist in the registry at the tag being deployed |
| `auth` | Sign-in on the web app, the token store, and the login scope (below) |
| `access` | Optional IP restrictions on the web app (`WEB_ALLOWED_CIDRS`) |
| `monitoring` | The action group and alert rules (below) |
| `airflow` | Only with `DEPLOY_AIRFLOW=true` (below) |

### Image tags

Every image is tagged with the version of the code it was built from, never `latest`, so each revision names exactly what it runs and a rollback can return to it.  The scripts choose the tag as follows:

| Situation | Tag | What to do |
|---|---|---|
| A clone with no uncommitted changes | The 12-character commit hash, for example `3fa9c1d2e4b7` | Nothing; this is the normal case |
| A clone with uncommitted changes to tracked files | None: the scripts stop | Commit or stash the changes.  `az acr build` uploads the working tree as it is, so the image would contain changes that the commit named by its tag does not. |
| A ZIP installation (no git history) | None: the scripts stop | Set the tag yourself, and record what it refers to: `TAG=v1-202612151200 ./deploy.sh all` |
| Deploying or redeploying an image already in the registry | The tag you give | `TAG=<tag> ./deploy.sh apps` |

The tag used by the last `apps` step is recorded in `.state.env` as `DEPLOYED_TAG`; `verify.sh` checks that both apps run it, and `rollback.sh` updates it.  The `apps` step stops before changing anything if the registry has no API or web image at the tag, which happens when `apps` is run alone after a new commit; run `./deploy.sh images apps` instead.  Untracked files do not block the scripts, but they are uploaded with the build context unless a `.dockerignore` excludes them, so keep the working tree free of stray files.

### Network access to Snowflake

After `infra`, allow the egress IP (printed in `.state.env` as `EGRESS_IP`) in Snowflake:

```sql
CREATE NETWORK POLICY IF NOT EXISTS BASEBALL_AZURE_EGRESS ALLOWED_IP_LIST = ('<EGRESS_IP>');
ALTER USER BASEBALL_APP_SVC SET NETWORK_POLICY = BASEBALL_AZURE_EGRESS;
```

### The API and the web app

The API runs with internal ingress on port 4000: it is reachable only from inside the environment.  It reads its Snowflake key from Key Vault through a secret reference, mounted as a file at `/secrets/sf-key`, and verifies every request's token itself (`AUTH_MODE=oidc`).  Liveness and readiness probes call `/api/health`.

The web app's nginx proxies `/api/` to the address in `API_UPSTREAM` (`app/web/nginx/default.conf.template`).  Each environment sets its own value:

| Environment | `API_UPSTREAM` |
|---|---|
| Docker Compose | `http://api:4000` (the default in the image, and set in `docker-compose.yml`) |
| Azure Container Apps | `http://baseball-api`, the API app's name, which the environment resolves |
| nginx outside Docker | `http://localhost:4000` |

Container Apps routes requests inside the environment by their `Host` header, so nginx sends the upstream's own host name (`proxy_set_header Host $proxy_host`) and passes the public host name in `X-Forwarded-Host`.  The API's ingress allows plain HTTP for this hop, which never leaves the environment.  nginx resolves the API's name when it starts, so the `apps` step creates the API first.

### Sign-in and roles (Microsoft Entra ID)

The `entra` step creates:

1. **The API registration** (`API_APP_NAME`), with Application ID URI `api://baseball-systems-api`, a delegated scope `access_as_user`, the four app roles `viewer`, `scouting`, `ops` and `assistant`, and access tokens version 2.  Version 2 tokens carry the API's application (client) id as their audience, so the API's `OIDC_AUDIENCE` is that id (the template sets it) and `OIDC_ISSUER` is `https://login.microsoftonline.com/<tenant>/v2.0`.  App roles arrive in the token's `roles` claim, the API's default `OIDC_ROLE_CLAIM`.
2. **The web registration** (`WEB_APP_NAME`), which signs users in and holds the delegated permission to the API's scope.

Then, once, an administrator grants consent and people are assigned roles:

```bash
az ad app permission admin-consent --id <WEB_APP_ID>
# In the portal: Enterprise applications > baseball-systems-api > Users and groups > Add,
# then choose the role.  Everyone who uses the application gets viewer; scouting staff also
# scouting; data engineering ops; assistant goes to whoever may use the AI assistant.
```

The `auth` step then:

* sets the web registration's redirect URI to `https://<web-fqdn>/.auth/login/aad/callback`, creates a client secret (one year) and stores it as the container app secret `microsoft-provider-authentication-secret`;
* enables Container Apps authentication on `baseball-web` with the Microsoft provider, requiring sign-in for every request (`RedirectToLoginPage`) and HTTPS;
* enables the token store, backed by a private blob container in the storage account through a SAS URL (read, write, delete; one year, recorded in `.state.env` as `TOKEN_STORE_SAS_EXPIRY`), so the platform keeps each session's tokens;
* adds the login parameter `scope=openid profile email offline_access api://baseball-systems-api/access_as_user`, so the session holds an access token for the API.

With these in place the platform passes the user's access token to the web container in `X-MS-TOKEN-AAD-ACCESS-TOKEN`, and nginx forwards it to the API as `Authorization: Bearer` unless the request already carries an `Authorization` header.  The API does not trust the proxy's identity headers; it verifies the token's signature, issuer, audience and expiry.

Two credentials expire and must be renewed before their dates: the web registration's client secret (rerun the `auth` step, which appends a new one) and the token store SAS (the `auth` step issues a new one).

### Monitoring

The `monitoring` step creates an action group that emails `ALERT_EMAIL`, and three log alert rules evaluated every five minutes:

| Alert | Fires when |
|---|---|
| `api-server-errors` | The API logged a 5xx response (it logs one JSON line per request, with `status`) |
| `container-restarts` | Any app reported a crash loop or failed probe |
| `pipeline-alerts` | Airflow logged `ALERT:`, which `bbdp.runlog.alert` writes for every failed task, failed gate (reconciliation, data quality, parity) and late or quarantined vendor file |

Useful queries:

```kusto
ContainerAppConsoleLogs_CL | where ContainerAppName_s == "baseball-api" | project TimeGenerated, Log_s | take 50
ContainerAppConsoleLogs_CL | where Log_s has '"type":"audit"'          // who read scouting data, used ops or the assistant
ContainerAppSystemLogs_CL | where ContainerAppName_s startswith "baseball" | project TimeGenerated, ContainerAppName_s, Reason_s, Log_s
```

Data freshness and the release history are on the application's Data health page and in `OPS` in Snowflake.

### Airflow

With `DEPLOY_AIRFLOW=true`, the `images` step builds the self-contained Airflow image (`docker/airflow/Dockerfile`, which contains the DAGs, the `bbdp` package, the SQL and the data quality configuration, and fails its build if any DAG does not import), and the `airflow` step deploys:

* **Airflow's metadata database**: Azure Database for PostgreSQL Flexible Server (Burstable B1ms), reachable only from the environment's egress IP.  Airflow requires PostgreSQL or MySQL for its own scheduling state when more than one process uses it; the database holds no platform data, which stays in Snowflake.  A managed Airflow service (for example Astronomer, available as an Azure Native ISV service) is an alternative that removes this database and the two apps below from your responsibility; it runs the same image.
* **A data share** on Azure Files, mounted at `BBDP_DATA_DIR`, for legacy extracts and task logs.
* **Secrets** in Key Vault: the metadata connection string, Fernet key, webserver secret key, the pipeline user's Snowflake key, and the SQL Server password (prompted for, never written to disk).
* **An init job** (`baseball-airflow-init`) that migrates the metadata database and creates the single-slot `gold_release` pool.  Rerun it after upgrading Airflow: `az containerapp job start -g <rg> -n baseball-airflow-init`.
* **The scheduler** (`baseball-airflow-scheduler`, one replica, LocalExecutor, no ingress) and **the webserver** (`baseball-airflow-web`, internal ingress; reach it through a VPN or a jump host in the virtual network).

Create the first Airflow user once the init job has succeeded:

```bash
az containerapp exec -g <rg> -n baseball-airflow-scheduler --command \
  "airflow users create --role Admin --username <you> --email <you@club> --firstname <First> --lastname <Last> --password <temporary>"
```

The legacy SQL Server must be reachable from the subnet: through a site-to-site VPN or ExpressRoute to the club's network (add a route to the subnet), or over the internet with its firewall allowing the egress IP.  That network path is specific to the club and is not created by the scripts.

## Verify

```bash
./verify.sh
```

checks that both apps are provisioned and running the deployed tag, that their latest revisions are healthy, that the API's ingress is internal, that the web app proxies to `http://baseball-api`, that sign-in is required, and that an unauthenticated request to `https://<web-fqdn>/api/config` is redirected to sign-in (302 or 401) rather than reaching the API.  A complete deployment reports:

```
PASS  baseball-api provisioned and running
PASS  baseball-api runs image tag 3fa9c1d2e4b7
PASS  baseball-api latest revision is healthy
PASS  baseball-web provisioned and running
PASS  baseball-web runs image tag 3fa9c1d2e4b7
PASS  baseball-web latest revision is healthy
PASS  API ingress is internal only
PASS  web app sends API calls to the API app
PASS  sign-in is required on the web app
PASS  unauthenticated /api/config is redirected to sign-in (HTTP 302)
SKIP  authenticated request (set SESSION_COOKIE; see docs/deploy-azure.md)

All checks passed.
```

The script exits with an error if any check fails, so it can gate a release pipeline.  A revision can take a few minutes to report `Healthy` after a deployment; rerun the script before investigating.

Then verify the whole authenticated path, browser to API through the public host name:

1. Open `https://<web-fqdn>` and sign in.  The application loads, and your name appears in the header.
2. Open `https://<web-fqdn>/.auth/me`.  The response includes an `access_token` (the token store is working).
3. Copy the `AppServiceAuthSession` cookie from the browser's developer tools and run
   `SESSION_COOKIE='AppServiceAuthSession=<value>' ./verify.sh`.  It requests `/api/config` through the public host name with that session and checks for HTTP 200, your name and roles in the body's `user` object (the API verified the forwarded token and read its roles), and an `X-Gold-Release` header naming the live release (the API reached Snowflake).  The line after the checks shows what the API saw, for example `user: Jane Analyst | roles: viewer, ops | release: 20261214T060000`.
4. As a user without the `ops` role, `https://<web-fqdn>/api/ops/summary` returns 403; with it, 200 and the pipeline summary.

## Roll back

The application and the data are rolled back separately.

| What | How |
|---|---|
| The application (API and web images) | `./rollback.sh` lists the revisions with their image tags, creation times and health; `./rollback.sh <tag>` redeploys both apps at that tag, which must still be in the registry.  Then `./verify.sh`. |
| A configuration change only | `az containerapp revision list -g <rg> -n <app> -o table`, then `az containerapp revision activate` on the previous revision, or rerun the step with the previous `config.env`. |
| The data (a GOLD release) | `python -m bbdp.pipelines rollback-gold`, or `restore-release` for an older release ([runbook.md](runbook.md#recovery-operations)) |

Images are tagged with the commit hash and never `latest`, so every revision names exactly the code it runs.  Keep at least the previous release's images in the registry.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `No git history ... Set the image tag explicitly` | A ZIP installation.  Set `TAG` (see [Image tags](#image-tags)). |
| `The working tree has uncommitted changes` | Commit or stash them, then rerun.  Deploying uncommitted code under a commit's tag is refused deliberately. |
| `Image baseball-ops-api:<tag> is not in <registry>` | The `apps` step was run for a tag that was never built.  Run `./deploy.sh images apps`, or give the tag of an existing image (`az acr repository show-tags -n <registry> --repository baseball-ops-api -o table`). |
| `FAIL  ... runs image tag` | The apps run a different tag from the one recorded, usually after a manual `az containerapp update` or revision activation.  Redeploy with `TAG=<tag> ./deploy.sh apps`, or `./rollback.sh <tag>`. |
| `FAIL  ... latest revision is healthy` | The container fails its probes.  Read its logs: `az containerapp logs show -g <rg> -n baseball-api --tail 100`.  The usual causes are a Snowflake key or network policy problem (the API logs the Snowflake error) or a missing Key Vault permission shortly after the `roles` step, which takes a few minutes to apply. |
| `FAIL  unauthenticated /api/config is redirected to sign-in (HTTP 200)` | Sign-in is not enforced.  Rerun the `auth` step and check `az containerapp auth show -g <rg> -n baseball-web`. |
| Sign-in loops, or shows `AADSTS50011` (redirect URI mismatch) | The web registration's redirect URI does not match the app's host name.  Rerun the `auth` step, which sets it from `WEB_FQDN`. |
| `/api/config` returns 401 after sign-in | The session holds no access token for the API: admin consent has not been granted (see [Sign-in and roles](#sign-in-and-roles-microsoft-entra-id)), or the login scope is missing.  Grant consent and rerun the `auth` step; then sign out and in again. |
| `/api/config` returns 403 | The user has no `viewer` role assignment on the API's enterprise application. |
| The API logs `IP ... is not allowed to access Snowflake` | The Snowflake network policy does not include `EGRESS_IP` from `.state.env`. |

## Remove the environment

```bash
./destroy.sh
```

asks you to type the resource group name, then deletes the resource group (every resource above), purges the soft-deleted Key Vault so its name can be reused, deletes both app registrations, and removes `.state.env`.  It then lists what lives outside Azure and must be removed by hand: the Snowflake network policy entry for the egress IP (and the service users' keys, if no longer needed) and any SQL Server firewall or VPN rule.

## Practices

* Images are tagged with the commit hash; production never runs `latest`.
* Secrets live in Key Vault and reach the containers as secret references or mounted files, never as plain environment values or in the repository.
* The apps' identity has exactly two permissions: pull from this registry and read this vault's secrets.
* The API is never exposed outside the environment; the web app is behind sign-in, and optionally restricted to the club's networks.
* Leave `ANTHROPIC_API_KEY` unset on any deployment reachable outside the organization unless its usage limits are acceptable.
