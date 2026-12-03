#!/bin/sh
# smtp-tester one-command runner for Linux and macOS (amd64 / arm64).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.sh \
#     | sh -s -- --host=smtp.example.com --sender=me@example.com --receiver=you@example.com
#
# Downloads the matching prebuilt binary from the rolling "latest" release into
# a fresh temporary directory, verifies its SHA-256 checksum, runs it with the
# arguments you pass, and removes the temporary directory afterwards.
#
# Environment:
#   SMTP_PASSWORD         Password for SMTP AUTH. Preferred over --password,
#                         because stdin is already used by the piped script.
#   SMTP_TESTER_BASE_URL  Override the download base URL (testing hook).
#                         Default:
#                         https://github.com/nooblk-98/smtp-tester/releases/download/latest
#                         https:// is always allowed. http:// is allowed only for
#                         loopback hosts (127.0.0.1, localhost, [::1]).
#
# Everything runs inside main(), so a truncated download cannot execute a
# half-written script.

set -u

DEFAULT_BASE_URL="https://github.com/nooblk-98/smtp-tester/releases/download/latest"

say() {
    printf '%s\n' "smtp-tester: $*" >&2
}

die() {
    say "$*"
    exit 1
}

# Print the asset name for this platform.
detect_asset() {
    os=$(uname -s 2>/dev/null || echo unknown)
    arch=$(uname -m 2>/dev/null || echo unknown)

    case "$os" in
        Linux)  goos=linux ;;
        Darwin) goos=darwin ;;
        *) die "unsupported operating system '$os' (supported: Linux, macOS)" ;;
    esac

    case "$arch" in
        x86_64|amd64)   goarch=amd64 ;;
        arm64|aarch64)  goarch=arm64 ;;
        *) die "unsupported CPU architecture '$arch' (supported: x86_64/amd64, arm64/aarch64)" ;;
    esac

    printf 'smtp-tester-%s-%s\n' "$goos" "$goarch"
}

# Print the SHA-256 of a file with whatever tool this platform ships.
sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    elif command -v openssl >/dev/null 2>&1; then
        openssl dgst -sha256 "$1" | awk '{print $NF}'
    else
        die "no SHA-256 tool found (need sha256sum, shasum, or openssl)"
    fi
}

# Print the expected hash for $2 from the SHA256SUMS file $1.
# Exits non-zero when the asset is not listed, so callers fail closed.
expected_sha256() {
    awk -v want="$2" '
        {
            name = $2
            sub(/\r$/, "", name)
            sub(/^\*/, "", name)
            if (name == want) {
                print $1
                found = 1
                exit
            }
        }
        END { exit(found ? 0 : 1) }
    ' "$1"
}

# Print the lower-cased scheme of an absolute URL.
url_scheme() {
    printf '%s' "${1%%://*}" | tr '[:upper:]' '[:lower:]'
}

# Print the host of an absolute URL (no port), or "invalid".
# Rejects userinfo so http://localhost@evil.com cannot pass as loopback.
url_host() {
    printf '%s\n' "$1" | awk '
        {
            url = $0
            sub(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "", url)
            sub(/[\/?#].*$/, "", url)
            if (url == "") { print "invalid"; exit }
            if (url ~ /@/) { print "userinfo"; exit }
            if (substr(url, 1, 1) == "[") {
                i = index(url, "]")
                if (i == 0) { print "invalid"; exit }
                host = substr(url, 1, i)
                rest = substr(url, i + 1)
                if (rest != "" && rest !~ /^:[0-9]+$/) { print "invalid"; exit }
                print tolower(host)
                exit
            }
            n = split(url, parts, ":")
            if (n == 1) { print tolower(url); exit }
            if (n == 2 && parts[2] ~ /^[0-9]+$/) { print tolower(parts[1]); exit }
            print "invalid"
        }
    '
}

# Print $1 with any userinfo (user:pass@) removed from the authority.
redact_url() {
    printf '%s\n' "$1" | sed -E 's#^([A-Za-z][A-Za-z0-9+.-]*://)[^/?#]*@#\1#'
}

# Exit unless $1 is an absolute https:// URL, or an http:// URL on a loopback
# host (127.0.0.1, localhost, [::1]). Userinfo is never allowed.
require_safe_base_url() {
    url=$1
    case "$url" in
        *://*) : ;;
        *) die "SMTP_TESTER_BASE_URL must be an absolute https:// URL (or http:// for loopback testing)" ;;
    esac
    case "$url" in
        *\?*|*#*) die "SMTP_TESTER_BASE_URL must not contain a query or fragment" ;;
    esac

    scheme=$(url_scheme "$url")
    host=$(url_host "$url")
    case "$host" in
        invalid) die "invalid SMTP_TESTER_BASE_URL: $(redact_url "$url")" ;;
        userinfo) die "credentials (user:pass@) are not allowed in SMTP_TESTER_BASE_URL" ;;
    esac

    case "$scheme" in
        https) : ;;
        http)
            case "$host" in
                127.0.0.1|localhost|\[::1\]) : ;;
                *) die "http:// is only allowed for loopback hosts (127.0.0.1, localhost, [::1]); refusing $(redact_url "$url")" ;;
            esac
            say "warning: using non-HTTPS loopback base URL $(redact_url "$url")"
            ;;
        *)
            die "SMTP_TESTER_BASE_URL must be https:// (http:// only for loopback testing)"
            ;;
    esac
}

