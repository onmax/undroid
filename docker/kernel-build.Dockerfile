# Linux build environment for unkernel's kernel (kernel/build.sh needs a
# Linux host: ELF tools, a case-sensitive file system). Mirrors upstream's
# release CI: Ubuntu 24.04, clang 22 from apt.llvm.org, Zig 0.16, Node 24.
# Every download is pinned by sha256. To bump one, take the new checksum from
# the vendor: ziglang.org/download/index.json, nodejs.org/dist/vX/SHASUMS256.txt,
# and for the LLVM key sha256sum of apt.llvm.org/llvm-snapshot.gpg.key after
# checking its fingerprint (6084 F3CF 814B 57C1 CF12 EFD5 15CF 4D18 AF4F 7421).
FROM ubuntu:24.04
ARG DEBIAN_FRONTEND=noninteractive
ARG TARGETARCH
ARG ZIG_VERSION=0.16.0
ARG NODE_VERSION=24.23.0
ARG LLVM_SIGNER_SHA256=8b2a587ffd672c4687e7581dad4b2f6c1bb2ad6b480cd9771ba2ff48e0b8c75d
RUN apt-get update -q && apt-get install -y -q --no-install-recommends \
      ca-certificates curl gnupg git xz-utils zstd bzip2 gzip tar \
      gcc g++ make cmake ninja-build flex bison bc m4 python3 perl patch \
      e2fsprogs meson pkg-config file rsync \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key > /etc/apt/keyrings/apt.llvm.org.asc \
 && echo "$LLVM_SIGNER_SHA256  /etc/apt/keyrings/apt.llvm.org.asc" | sha256sum -c - \
 && echo "deb [signed-by=/etc/apt/keyrings/apt.llvm.org.asc] http://apt.llvm.org/noble/ llvm-toolchain-noble-22 main" \
      > /etc/apt/sources.list.d/llvm-22.list \
 && apt-get update -q && apt-get install -y -q --no-install-recommends clang-22 lld-22 llvm-22 \
 && rm -rf /var/lib/apt/lists/*
ENV PATH=/usr/lib/llvm-22/bin:/opt/zig:/opt/node/bin:$PATH
RUN case "$TARGETARCH" in \
      amd64) zig_arch=x86_64;  zig_sha=70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00; \
             node_arch=x64;    node_sha=2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369 ;; \
      arm64) zig_arch=aarch64; zig_sha=ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17; \
             node_arch=arm64;  node_sha=2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b ;; \
      *) echo "unsupported TARGETARCH '$TARGETARCH' (build with BuildKit)" >&2; exit 1 ;; \
    esac \
 && zig=zig-$zig_arch-linux-$ZIG_VERSION \
 && curl -fsSLo /tmp/zig.tar.xz https://ziglang.org/download/$ZIG_VERSION/$zig.tar.xz \
 && echo "$zig_sha  /tmp/zig.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/zig.tar.xz -C /opt && mv /opt/$zig /opt/zig \
 && node=node-v$NODE_VERSION-linux-$node_arch \
 && curl -fsSLo /tmp/node.tar.xz https://nodejs.org/dist/v$NODE_VERSION/$node.tar.xz \
 && echo "$node_sha  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /opt && mv /opt/$node /opt/node \
 && rm /tmp/zig.tar.xz /tmp/node.tar.xz
WORKDIR /src
