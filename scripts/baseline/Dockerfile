# Measurement image only. Deploy does not use this file.
# The Node version matches the runtime stage in the repository Dockerfile.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

RUN apt-get update \
  && apt-get install -y --no-install-recommends libxml2 libkrb5-3 libgssapi-krb5-2 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /work
