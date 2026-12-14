# 构建依赖与运行时依赖（BUILD-DEPENDENCIES）

> 适用对象：宝塔面板第三方插件「数据库管理器」（`sql_manager`）的源码构建与官方二进制安装。
> 核对/实测环境：**Debian 13 (trixie) x86_64**，2026-12-14；gcc 14.2.0，cmake 3.31.6，GNU Make 4.4.1，48 核。
> 原则：**必需依赖缺失时直接失败并给出该发行版的手动安装命令；可选依赖单独处理，绝不静默跳过。**

## 1. 结论摘要

| 版本 | 源码构建最低工具链 | Boost | 官方二进制运行时（Debian 13） |
|---|---|---|---|
| 8.0.46 | GCC 10 / Clang 5，C++17；CMake ≥ 3.11.2（Oracle RPM 规范；CMakeLists 自身 3.5.1） | **需要外部 Boost**：`-DDOWNLOAD_BOOST=1 -DWITH_BOOST=<dir>` 或系统 Boost | libaio1t64、libnuma1、libssl3t64、libtinfo6（客户端）等 |
| 8.4.13 | GCC 10 / Clang 12，C++17；CMake ≥ 3.14.6（Oracle RPM 规范） | **不需要**（8.3+ 源码自带 `extra/boost`） | libaio1t64、libnuma1、libtirpc3t64、libssl3t64 (≥3.0)、libmecab2、zlib1g 等 |
| 9.7.4 | 同上 | **不需要** | 8.4 全集 + libcurl4t64（server-core 依赖） |
| 26.10.0 | 同上 | **不需要** | 8.4 全集 + libcurl4t64；`libssl3t64 >= 3.3.0` |

**Debian 13 重点**：运行时库名是 **`libaio1t64`**（不是 `libaio1`）；开发包仍叫 `libaio-dev`；`libssl-dev` 为 OpenSSL 3.5.x；`/usr/lib/x86_64-linux-gnu/libaio.so.1` 由 `libaio1t64` 提供。

## 2. 源码构建的硬性条件

### 2.1 CMake 与编译器

| 项目 | 要求 | 依据 |
|---|---|---|
| CMake（源码自身） | `cmake_minimum_required(VERSION 3.5.1)`；部分子项目要求 3.15.3 | [CMAKE-8.0.46]、[CMAKE-8.4.13]（`CMakeLists.txt`） |
| CMake（Oracle RPM 打包） | 8.0：`cmake >= 3.11.2`；8.4/9.7/26.10：`cmake >= 3.14.6` | [SPEC-8.0]、[SPEC-8.4] 的 `BuildRequires` |
| CMake（Debian/Ubuntu） | `cmake` 无版本约束（Debian 13 实装 3.31.6） | [DEB-CONTROL-8.4]、实测 |
| 编译器 | 8.0：GCC 10 或 Clang 5；8.4/9.7/26.10：GCC 10 或 Clang 12；C++17 | [PREREQ-8.0]、[PREREQ-8.4]、[PREREQ-9.7]、[PREREQ-26.10] |
| make | GNU make 3.75+（建议 4.x） | 同上 |

Debian 13 的 gcc 14.2、cmake 3.31.6 均满足；**不要用 gcc 9 及以下**编译 8.4+（C++17 特性不足）。

### 2.2 Boost（8.0 与 8.4+ 的关键差异）

- **8.0**：需要外部 Boost。MySQL 8.0 手册明确 Boost 是构建必需，使用 `-DWITH_BOOST=<dir>` 指定；也支持 `-DDOWNLOAD_BOOST=1` 让 CMake 下载（该选项在 8.0 手册中默认 `OFF`，超时 `DOWNLOAD_BOOST_TIMEOUT=600` 秒）[PREREQ-8.0]、[CFG-8.0]、[BOOST-CMAKE-8.0]。
- **8.4 / 9.7 / 26.10**：**不再需要外部 Boost**。手册原文：“In MySQL 8.3 and later, these libraries are always bundled with the MySQL source.”[PREREQ-8.4]；源码树 `extra/boost` 存在 [EXTRA-8.4]；8.4 手册的配置选项页已不再出现 `DOWNLOAD_BOOST`（本机核对：8.4 页面无此字符串，8.0 页面有）。
- 因此构建脚本按系列分支：`series == 8.0` 时检查/下载 Boost；`series >= 8.4` 时不传 `-DWITH_BOOST`，也不要安装 `libboost-dev`（装了也无害，但不会用到）。

