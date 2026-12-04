# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# The Rust images of the gates (ADR 0018, section 8): a base image pinned by digest in
# scripts/ci-local.sh (the single source of the pins), plus the components the stages need,
# rustfmt, clippy and llvm-tools, added for the base's own toolchain. RUSTUP_TOOLCHAIN names that
# toolchain, so a rust-toolchain.toml never makes a stage download another one: the MSRV image
# runs 1.85.1, the stable image its own version. `scripts/ci-local.sh install` builds both, with
# network; every other stage runs them with --network=none.
ARG BASE
FROM ${BASE}
ARG TOOLCHAIN
RUN rustup component add --toolchain "${TOOLCHAIN}" rustfmt clippy llvm-tools
ENV RUSTUP_TOOLCHAIN=${TOOLCHAIN}
