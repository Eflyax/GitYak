#!/usr/bin/env bash
# Installs (or updates) GitYak on Ubuntu / Debian:
#
#   curl -fsSL https://gityak.com/install.sh | bash
#
# Reads the latest release from https://gityak.com/releases/latest.json, picks the package
# for this system (the Ubuntu 20.04 build on systems with glibc older than 2.35), checks its
# SHA-256 and installs it with apt, which also installs git and the SSH client when missing.
#
# GITYAK_PLATFORM=linux-x64 or linux-x64-focal overrides the choice of package.
#
# Everything runs inside main(), called on the last line: a download cut short never runs
# half a script.

set -euo pipefail

MANIFEST_URL="https://gityak.com/releases/latest.json"

say() {
	printf '\033[1m==>\033[0m %s\n' "$*"
}

fail() {
	printf '\033[31mError:\033[0m %s\n' "$*" >&2
	exit 1
}

# Downloads $1 to the file $2.
fetch() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"
	elif command -v wget >/dev/null 2>&1; then
		wget -q --https-only -O "$2" "$1"
	else
		fail "Neither curl nor wget is installed."
	fi
}

# The package for this system: the Ubuntu 20.04 build where glibc is older than 2.35
# (Ubuntu 20.04, Linux Mint 20, Debian 11), the regular one otherwise.
detect_platform() {
	if [[ -n "${GITYAK_PLATFORM:-}" ]]; then
		echo "$GITYAK_PLATFORM"

		return
	fi

	local glibc major minor
	glibc="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')"
	major="${glibc%%.*}"
	minor="${glibc#*.}"
	minor="${minor%%.*}"

	if [[ -n "$major" && -n "$minor" ]] && (( major < 2 || (major == 2 && minor < 35) )); then
		echo "linux-x64-focal"
	else
		echo "linux-x64"
	fi
}

# Prints "<field> <value>" for the file, url and sha256 of the asset for platform $2 in the
# manifest $1 (pretty-printed JSON, one field per line).
asset_fields() {
	awk -v platform="$2" '
		$0 ~ "\"platform\": *\"" platform "\"" { inside = 1; next }
		inside && /^[[:space:]]*}/ { exit }
		inside && match($0, /"(file|url|sha256)": *"[^"]*"/) {
			field = substr($0, RSTART, RLENGTH)
			split(field, parts, "\"")
			print parts[2], parts[4]
		}
	' "$1"
}

main() {
	[[ "$(uname -s)" == "Linux" ]] || fail "This installer is for Linux. Download GitYak for your system at https://gityak.com/#download"
	command -v dpkg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1 \
		|| fail "apt and dpkg are needed: this installer is for Ubuntu, Debian and their derivatives."

	local arch
	arch="$(dpkg --print-architecture)"
	[[ "$arch" == "amd64" ]] || fail "GitYak is built for 64-bit x86 (amd64) only, this system is $arch."

	local sudo=""

	if [[ "$(id -u)" -ne 0 ]]; then
		command -v sudo >/dev/null 2>&1 || fail "Run this as root, or install sudo."
		sudo="sudo"
	fi

	local platform tmp
	platform="$(detect_platform)"
	tmp="$(mktemp -d)"
	# apt reads the package as the unprivileged _apt user.
	chmod 755 "$tmp"
	# Expanded now: the trap runs after main() has returned and its locals are gone.
	# shellcheck disable=SC2064
	trap "rm -rf '$tmp'" EXIT

	say "Looking up the latest GitYak release"
	fetch "$MANIFEST_URL" "$tmp/latest.json"

	local version file="" url="" sha256=""
	version="$(awk -F'"' '/^[[:space:]]*"version":/ {print $4; exit}' "$tmp/latest.json")"

	while read -r field value; do
		case "$field" in
			file) file="$value" ;;
			url) url="$value" ;;
			sha256) sha256="$value" ;;
		esac
	done < <(asset_fields "$tmp/latest.json" "$platform")

	[[ -n "$file" && -n "$url" && -n "$sha256" ]] || fail "GitYak $version has no $platform package."
	[[ "$url" == https://* ]] || fail "Refusing to download from $url"
	[[ "$file" =~ ^[A-Za-z0-9._-]+\.deb$ ]] || fail "Unexpected package name: $file"

	say "Downloading $file"
	fetch "$url" "$tmp/$file"
	chmod 644 "$tmp/$file"

	say "Checking the SHA-256 checksum"
	echo "$sha256  $tmp/$file" | sha256sum -c --status - || fail "The checksum of $file does not match the release."

	say "Installing GitYak $version (sudo may ask for your password)"
	$sudo apt-get update
	$sudo apt-get install -y "$tmp/$file"

	say "GitYak $version is installed. Start it from your application menu."
}

main "$@"
