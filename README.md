# smtp-tester

A small, dependency-free command-line tool that tests SMTP connectivity by performing a real handshake: connect, `EHLO`, `STARTTLS`, `AUTH`, `MAIL FROM`, `RCPT TO`. It reports exactly where the handshake succeeds or fails, and sends no message unless you pass `--send`.

- Single static binary. No runtime, Node or Docker.
- Per-step errors, not just a generic timeout.
- Safe by default: stops after `RCPT TO` and sends `RSET`.
- Script-friendly exit codes.

## Quick start (one line)

Nothing to install. These commands download the matching prebuilt binary from the `latest` release into a fresh temporary folder, verify its SHA-256 checksum, run it with your arguments, and delete the folder. `curl` is required on Linux and macOS; PowerShell handles the download on Windows.

**Linux and macOS** (amd64 and arm64):

```sh
curl -fsSL https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.sh | sh -s -- --host=smtp.gmail.com --port=587 --user=me@example.com --sender=me@example.com --receiver=you@example.com
```

**Windows** (PowerShell 5.1 and 7+, x64 and ARM64):

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.ps1))) --host=smtp.gmail.com --port=587 --user=me@example.com --sender=me@example.com --receiver=you@example.com
```

On Windows ARM64 the x64 build runs under emulation.

> [!IMPORTANT]
> These one-line commands work only after this runner is merged to `main` and the next release workflow has run: the raw URL reads `main`, and each release must publish the `SHA256SUMS` file the runners verify against.

## Passing the password safely

The runners take arguments only; the tester has no interactive password prompt. Do not put a literal password in the command: it would be saved in your shell history and visible in the process list. Use the silent prompt for your shell instead.

**bash / zsh** — the default interactive shells on macOS and most Linux distributions:

```sh
(
  trap 'stty echo 2>/dev/null || true' EXIT
  printf 'SMTP password: '
  IFS= read -rs SMTP_PASSWORD || exit 130
  printf '\n'
  export SMTP_PASSWORD
  curl -fsSL https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.sh | sh -s -- --host=smtp.gmail.com --user=me@example.com --sender=me@example.com --receiver=you@example.com
)
```

**PowerShell (5.1 and 7+):**

```powershell
$hadPassword = Test-Path Env:SMTP_PASSWORD
$previousPassword = $env:SMTP_PASSWORD
$bstr = [IntPtr]::Zero
try {
    $secure = Read-Host -AsSecureString -Prompt 'SMTP password'
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $env:SMTP_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    & ([scriptblock]::Create((irm https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.ps1))) --host=smtp.gmail.com --user=me@example.com --sender=me@example.com --receiver=you@example.com
}
finally {
    if ($hadPassword) {
        $env:SMTP_PASSWORD = $previousPassword
    }
    else {
        Remove-Item Env:SMTP_PASSWORD -ErrorAction SilentlyContinue
    }
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
```

`read -rs` hides the typed characters, `-r` keeps backslashes, and `IFS=` keeps leading and trailing spaces. The subshell exits before the run if the read fails or is interrupted, so Ctrl+C does not run the tester, and the `EXIT` trap restores terminal echo. On Windows, `Read-Host -AsSecureString` hides input; the `finally` block restores any earlier `SMTP_PASSWORD`, removes the variable when there was none, and frees the BSTR even on an error or interrupt.

`SMTP_PASSWORD` is used only when `--password` is empty, so an explicit `--password` still wins, but avoid it because it can leak through history or the process list. Neither the runner nor the tester writes the password to disk.

`run.sh` exits with the tester's status. `run.ps1` sets `$LASTEXITCODE` to it and never calls `exit`, so it cannot close your shell; both work in scripts.

## Examples

These examples assume `SMTP_PASSWORD` is set as described above. Avoid `--password` on the command line, where it can leak through history or the process list.

Check a handshake over STARTTLS without sending anything:

```bash
smtp-tester --smtphost=smtp.gmail.com --port=587 --sender=me@example.com --receiver=you@example.com
```

Implicit TLS on port 465, with authentication:

```bash
# with SMTP_PASSWORD set as described above
smtp-tester --smtphost=smtp.gmail.com --port=465 --tls \
  --user=me@example.com \
  --sender=me@example.com --receiver=you@example.com
```

Self-signed or internal relay, verbose output:

```bash
smtp-tester --smtphost=mail.internal --port=25 --insecure --verbose \
  --sender=me@internal --receiver=you@internal
```

Actually deliver a test email:

```bash
# with SMTP_PASSWORD set as described above
smtp-tester --smtphost=smtp.gmail.com --port=587 \
  --user=me@example.com --send \
  --sender=me@example.com --receiver=you@example.com
```

> [!NOTE]
> By default `smtp-tester` stops after `RCPT TO` and sends `RSET` — no message is transmitted. Pass `--send` to have it write a minimal test email via `DATA` and actually deliver it to `--receiver`.

> [!NOTE]
> With `--starttls` (the default), the tester upgrades only when the server advertises `STARTTLS`; otherwise it continues in plaintext. Use `--tls` for implicit TLS (typically port `465`). `--insecure` skips certificate verification; use it only for trusted self-signed or internal relays.

## Options

```bash
smtp-tester --smtphost=<host> --port=<port> --sender=<from> --receiver=<to> [flags]
```

The Go flag parser accepts both `--flag` and `-flag`.

| Flag | Default | Description |
| --- | --- | --- |
| `--smtphost` | — | SMTP server host (required). `--host` is an alias. |
| `--port` | `587` | SMTP server port. |
| `--sender` | — | `MAIL FROM` address (required). |
| `--receiver` | — | `RCPT TO` address (required). `--recipient` is an alias. |
| `--user` | — | Username for `AUTH`. Authentication is attempted only when this is set. |
| `--password` | — | Password for `AUTH`. Falls back to the `SMTP_PASSWORD` environment variable when empty. |
| `--tls` | `false` | Connect using implicit TLS (typically port `465`). |
| `--starttls` | `true` | Upgrade the connection with `STARTTLS` if the server offers it. |
| `--insecure` | `false` | Skip TLS certificate verification. Useful for self-signed or internal relays. |
| `--timeout` | `10s` | Connection and SMTP command deadline. |
| `--send` | `false` | Actually deliver a test email to `--receiver` instead of stopping at `RSET`. |
| `--verbose` | `false` | Print each SMTP step as it happens. |
| `--version` | — | Print the compiled-in version string (for example `smtp-tester 1.0.0`) and exit. |

Environment variables:

| Variable | Read by | Description |
| --- | --- | --- |
| `SMTP_PASSWORD` | tester | Password fallback when `--password` is empty. |
| `SMTP_TESTER_BASE_URL` | runners | Override the release download base URL. HTTPS, or HTTP on a loopback host for local testing. |

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | The full handshake succeeded (and the test email was sent with `--send`), or an informational flag such as `--version` or `--help` was used. |
| `1` | The run failed: connection, TLS, `AUTH`, `MAIL FROM`, `RCPT TO`, `DATA`, `RSET`, `QUIT`, or runner setup/checksum verification. |
| `2` | Bad usage: a missing required flag or an invalid flag. |

`run.sh` returns the tester's code as its own exit status. `run.ps1` puts it in `$LASTEXITCODE`; a runner setup failure also sets `1`.

## How the runners work and security limits

Both runners:

1. Pick the asset for your OS and CPU. Windows ARM64 uses the x64 build.
2. Download the binary and `SHA256SUMS` from the `latest` release (or the base URL you override for testing) into a fresh temporary directory.
3. Refuse to run if the asset is missing from `SHA256SUMS`, or if its hash does not match.
4. Run the tester with your arguments, then delete the temporary directory.

`run.sh` requires `curl` and one of `sha256sum`, `shasum` or `openssl`. `run.ps1` enables TLS 1.2 for its downloads, which Windows PowerShell 5.1 needs. On both, downloads must use HTTPS. `SMTP_TESTER_BASE_URL` can point at an HTTP loopback URL (`127.0.0.1`, `localhost`, `[::1]`) for local testing; that prints a warning, and redirects from a loopback base may not leave loopback. URLs containing credentials are rejected, and redirects must stay on HTTPS (or on loopback for that override).

> [!NOTE]
> `SHA256SUMS` is downloaded from the same release as the binary. It catches corrupted or mismatched downloads, but it does not prove who published them; that would need a signature. If a run happens while a release is being updated, the binary and `SHA256SUMS` can briefly come from different builds and verification can fail; wait a minute and retry.

## Manual download or build

### Prebuilt binaries

Download the asset for your platform from the [`latest` release](https://github.com/nooblk-98/smtp-tester/releases/tag/latest) — no build step required.

**Linux (amd64):**

```bash
curl -fsSL -o smtp-tester https://github.com/nooblk-98/smtp-tester/releases/download/latest/smtp-tester-linux-amd64
chmod +x smtp-tester
```

**macOS (Apple Silicon):**

```bash
curl -fsSL -o smtp-tester https://github.com/nooblk-98/smtp-tester/releases/download/latest/smtp-tester-darwin-arm64
chmod +x smtp-tester
```

**Windows (PowerShell):**

```powershell
Invoke-WebRequest -Uri https://github.com/nooblk-98/smtp-tester/releases/download/latest/smtp-tester-windows-amd64.exe -OutFile smtp-tester.exe
```

Other available assets: `smtp-tester-linux-arm64` and `smtp-tester-darwin-amd64`.

Each build workflow run on `main` also cuts a pinned, versioned [release](https://github.com/nooblk-98/smtp-tester/releases) (`v1.2.3`, ...) with the same assets, its own `SHA256SUMS`, and a patch version bumped from the highest `vMAJOR.MINOR.PATCH` tag.

> [!TIP]
> Binaries are also committed to [`bin/`](bin/) on `main` on every build, so `raw.githubusercontent.com/nooblk-98/smtp-tester/main/bin/<file>` works as an alternative download source.

### Build from source

Requires Go 1.22 or later.

```bash
go build -o smtp-tester .
```

## Development and local testing

Run the tests and build the CLI:

```bash
go test ./...
go build -o smtp-tester .
```

Both runners accept `SMTP_TESTER_BASE_URL` to override the download base URL, so you can point them at a local static server that hosts a locally built binary and a matching `SHA256SUMS` file. The default base URL is HTTPS (`https://github.com/nooblk-98/smtp-tester/releases/download/latest`). `http://` is accepted only through this explicit override, only for loopback hosts (`127.0.0.1`, `localhost`, `[::1]`), and prints a warning.

```sh
SMTP_TESTER_BASE_URL=http://127.0.0.1:8080 sh run.sh --version
```

```powershell
$env:SMTP_TESTER_BASE_URL = 'http://127.0.0.1:8080'
& ([scriptblock]::Create((Get-Content -Raw .\run.ps1))) --version
```
