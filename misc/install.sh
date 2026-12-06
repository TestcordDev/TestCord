#!/bin/bash
# Originally from Equicord/Vencord; rewritten by PhoenixAceVFX.
# Modified for Testcord by Su6o and contributors.
set -euo pipefail
umask 077

# ponytail: assets share SHA256SUMS' directory; use the API if layouts diverge.
# Pin that directory after resolving GitLab's stable latest download route.
RELEASE_URL="https://git.testcord.dev/testcord-devs/testcordinstaller/-/releases/permalink/latest/downloads"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/testcord/Installer"
DEBUG=false
error() { printf 'Error: %s\n' "$*" >&2; exit 1; }
download() {
    curl --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 15 --max-time 120 --retry 2 \
        -H 'Cache-Control: no-cache' -A 'TestCordInstallerLauncher' "$@"
}
file_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1";
    else shasum -a 256 "$1"; fi | awk '{ print $1 }'
}

installer_filename() {
    local os cpu libc=""
    case "$(uname -s)" in
        Linux) os=linux; case "$(ldd --version 2>&1 || true)" in *musl*) libc=-musl;; esac;;
        Darwin) os=macos;;
        *) error "Unsupported OS: $(uname -s)";;
    esac
    case "$(uname -m)" in
        x86_64|amd64) cpu=x64;;
        i?86) cpu=x86;;
        aarch64|arm64) cpu=arm64;;
        armv7*) cpu=armv7;;
        armv6*) cpu=armv6;;
        riscv64|s390x|loongarch64) cpu=$(uname -m);;
        ppc64le) cpu=powerpc64le;;
        *) error "Unsupported architecture: $(uname -m)";;
    esac
    printf 'testaller-%s%s-%s-cli\n' "$os" "$libc" "$cpu"
}

ensure_asset() {
    local name="$1" expected actual="" destination="$CACHE_DIR/$1"
    expected=$(awk -v name="$name" '$2 == name || $2 == "*" name { print tolower($1) }' "$stage/SHA256SUMS")
    [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || error "No unambiguous SHA-256 for $name"
    [[ ! -d "$destination" ]] || error "Cache path is a directory: $destination"
    if [[ -f "$destination" && ! -L "$destination" ]]; then actual=$(file_sha256 "$destination"); fi
    if [[ "$actual" != "$expected" ]]; then
        download "$asset_base/$name" -o "$stage/$name" || error "Failed downloading $name; old cache preserved"
        actual=$(file_sha256 "$stage/$name")
        [[ "$actual" == "$expected" ]] || error "SHA-256 mismatch for $name; old cache preserved"
        chmod 755 "$stage/$name"
        mv -f -- "$stage/$name" "$destination"
    fi
    chmod 755 "$destination"
    printf 'Verified %s: %s\n' "$name" "$expected"
}

if [[ "${1:-}" == -debug ]]; then DEBUG=true; shift; fi
[[ "$(id -u)" != 0 ]] || error "Run this script as a normal user, not root"
command -v curl >/dev/null 2>&1 || error "curl is required"
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || error "sha256sum or shasum is required"
filename=$(installer_filename)
mkdir -p "$CACHE_DIR"
stage=$(mktemp -d "$CACHE_DIR/.download.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
checksum_url=$(download "$RELEASE_URL/SHA256SUMS" -o "$stage/SHA256SUMS" -w '%{url_effective}') \
    || error "Cannot resolve current installer release; refusing to run an old cache"
case "$checksum_url" in https://*/SHA256SUMS) asset_base=${checksum_url%/SHA256SUMS};; *) error "Invalid checksum download URL";; esac
if $DEBUG; then printf 'Release snapshot: %s\n' "$asset_base"; fi
ensure_asset "$filename"
if [[ "$filename" == testaller-linux-x64-cli ]]; then ensure_asset libtestcord_phoenix.so; fi
INSTALLER_PATH="$CACHE_DIR/$filename"
printf 'Installer executable: %s\n' "$INSTALLER_PATH"
if [[ "${1:-}" == --installer-version ]]; then
    [[ $# -eq 1 ]] || error "--installer-version cannot be combined with installation arguments"
    "$INSTALLER_PATH" --version
else
    privilege=""
    for cmd in sudo doas; do
        if command -v "$cmd" >/dev/null 2>&1; then privilege=$cmd; break; fi
    done
    [[ -n "$privilege" ]] || error "sudo or doas is required for installation"
    "$privilege" "$INSTALLER_PATH" "$@"
fi