# Download an http:// or https:// URL, following redirects manually.
# Policy "https": every request and redirect must stay https://.
# Policy "http-loopback": every request and redirect must stay http:// on a
# loopback host. Userinfo is rejected before any request.
download_with_redirects() {
    url=$1
    out=$2
    policy=$3
    current=$url
    hops=0
    max_hops=10

    while [ "$hops" -le "$max_hops" ]; do
        scheme=$(url_scheme "$current")
        host=$(url_host "$current")

        case "$host" in
            userinfo)
                say "refusing URL containing credentials"
                return 1
                ;;
            invalid)
                say "invalid URL: $(redact_url "$current")"
                return 1
                ;;
        esac

        if [ "$policy" = "https" ]; then
            if [ "$scheme" != "https" ]; then
                say "refusing non-HTTPS URL: $(redact_url "$current")"
                return 1
            fi
            meta=$(curl -sS --proto '=https' --tlsv1.2 -o "$out" -w '%{http_code}\n%{redirect_url}' "$current") || meta=''
        else
            if [ "$scheme" != "http" ]; then
                say "refusing non-HTTP URL: $(redact_url "$current")"
                return 1
            fi
            case "$host" in
                127.0.0.1|localhost|\[::1\]) : ;;
                *)
                    say "refusing non-loopback http:// URL: $(redact_url "$current")"
                    return 1
                    ;;
            esac
            meta=$(curl -sS --noproxy '*' -o "$out" -w '%{http_code}\n%{redirect_url}' "$current") || meta=''
        fi

        code=$(printf '%s\n' "$meta" | sed -n '1p')
        next=$(printf '%s\n' "$meta" | sed -n '2p')

        case "$code" in
            200)
                return 0
                ;;
            301|302|303|307|308)
                [ -n "$next" ] || { say "redirect without Location from $(redact_url "$current")"; return 1; }
                # Reject userinfo in every redirect target before a request.
                case "$(url_host "$next")" in
                    userinfo)
                        say "refusing redirect containing credentials"
                        return 1
                        ;;
                    invalid)
                        say "invalid redirect URL: $(redact_url "$next")"
                        return 1
                        ;;
                esac
                next_scheme=$(url_scheme "$next")
                if [ "$policy" = "https" ]; then
                    if [ "$next_scheme" != "https" ]; then
                        say "refusing non-HTTPS redirect to $(redact_url "$next")"
                        return 1
                    fi
                else
                    if [ "$next_scheme" != "http" ]; then
                        say "refusing redirect outside loopback: $(redact_url "$next")"
                        return 1
                    fi
                    case "$(url_host "$next")" in
                        127.0.0.1|localhost|\[::1\]) : ;;
                        *)
                            say "refusing redirect outside loopback: $(redact_url "$next")"
                            return 1
                            ;;
                    esac
                fi
                current=$next
                ;;
            *)
                say "download failed (HTTP ${code:-unknown}) from $(redact_url "$current")"
                return 1
                ;;
        esac

        hops=$((hops + 1))
    done

    say "too many redirects from $(redact_url "$url")"
    return 1
}

# Download $1 to $2 with the policy implied by its scheme.
download_to() {
    url=$1
    out=$2
    case "$(url_scheme "$url")" in
        https)
            download_with_redirects "$url" "$out" https
            ;;
        http)
            download_with_redirects "$url" "$out" http-loopback
            ;;
        *)
            say "refusing unsupported URL scheme"
            return 1
            ;;
    esac
}

main() {
    base_url=${SMTP_TESTER_BASE_URL:-$DEFAULT_BASE_URL}
    base_url=${base_url%/}

    require_safe_base_url "$base_url"

    command -v curl >/dev/null 2>&1 || die "curl is required but was not found"

    asset=$(detect_asset) || exit 1

    tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/smtp-tester.XXXXXX") || die "could not create a temporary directory"
    # shellcheck disable=SC2064
    trap 'rm -rf "$tmp_dir"' EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM

    bin_path="$tmp_dir/$asset"
    sums_path="$tmp_dir/SHA256SUMS"

    say "downloading $asset from $(redact_url "$base_url")"
    download_to "$base_url/$asset" "$bin_path" || die "download failed: $(redact_url "$base_url/$asset")"
    download_to "$base_url/SHA256SUMS" "$sums_path" || die "downloading SHA256SUMS failed: $(redact_url "$base_url/SHA256SUMS")"

    expected=$(expected_sha256 "$sums_path" "$asset") \
        || die "SHA-256 for $asset is missing from SHA256SUMS; refusing to run"
    [ -n "$expected" ] || die "SHA-256 for $asset is empty in SHA256SUMS; refusing to run"

    actual=$(sha256_of "$bin_path") || exit 1
    if [ "$actual" != "$expected" ]; then
        die "SHA-256 mismatch for $asset (expected $expected, got $actual); refusing to run"
    fi

    say "checksum verified"

    chmod +x "$bin_path" 2>/dev/null || die "could not make the downloaded binary executable"

    # Run the tester with the caller's arguments and return its exit code.
    "$bin_path" "$@"
    status=$?

    rm -rf "$tmp_dir"
    trap - EXIT HUP INT TERM
    exit "$status"
}

main "$@"
