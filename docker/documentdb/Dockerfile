FROM mongo:8.3.13@sha256:e16e606f792ea89d2b4907b54e5e31eb86a7a23e27231dce3a982cc8f2d73cd2

USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

COPY entrypoint.sh /opt/dash/entrypoint.sh
COPY healthcheck.sh /opt/dash/healthcheck.sh
COPY init /opt/dash/init
RUN chmod 755 /opt/dash/entrypoint.sh /opt/dash/healthcheck.sh

ENTRYPOINT ["bash", "/opt/dash/entrypoint.sh"]
