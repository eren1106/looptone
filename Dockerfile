# The browser version of Looptone. compose.yaml runs it.
FROM node:24-trixie-slim AS ui
WORKDIR /app
RUN npm install -g pnpm@12.18.0
COPY . .
RUN pnpm install --frozen-lockfile --filter "@looptone/ui..." && pnpm -C apps/ui build

FROM rust:1.100-trixie AS server
WORKDIR /app/apps/native/server
COPY apps/native/server .
# main.rs takes the version from here.
COPY apps/native/src-tauri/tauri.conf.json ../src-tauri/
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=target \
    cargo build --release --locked && cp target/release/looptone-server /usr/local/bin/

FROM denoland/deno:bin-2.9.10 AS deno

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --no-create-home looptone \
    && install -d -o looptone -g looptone /data
# To update yt-dlp, change the version and the checksum. The release's SHA2-256SUMS file has it.
ADD --chmod=755 --checksum=sha256:64dc23fcd1838b1c085d20b4e60c63add7d8847f93348f58f28dc91ddf9a07cf \
    https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp /usr/local/bin/yt-dlp
COPY --from=deno /deno /usr/local/bin/deno
COPY --from=server /usr/local/bin/looptone-server /usr/local/bin/
COPY --from=ui /app/apps/ui/dist /ui
ENV HOME=/tmp LOOPTONE_HOST=0.0.0.0 LOOPTONE_DATA_DIR=/data LOOPTONE_UI_DIR=/ui
USER looptone
VOLUME /data
CMD ["looptone-server"]