8.0 示例：

```bash
cmake -S mysql-8.0.46 -B build-8.0.46 \
  -DCMAKE_INSTALL_PREFIX=/www/server/sql_manager/versions/8.0.46 \
  -DDOWNLOAD_BOOST=1 -DWITH_BOOST=/www/server/sql_manager/cache/boost \
  -DWITH_SSL=system -DWITH_NUMA=ON -DWITH_SYSTEMD=ON
cmake --build build-8.0.46 --parallel "$(nproc)"
```

8.4/9.7/26.10 示例（去掉 Boost 两行）：

```bash
cmake -S mysql-8.4.13 -B build-8.4.13 \
  -DCMAKE_INSTALL_PREFIX=/www/server/sql_manager/versions/8.4.13 \
  -DWITH_SSL=system -DWITH_NUMA=ON -DWITH_SYSTEMD=ON
cmake --build build-8.4.13 --parallel "$(nproc)"
```

### 2.3 OpenSSL

- 源码构建默认 `-DWITH_SSL=system`，使用系统 OpenSSL；8.4 手册要求 OpenSSL 1.0.1+（低于 1.0.1 时 CMake 报错）[SSL-8.4]。
- 但 Oracle 官方 8.4/9.7 二进制包实际链接 **OpenSSL 3**：`mysql-community-server-core` 依赖 `libssl3t64 (>= 3.0.0)`；26.10 要求 `libssl3t64 (>= 3.3.0)` [REPO-8.4-PACKAGES]、[REPO-9.7-PACKAGES]、[REPO-26.10-PACKAGES]。
- Debian 13 的 `libssl-dev` 为 **3.5.10**（实测），满足；构建时不需要单独编译 OpenSSL。若目标机 OpenSSL 低于 3.0，建议改用 8.0 或自行提供 OpenSSL 3。

### 2.4 必需库 vs 可选库（源码里已有捆绑副本）

MySQL 源码 `extra/` 自带大量第三方库。以 8.4.13 为例，`extra/` 包含：`abseil boost curl googletest gperftools icu libbacktrace libcbor libedit libfido2 lz4 protobuf rapidjson tirpc unordered_dense xxhash zlib zstd` 等 [EXTRA-8.4]；8.0.46 的 `extra/` **没有 boost**（印证 8.0 需外部 Boost），但同样自带 `icu/lz4/zlib/zstd/libedit/curl/libevent/libfido2/protobuf` 等 [EXTRA-8.0]。

因此：

- **必须由系统提供**：编译器、CMake、make、bison、OpenSSL 开发包、ncurses 开发包、libaio 开发包、libnuma 开发包、libtirpc 开发包 + `rpcgen`（`rpcsvc-proto` 提供）。
- **可选（不装则用源码自带）**：zlib、zstd、lz4、ICU、libedit、libevent、curl、protobuf、fido2 等；只有在显式 `-DWITH_*=system` 时才需要对应 `-dev` 包。**mecab 不随源码捆绑**：启用全文检索解析器时才需要系统 mecab 开发包（Oracle Debian 打包即依赖 `libmecab-dev`）。
- **默认构建不建议开 `-DWITH_*=system`**：多一个系统依赖就多一个版本兼容风险；保持 bundled 最稳，插件只在用户明确要求“使用系统库”时启用。

## 3. Debian/Ubuntu（apt）构建依赖矩阵

