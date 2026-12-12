FROM python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64

RUN pip install --no-cache-dir --disable-pip-version-check "duckdb==2.0.1"

WORKDIR /opt/dash
COPY server.py healthcheck.py ./

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp \
    DASH_DATABRICKS_PORT=14439 \
    DASH_DATABRICKS_TOKEN=dash \
    DASH_DATABRICKS_WAREHOUSE=dash \
    DASH_DATABRICKS_CATALOG=dash \
    DASH_DATABRICKS_SCHEMA=analytics

EXPOSE 14439
USER nobody

CMD ["python", "/opt/dash/server.py"]
