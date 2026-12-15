"""Deployment assets: the Azure scripts and templates, the nginx template, the Airflow image.

DevOps review DEVOPS-002 (incomplete Azure deployment, Compose-only nginx upstream) and
DEVOPS-003 (Airflow image without the application).  No Azure subscription is needed: the
deployment runs in dry-run mode, which renders every template and prints every command.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parent.parent
AZURE = REPO / "deploy" / "azure"
TEMPLATES = AZURE / "templates"
DUMMY = {
    "LOCATION": "westus3", "TAG": "abc1234", "ACR_NAME": "acr", "TENANT_ID": "t",
    "IDENTITY_ID": "/subscriptions/s/resourceGroups/rg/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id",
    "ENVIRONMENT_ID": "/subscriptions/s/env", "KEY_VAULT_URI": "https://kv.vault.azure.net/",
    "SNOWFLAKE_ACCOUNT": "org-acct", "SNOWFLAKE_APP_USER": "SVC", "API_APP_ID": "11111111-1111-1111-1111-111111111111",
    "MSSQL_HOST": "10.0.0.4", "MSSQL_PORT": "1433", "MSSQL_USER": "u", "MSSQL_DATABASE": "d",
    "SNOWFLAKE_ENGINEER_USER": "E", "API_APP_ID_URI": "api://x", "SCOPE_ID": "s", "ROLE_VIEWER_ID": "1",
    "ROLE_SCOUTING_ID": "2", "ROLE_OPS_ID": "3", "ROLE_ASSISTANT_ID": "4",
}  # fmt: skip


def render(path: Path) -> str:
    text = path.read_text()
    missing = set(re.findall(r"\$\{(\w+)\}", text)) - set(DUMMY)
    assert not missing, f"{path.name}: unknown placeholders {missing}"
    return re.sub(r"\$\{(\w+)\}", lambda m: DUMMY[m.group(1)], text)


@pytest.mark.parametrize("name", ["api", "web", "airflow-scheduler", "airflow-webserver", "airflow-init-job"])
def test_app_templates_are_complete(name):
    spec = yaml.safe_load(render(TEMPLATES / f"{name}.yaml"))
    props = spec["properties"]
    container = props["template"]["containers"][0]
    secrets = {s["name"] for s in props["configuration"].get("secrets", [])}
    used = {e["secretRef"] for e in container.get("env", []) if "secretRef" in e}
    used |= {s["secretRef"] for v in props["template"].get("volumes", []) for s in v.get("secrets", [])}
    assert used <= secrets, f"{name} uses undefined secrets {used - secrets}"
    assert container["image"].endswith(":abc1234")  # always a commit tag, never latest
    assert all("value" in e or "secretRef" in e for e in container.get("env", []))
    for s in props["configuration"].get("secrets", []):
        assert "keyVaultUrl" in s and "identity" in s  # secrets come from Key Vault, not plain values


def test_api_is_internal_and_verifies_v2_tokens():
    spec = yaml.safe_load(render(TEMPLATES / "api.yaml"))
    assert spec["properties"]["configuration"]["ingress"]["external"] is False
    env = {e["name"]: e.get("value") for e in spec["properties"]["template"]["containers"][0]["env"]}
    assert env["AUTH_MODE"] == "oidc" and env["OIDC_ISSUER"].endswith("/v2.0")
    assert env["OIDC_AUDIENCE"] == DUMMY["API_APP_ID"]  # v2 access tokens carry the client id
    registration = render(TEMPLATES / "api-app-registration.json")
    assert '"requestedAccessTokenVersion": 2' in registration


def test_web_proxies_to_the_api_app_by_name():
    spec = yaml.safe_load(render(TEMPLATES / "web.yaml"))
    env = {e["name"]: e["value"] for e in spec["properties"]["template"]["containers"][0]["env"]}
    assert env["API_UPSTREAM"] == "http://baseball-api"
    assert "apply_app baseball-api api.yaml" in (AZURE / "deploy.sh").read_text()


def test_nginx_upstream_is_configurable_per_environment():
    template = (REPO / "app" / "web" / "nginx" / "default.conf.template").read_text()
    assert "proxy_pass ${API_UPSTREAM};" in template
    assert "proxy_set_header Host $proxy_host;" in template  # Container Apps routes by Host
    assert set(re.findall(r"\$\{(\w+)\}", template)) == {"API_UPSTREAM"}  # nothing else is substituted
    dockerfile = (REPO / "app" / "web" / "Dockerfile").read_text()
    assert "/etc/nginx/templates/default.conf.template" in dockerfile
    assert "ENV API_UPSTREAM=http://api:4000" in dockerfile
    assert "API_UPSTREAM: http://api:4000" in (REPO / "docker-compose.yml").read_text()


@pytest.mark.skipif(shutil.which("bash") is None, reason="needs bash")
def test_the_whole_deployment_runs_in_dry_run_mode(tmp_path):
    config = (AZURE / "config.example.env").read_text().replace("DEPLOY_AIRFLOW=false", "DEPLOY_AIRFLOW=true")
    (tmp_path / "config.env").write_text(config)
    env = {**os.environ, "CONFIG": str(tmp_path / "config.env"), "DRY_RUN": "1", "TAG": "abc1234"}
    state = AZURE / ".state.env"
    existed = state.exists()
    try:
        result = subprocess.run(  # noqa: S603 - the repository's own script
            ["bash", str(AZURE / "deploy.sh"), "all"], env=env, capture_output=True, text=True, timeout=120, check=False
        )
    finally:
        if not existed:
            state.unlink(missing_ok=True)
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    out = result.stdout
    for step in ("infra", "Role assignments", "Images", "environment", "Entra", "API, then web", "Sign-in",
                 "Alerts", "Airflow"):  # fmt: skip
        assert step in out, step
    assert "--token-store true" in out and "access_as_user" in out
    assert "az group delete" not in out  # destruction is a separate, confirmed script


def test_airflow_image_is_self_contained():
    dockerfile = (REPO / "docker" / "airflow" / "Dockerfile").read_text()
    for directory in ("bbdp", "dags", "snowflake", "legacy_sqlserver", "scripts"):
        assert f"COPY --chown=airflow:root {directory}/ ./{directory}/" in dockerfile, directory
    assert "AIRFLOW__CORE__DAGS_FOLDER=${PROJECT_DIR}/dags" in dockerfile
    assert "DagBag(include_examples=False)" in dockerfile  # the build fails if a DAG does not import
    ids = set(re.findall(r'dag_id="(\w+)"', "".join(p.read_text() for p in (REPO / "dags").glob("*.py"))))
    assert all(f"'{dag_id}'" in dockerfile for dag_id in ids)
    ignored = (REPO / ".dockerignore").read_text().split()
    assert {".env", ".secrets", "*.p8", "data"} <= set(ignored)  # no secrets or data in the image


def test_the_image_contains_everything_the_code_reads():
    """The code reads files under REPO_ROOT; each must be in a directory the image copies."""
    copied = {"bbdp", "dags", "snowflake", "legacy_sqlserver", "scripts"}
    copied.add("data")  # created empty in the image; BBDP_DATA_DIR, a mounted volume in deployments
    source = "".join(p.read_text() for p in (REPO / "bbdp").rglob("*.py"))
    for top in re.findall(r'REPO_ROOT / "(\w+)"', source):
        assert top in copied, f"bbdp reads {top}/ but the Airflow image does not copy it"