| 用途 | 必需性 | apt 包 | 说明 |
|---|---|---|---|
| 编译工具链 | 必需 | `build-essential`（gcc/g++/make/libc-dev） | 8.4+ 需 gcc≥10，Debian 12/13 默认满足 |
| 构建框架 | 必需 | `cmake` | Debian 13 实装 3.31.6 |
| 语法分析器 | 必需 | `bison` | Oracle RPM 要求 ≥3.0.4；Debian 13 为 3.8.2 |
| SSL | 必需 | `libssl-dev` | OpenSSL 3.5.10（trixie） |
| 终端库 | 必需 | `libncurses-dev` | 提供 `libncurses.so` / `libtinfo.so` |
| 异步 I/O | 必需 | `libaio-dev` | 运行时包是 `libaio1t64` |
| NUMA | 必需 | `libnuma-dev` | InnoDB NUMA 支持；8.4 起 `innodb_numa_interleave` 默认 ON |
| RPC | 必需 | `libtirpc-dev`、`rpcsvc-proto` | `rpcgen`；Oracle spec 明确要求 |
| 包配置 | 推荐 | `pkg-config` | Debian 13 由 pkgconf 提供；不是硬门槛 |
| curl | 可选 | `libcurl4-openssl-dev` | `-DWITH_CURL=system` 时需要；Oracle 源码自带 `extra/curl` |
| zlib | 可选 | `zlib1g-dev` | `-DWITH_ZLIB=system`；默认 bundled |
| zstd | 可选 | `libzstd-dev` | `-DWITH_ZSTD=system`；默认 bundled |
| lz4 | 可选 | `liblz4-dev` | `-DWITH_LZ4=system`；默认 bundled |
| ICU | 可选 | `libicu-dev` | 默认 bundled；Debian 13 为 ICU 76.1 |
| libedit | 可选 | `libedit-dev` | 默认 bundled；用 readline 时也可装 `libreadline-dev` |
| libevent | 可选 | `libevent-dev` | 默认 bundled（X Plugin 等） |
| mecab | 可选 | `libmecab-dev` | 全文检索解析器；不随源码捆绑，Oracle Debian 包 Build-Depends 列了此项 |
| FIDO2 | 可选 | `libfido2-dev` | WebAuthn/FIDO2 客户端插件；Oracle spec 在 el8+ 要求 |
| systemd/udev | 可选 | `libsystemd-dev`、`libudev-dev` | `-DWITH_SYSTEMD=ON` 时需要 |
| LDAP/SASL/Kerberos | 可选 | `libldap2-dev`、`libsasl2-dev`、`libkrb5-dev` | 企业认证；Oracle Debian Build-Depends 列了 ldap/sasl |
| protobuf | 可选 | `libprotobuf-dev`、`protobuf-compiler` | 默认 bundled；`-DWITH_PROTOBUF=system` 时需要 |
| Boost | **仅 8.0** | `libboost-dev` | 8.4+ 不需要；8.0 也可用 `-DDOWNLOAD_BOOST=1` 代替 |
| 打包辅助 | 可选 | `perl`、`elfutils`、`patchelf`、`psmisc`、`fakeroot`、`po-debconf`、`dh-apparmor`、`lsb-release`、`libjson-perl` | Oracle Debian 打包链使用；插件自建包时按需 |
| 解压/工具 | 推荐 | `file`、`xz-utils`、`ca-certificates`、`curl` | 下载与校验 |

> 说明：`libncurses5-dev` 是 Oracle `control.in` 里的旧写法；Debian 12/13 用 `libncurses-dev` 即可（提供 ncurses6）。`libmecab-dev` 在 Oracle 8.4 的 `Build-Depends` 中出现 [DEB-CONTROL-8.4]。

### 3.1 本次真实安装命令

以下命令在 Debian 13 上真实执行（2026-12-14，root）：

```bash
apt-get update -qq
apt-get install -y --no-install-recommends \
  build-essential cmake pkg-config bison libssl-dev libncurses-dev \
  libaio-dev libnuma-dev libtirpc-dev rpcsvc-proto libcurl4-openssl-dev \
  zlib1g-dev libzstd-dev liblz4-dev libicu-dev libevent-dev libedit-dev \
  libmecab-dev libfido2-dev libsystemd-dev libldap2-dev libsasl2-dev \
  libkrb5-dev libreadline-dev libprotobuf-dev protobuf-compiler libboost-dev \
  libjson-perl patchelf po-debconf psmisc fakeroot elfutils lsb-release \
  libudev-dev perl python3 file xz-utils
```

