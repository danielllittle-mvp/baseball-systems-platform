# syntax=docker/dockerfile:1
# Self-contained Airflow image for the pipelines: Airflow, the platform's Python
# dependencies, and the project itself (bbdp package, DAGs, transformation SQL, data quality
# configuration, legacy DDL and scripts) under /opt/airflow/project.  Deployments run this
# image as built.  docker-compose mounts the working tree over /opt/airflow/project for
# local development, so edits take effect without a rebuild.
#
# Build from the repository root (the build context must include the project):
#   docker build -f docker/airflow/Dockerfile -t baseball-airflow .
FROM apache/airflow:2.10.5-python3.11

# Dependencies first, so code changes do not reinstall them.  Airflow's published
# constraints govern this image (the requirements are kept compatible with them).
COPY --chown=airflow:root requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
    --constraint "https://raw.githubusercontent.com/apache/airflow/constraints-2.10.5/constraints-3.11.txt"

ENV PROJECT_DIR=/opt/airflow/project
WORKDIR ${PROJECT_DIR}
COPY --chown=airflow:root pyproject.toml ./
COPY --chown=airflow:root bbdp/ ./bbdp/
COPY --chown=airflow:root dags/ ./dags/
COPY --chown=airflow:root snowflake/ ./snowflake/
COPY --chown=airflow:root legacy_sqlserver/ ./legacy_sqlserver/
COPY --chown=airflow:root scripts/ ./scripts/

# Extracts and downloaded files live under BBDP_DATA_DIR; mount a volume there in deployments.
RUN mkdir -p ${PROJECT_DIR}/data
ENV PYTHONPATH=${PROJECT_DIR}:${PROJECT_DIR}/dags \
    BBDP_DATA_DIR=${PROJECT_DIR}/data \
    AIRFLOW__CORE__DAGS_FOLDER=${PROJECT_DIR}/dags \
    AIRFLOW__CORE__LOAD_EXAMPLES=false

# Fail the build if any DAG does not import (missing code, SQL, or configuration).
RUN python -c "from airflow.models import DagBag; b = DagBag(include_examples=False); \
assert not b.import_errors, b.import_errors; \
assert {'legacy_migration_daily', 'mlb_rosters_daily', 'vendor_register_feed'} <= set(b.dag_ids), b.dag_ids"
