# Airflow with the platform's Python dependencies.  DAGs and the bbdp package are
# mounted by docker-compose for local development and baked in for deployment.
FROM apache/airflow:2.10.5-python3.11
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
    --constraint "https://raw.githubusercontent.com/apache/airflow/constraints-2.10.5/constraints-3.11.txt"