## 4. RHEL 系（dnf/yum）构建依赖矩阵

依据 Oracle 官方 RPM spec 的 `BuildRequires` [SPEC-8.4]、[SPEC-8.0]：

| 用途 | 包名（el8/el9，dnf） | 备注 |
|---|---|---|
| 编译工具链 | `gcc`、`gcc-c++`、`make` | el8/el9 官方 spec 还会用 `gcc-toolset-12-*` |
| 构建框架 | `cmake >= 3.14.6`（8.4+）；8.0 为 `cmake >= 3.11.2` | el7 用 `cmake3` |
| 语法分析 | `bison >= 3.0.4` | |
| SSL | `openssl-devel` | 26.10 仍要求 OpenSSL 3.x |
| 终端 | `ncurses-devel` | |
| 异步 I/O | `libaio-devel` | |
| NUMA | `numactl-devel` | |
| RPC | `libtirpc-devel`、`rpcgen` | rpcgen 必须装；否则 xcom 编译会静默失败 |
| curl | `libcurl-devel` | |
| zlib | `zlib-devel` | |
| Kerberos/SASL/LDAP | `krb5-devel`、`cyrus-sasl-devel`、`openldap-devel` | |
| systemd/udev | `systemd`、`systemd-devel`、`libudev-devel` | spec 要求 `pkgconfig(systemd)` |
| FIDO2 | `libfido2-devel` | el8+ |
| 打包/调试 | `perl`、`elfutils`、`dwz`、`patchelf`、`annobin-*` | el9 的 annobin 由 gcc-toolset-12 提供 |
| Boost | `boost-devel`（仅 8.0，且仅在用系统 Boost 时） | 8.4+ 用源码自带 boost，不需要；8.0 也可 `-DDOWNLOAD_BOOST=1` |

命令示例（RHEL 8/9、Rocky、Alma、CentOS Stream）：

```bash
dnf install -y gcc gcc-c++ make cmake bison \
  openssl-devel ncurses-devel libaio-devel numactl-devel \
  libtirpc-devel rpcgen libcurl-devel zlib-devel \
  krb5-devel cyrus-sasl-devel openldap-devel \
  systemd systemd-devel libudev-devel libfido2-devel \
  perl elfutils dwz patchelf
```

CentOS 7 / RHEL 7（yum）已 EOL，不建议用于新装；只建议给存量 8.0 环境使用，且需要 `cmake3`、`devtoolset-*`。**本机是 Debian，RHEL 矩阵为计划级核对（来自 Oracle spec），未在 RHEL 实机跑完整构建。**

## 5. 发行版自动识别与“缺包即失败”

### 5.1 识别

```bash
detect_family() {
  . /etc/os-release
  local id="${ID:-} ${ID_LIKE:-}"
  case "$id" in
    *debian*|*ubuntu*) echo apt ;;
    *rhel*|*fedora*|*centos*|*rocky*|*almalinux*|*ol*)
      if command -v dnf >/dev/null 2>&1; then echo dnf; else echo yum; fi ;;
    *) echo "unsupported:${PRETTY_NAME:-unknown}" ;;
  esac
}
```

- `apt`：Debian 9–13、Ubuntu 18.04–24.04（以及衍生版）；
- `dnf`：RHEL 8/9、Rocky、Alma、CentOS Stream 8/9、Oracle Linux 8/9；
- `yum`：RHEL/CentOS 7（EOL，仅存量 8.0）；
- 其它（apk、zypper、pacman）→ **明确报“不支持的发行版”并退出**，不猜包名。

### 5.2 安装策略（严格模式）

