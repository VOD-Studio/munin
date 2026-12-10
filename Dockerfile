# syntax=docker/dockerfile:1
FROM docker.io/library/rust:1.100.1-trixie@sha256:df62ac7989cb1de3fe91497ed50fdb5148534baafcb75bdabef0a5f7b965f7a2 AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock build.rs ./
COPY src/ src/
COPY migrations/ migrations/
COPY scripts/cargo-cn.toml /tmp/cargo-cn.toml

ARG TARGETARCH
ARG CN_MIRROR=false
# Cargo's cached app fingerprint can outlive the timestamps of a new build context.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=munin-target-${TARGETARCH},target=/app/target,sharing=locked \
    if [ "$CN_MIRROR" = true ]; then cp /tmp/cargo-cn.toml /usr/local/cargo/config.toml; fi \
    && cargo clean --locked --release -p munin \
    && cargo build --locked --release --bin munin \
    && install -D -m 0755 target/release/munin /out/munin

FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
COPY --from=build /out/munin /usr/local/bin/munin
ENV MUNIN_PUBLIC_BIND=0.0.0.0:8080 \
    MUNIN_INTERNAL_BIND=127.0.0.1:8081
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/munin"]
CMD ["serve"]