```bash
set -euo pipefail
required=(build-essential cmake bison libssl-dev libncurses-dev libaio-dev \
          libnuma-dev libtirpc-dev rpcsvc-proto)
missing=()
for b in cmake gcc g++ make bison; do command -v "$b" >/dev/null || missing+=("$b"); done
if ((${#missing[@]})); then
  echo "缺少构建工具: ${missing[*]}" >&2; exit 20
fi
if ! apt-get install -y --no-install-recommends "${required[@]}" >/tmp/sm-deps.log 2>&1; then
  echo "构建依赖安装失败，日志: /tmp/sm-deps.log" >&2
  grep -E 'E:|Unable to locate package' /tmp/sm-deps.log >&2 || true
  exit 21
fi
# 可选包单独装；失败只记录，不阻断
for p in libzstd-dev liblz4-dev libicu-dev libedit-dev libevent-dev; do
  apt-get install -y --no-install-recommends "$p" || echo "可选依赖缺失: $p" >>/tmp/sm-deps-optional.log
done
```

要点：

- 必需包用 `set -e` + 显式 `exit 20/21`，**不能** `|| true`；
- 失败日志必须包含 `apt/dnf` 的原始错误与手动修复命令；
- 安装后做二次验证：`cmake --version`、`gcc -dumpversion`、`pkg-config --modversion openssl`、`test -f /usr/include/numa.h`；
- 插件 `deps_probe` 的返回结构与 `docs/API.md` 一致：`platform{id,ver,family}`、`required[{pkg,state}]`、`missing[]`、`plan[{cmd,packages}]`、`toolchain{}`；缺包时 `ok:false` 且 `blockers` 非空。

## 6. 官方二进制安装的运行时依赖（Debian 13 最小集）

### 6.1 Oracle DEB 包声明的依赖（权威）

`mysql-community-server-core` 的 `Depends`（来自 repo.mysql.com）：

| 依赖 | 8.4.13 | 9.7.4 | 26.10.0 | Debian 13 提供者 |
|---|---|---|---|---|
| libaio1t64 | ≥0.3.93 | ≥0.3.93 | ≥0.3.93 | `libaio1t64` |
| libc6 | ≥2.38 | ≥2.38 | ≥2.38 | `libc6` 2.41 |
| libgcc-s1 | ≥4.2 | ≥4.2 | ≥4.2 | `libgcc-s1` |
| libmecab2 | ≥0.996 | ≥0.996 | ≥0.996 | `libmecab2` |
| libnuma1 | ≥2.0.11 | ≥2.0.11 | ≥2.0.11 | `libnuma1` |
| libssl3t64 | ≥3.0.0 | ≥3.0.0 | **≥3.3.0** | `libssl3t64` 3.5.10 |
| libstdc++6 | ≥14 | ≥14 | ≥14 | `libstdc++6` 14.2 |
| libtirpc3t64 | ≥1.0.2 | ≥1.0.2 | ≥1.0.2 | `libtirpc3t64` |
| zlib1g | ≥1.2.11 | ≥1.2.11 | ≥1.2.11 | `zlib1g` |
| libcurl4t64 | — | 依赖 | 依赖 | `libcurl4t64` |
| mysql-community-client-plugins | — | 依赖 | 依赖 | 同仓库包 |

`mysql-community-client-core` 额外依赖 `libtinfo6 (>= 6)` [REPO-8.4-PACKAGES]；tarball 的 `mysql` 客户端还链接 `libncurses.so.6`。

**最小安装命令（Debian 13，只装运行时，不装 mysql-server 本体）**：

```bash
apt-get install -y libaio1t64 libnuma1 libtinfo6 libssl3t64 \
  libtirpc3t64 libmecab2 libcurl4t64 zlib1g libstdc++6
```

### 6.2 tarball 实测的链接库（ldd）

用 8.4.13、8.0.46 的 minimal tarball 在本机解压后实测：

| 二进制 | 关键系统库 | 结论 |
|---|---|---|
| 8.4.13 `bin/mysqld` | `libaio.so.1`、`libnuma.so.1`、`libstdc++.so.6`、`libc.so.6`；OpenSSL/protobuf 用包内 `lib/private` | 需要 `libaio1t64` + `libnuma1`；SSL/protobuf 自带 |
| 8.4.13 `bin/mysql` | `libncurses.so.6`、`libtinfo.so.6`、`libssl.so.3`（包内 private） | 需要 `libtinfo6`（含 ncurses6） |
| 8.0.46 `bin/mysqld` | `libaio.so.1`、`libnuma.so.1`、`libstdc++.so.6`、`libc.so.6` | 链接库齐全；本次仅验证 `--version`，未初始化数据目录 |
| 8.0.46 `bin/mysql` | `libncurses.so.5`、`libtinfo.so.5` **not found**（Debian 13 只有 .6） | **8.0.46 minimal tarball 的客户端在 trixie 上不可直接运行**；服务端可跑，客户端请用 8.4+ 或系统客户端/全量包 |

实测输出：

```text
$ ./mysql-8.4.13-linux-glibc2.28-x86_64-minimal/bin/mysqld --version
mysqld  Ver 8.4.13 for Linux on x86_64 (MySQL Community Server - GPL)
$ ./mysql-8.0.46-linux-glibc2.17-x86_64-minimal/bin/mysqld --version
mysqld  Ver 8.0.46 for Linux on x86_64 (MySQL Community Server - GPL)
```

> 8.0.46 全量 tarball 是否也链接 ncurses5，本次未下载全量包验证（8.0 包已在 EOL 后，建议用 8.4 客户端连接）。

## 7. 实测记录：Debian 13 真实 apt 安装

### 7.1 命令与环境

- 时间：2026-12-14 13:37（Asia/Shanghai）；
- 系统：Debian GNU/Linux 13 (trixie)，`VERSION_ID=13`，x86_64；
- 内核/工具链：gcc 14.2.0，cmake 3.31.6，GNU Make 4.4.1，48 核；
- 镜像源：[腾讯 Debian 镜像](https://mirrors.tencent.com/debian)（trixie/main）；
- 完整日志：`/tmp/apt-build-deps.log`（仓库外临时文件，未提交）。
- 未安装数据库本体：`dpkg -l | grep -E 'mysql-server|mysql-community-server|mariadb-server'` 实测无匹配（脚本打印 `NO_MYSQL_SERVER_PACKAGES`），本次只装构建/运行依赖。

### 7.2 输出摘要（真实）

```text
The following NEW packages will be installed:
  elfutils intltool-debian libaio-dev libasm1t64 libboost-dev libboost1.83-dev
  libbsd-dev libdebuginfod-common libdebuginfod1t64 libdw1t64 libedit-dev
  libfido2-dev libjson-c5 libjson-perl libldap2-dev liblz4-dev libmd-dev
  libmecab-dev libmecab2 libnuma-dev libprotobuf-dev libprotobuf-lite32t64
  libprotobuf32t64 libprotoc32t64 libtirpc-dev libudev-dev libxxhash-dev
  patchelf pkg-config po-debconf protobuf-compiler
0 upgraded, 31 newly installed, 0 to remove and 0 not upgraded.
Need to get 17.1 MB of archives.
After this operation, 195 MB of additional disk space will be used.
Fetched 17.1 MB in 8s (2,074 kB/s)
== exit=0 ==
```

其余包（build-essential、cmake、bison、libssl-dev、libncurses-dev、libcurl4-openssl-dev、zlib1g-dev、libicu-dev、libevent-dev、libkrb5-dev、libsasl2-dev、libsystemd-dev、libreadline-dev、rpcsvc-proto 等）本机已装，未重复下载。

### 7.3 `dpkg` 版本证据（关键包）

| 包 | 版本 |
|---|---|
| build-essential | 12.12 |
| cmake | 3.31.6-2 |
| bison | 2:3.8.2+dfsg-1+b2 |
| libssl-dev | 3.5.10-1~deb13u1 |
| libncurses-dev | 6.5+20250216-2 |
| libaio-dev | 0.3.113-8+b1 |
| libnuma-dev | 2.0.19-1 |
| libtirpc-dev | 1.3.6+ds-1 |
| rpcsvc-proto | 1.4.3-1 |
| libzstd-dev | 1.5.7+dfsg-1+deb13u1 |
| liblz4-dev | 1.10.0-4 |
| libicu-dev | 76.1-4 |
| libboost-dev | 1.83.0.2+b2 |
| libmecab-dev | 0.996-15.1+b6 |
| libfido2-dev | 1.15.0-1+b1 |
| libsystemd-dev | 257.13-1~deb13u1 |
| libldap2-dev | 2.6.10+dfsg-1 |
| libsasl2-dev | 2.1.28+dfsg1-9 |
| libkrb5-dev | 1.21.3-5+deb13u2 |
| protobuf-compiler | 3.21.12-11+deb13u1 |
| pkg-config | 1.8.1-4 |
| perl | 5.40.1-6+deb13u1 |
| python3 | 3.13.5-1 |

运行时库（独立核对）：`libaio1t64 0.3.113-8+b1`、`libnuma1 2.0.19-1`、`libtinfo6 6.5+20250216-2`、`libssl3t64 3.5.10-1~deb13u1`、`libstdc++6 14.2.0-19`、`libc6 2.41-12+deb13u6`。

## 8. ARM 与其他架构

| 架构 | 官方 tarball | Oracle APT 仓库 | 说明 |
|---|---|---|---|
| x86_64 | 8.0/8.4/9.7/26.10 均有 | 支持（`Packages` 的 `Architecture: amd64`） | 本机架构 |
| aarch64 | 8.4.13（823,781,920 B）、9.7.4（977,757,720 B）、26.10.0（1,159,877,180 B）实测 200 | **Release 的 `Architectures: amd64`，仓库不提供 arm64 DEB** [REPO-RELEASE] | ARM 上走 tarball 或源码 |
| 其他（i686、ppc64le 等） | 本次未验证 | 不提供 | 只能源码构建；需自行确认平台支持 |

**glibc 不足的降级方案**：

- glibc ≥ 2.28：优先官方 tarball（8.4/9.7/26.10）；
- 2.17 ≤ glibc < 2.28：用 **8.0 的 glibc2.17 tarball**（8.0 仍可从 `Downloads/MySQL-8.0/` 下载，见 MYSQL-VERSIONS.md），或源码构建；
- glibc < 2.17 / 旧架构：源码构建（GCC 10+ 可用 devtoolset/gcc-toolset 提供；8.4+ 需要 C++17）；不要强行用新 glibc 的二进制。
- **判断命令**：`ldd --version | head -1`；`objdump -T bin/mysqld | grep -oE 'GLIBC_[0-9.]+' | sort -V | tail -1`（实测 8.4.13 为 `GLIBC_2.28`）。

## 9. 构建后验证与失败处理

| 检查 | 命令 | 期望 |
|---|---|---|
| 版本 | `bin/mysqld --version` | 与目标版本一致（三段） |
| 精确版本 | `bin/mysqld --version-with-update`（8.4.13/9.7.4/26.10+） | 四段 `MAJOR.MINOR.PATCH.UPDATE` |
| 链接库 | `ldd bin/mysqld \| grep 'not found'` | 无输出 |
| 安装目录 | `bin/mysqld --basedir=... --initialize-insecure`（临时 datadir） | 初始化成功、无缺库 |
| CMake 缓存 | `CMakeCache.txt` 中 `WITH_SSL`、`WITH_BOOST`、`CMAKE_CXX_COMPILER` | 与计划一致 |
| 依赖探测 | 插件 `deps_probe` | `ok:true`，`missing:[]` |

失败策略：

- 必需依赖缺失 → **构建前失败**，错误信息包含缺失包与 `apt/dnf` 手动命令；
- 可选依赖缺失 → 记录并继续（使用 bundled 版本），但若用户显式 `-DWITH_*=system` 则改为失败；
- 下载失败 → 校验 HTTP 状态码/大小/魔数，回退 `archives` 或源码/RPM/DEB，不静默跳过；
- 构建失败 → 保留 `CMakeCache.txt`、`CMakeError.log`、`CMakeOutput.log` 和末尾 200 行日志，供 `job_log` 查看。

## 10. 参考来源

以下为正文引用标签的 Markdown 链接定义（reference links），正文中的 `[标签]` 会渲染为可点击链接。

[PREREQ-8.0]: https://docs.oracle.com/cd/E17952_01/mysql-8.0-en/source-installation-prerequisites.html "Source Installation Prerequisites（8.0）"
[PREREQ-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/source-installation-prerequisites.html "Source Installation Prerequisites（8.4）"
[PREREQ-9.7]: https://docs.oracle.com/cd/E17952_01/mysql-9.7-en/source-installation-prerequisites.html "Source Installation Prerequisites（9.7）"
[PREREQ-26.10]: https://docs.oracle.com/cd/E17952_01/mysql-26.10-en/source-installation-prerequisites.html "Source Installation Prerequisites（26.10）"
[SSL-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/source-ssl-library-configuration.html "Configuring SSL Library Support（8.4）"
[CFG-8.0]: https://docs.oracle.com/cd/E17952_01/mysql-8.0-en/source-configuration-options.html "MySQL Source-Configuration Options（8.0，DOWNLOAD_BOOST）"
[BOOST-CMAKE-8.0]: https://github.com/mysql/mysql-server/blob/mysql-8.0.46/cmake/boost.cmake "cmake/boost.cmake（8.0.46）"
[CMAKE-8.0.46]: https://github.com/mysql/mysql-server/blob/mysql-8.0.46/CMakeLists.txt "CMakeLists.txt（8.0.46，cmake_minimum_required 3.5.1）"
[CMAKE-8.4.13]: https://github.com/mysql/mysql-server/blob/mysql-8.4.13/CMakeLists.txt "CMakeLists.txt（8.4.13）"
[EXTRA-8.0]: https://github.com/mysql/mysql-server/tree/mysql-8.0.46/extra "源码 extra/（8.0.46，无 boost）"
[EXTRA-8.4]: https://github.com/mysql/mysql-server/tree/mysql-8.4.13/extra "源码 extra/（8.4.13，含 boost）"
[DEB-CONTROL-8.4]: https://github.com/mysql/mysql-server/blob/mysql-8.4.13/packaging/deb-in/control.in "Debian control.in（8.4.13 Build-Depends）"
[DEB-CONTROL-8.0]: https://github.com/mysql/mysql-server/blob/mysql-8.0.46/packaging/deb-in/control.in "Debian control.in（8.0.46）"
[SPEC-8.0]: https://github.com/mysql/mysql-server/blob/mysql-8.0.46/packaging/rpm-oel/mysql.spec.in "RPM spec（8.0.46 BuildRequires，cmake>=3.11.2）"
[SPEC-8.4]: https://github.com/mysql/mysql-server/blob/mysql-8.4.13/packaging/rpm-oel/mysql.spec.in "RPM spec（8.4.13 BuildRequires，cmake>=3.14.6）"
[REPO-8.4-PACKAGES]: https://repo.mysql.com/apt/debian/dists/trixie/mysql-8.4-lts/binary-amd64/Packages "APT Packages（trixie/8.4-lts，含 Depends/SHA256）"
[REPO-9.7-PACKAGES]: https://repo.mysql.com/apt/debian/dists/trixie/mysql-9.7-lts/binary-amd64/Packages "APT Packages（trixie/9.7-lts）"
[REPO-26.10-PACKAGES]: https://repo.mysql.com/apt/debian/dists/trixie/mysql-innovation/binary-amd64/Packages "APT Packages（trixie/innovation）"
[REPO-RELEASE]: https://repo.mysql.com/apt/debian/dists/trixie/Release "APT Release（Architectures: amd64）"
[CDN-8.4.13]: https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz
[CDN-8.4.13-MIN]: https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.13-linux-glibc2.28-x86_64-minimal.tar.xz
[CDN-8.0.46-MIN]: https://cdn.mysql.com/Downloads/MySQL-8.0/mysql-8.0.46-linux-glibc2.17-x86_64-minimal.tar.xz
[BINARY-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/binary-installation.html "Installing MySQL on Unix/Linux Using Generic Binaries"
[DEBIAN-LIBAIO]: https://packages.debian.org/trixie/libaio1t64 "Debian 包索引 libaio1t64"

> 未验证项：RHEL 实机安装/构建（本机无 RHEL/Docker）；8.0.46 全量 tarball 的 ncurses5 依赖；ARM 实机运行；9.7/26.10 minimal tarball 是否存在。
