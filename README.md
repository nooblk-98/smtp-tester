# smtp-tester

A tiny, dependency-free command-line tool for testing SMTP server connectivity. It performs a real SMTP handshake — connect, `EHLO`, `STARTTLS`, `AUTH`, `MAIL FROM`, `RCPT TO` — and reports exactly where it succeeds or fails, without sending an actual email unless you ask it to.

It runs as a pure JavaScript CLI on Node.js 18 or later, with no runtime dependencies, or as a prebuilt standalone binary on Linux, macOS and Windows.

## Run with npx

The Node CLI uses only Node built-ins, so the only requirement is Node.js 18 or newer. It runs the same way on macOS, Linux and Windows.

Run it straight from GitHub (available as soon as this is merged to `main`):

```sh
npx github:nooblk-98/smtp-tester --host=smtp.gmail.com --port=587 --user=me@example.com --sender=me@example.com --receiver=you@example.com
```

After the package is published to npm, the scoped name is shorter:

```sh
npx @lahiru98s/smtp-tester --host=smtp.gmail.com --port=587 --user=me@example.com --sender=me@example.com --receiver=you@example.com
```

The unscoped `smtp-tester` name on npm belongs to another package, so use the scoped name; the command is still `smtp-tester`.

In a clone, run the same CLI or the test suite:

```sh
npm start -- --host=smtp.example.com --sender=me@example.com --receiver=you@example.com
npm test
```

### Interactive password prompt

When `--user` is set and no password comes from `--password` or `SMTP_PASSWORD`, `smtp-tester` prompts for the password and does not echo what you type. The prompt only appears when stdin is an interactive terminal, so piped scripts never hang waiting for input. You can also supply the password through `SMTP_PASSWORD`; an explicit `--password` wins when both are set, but prefer the prompt or the environment variable so the password does not end up in shell history or the process list.

### STARTTLS is required by default

For plaintext connections, `--starttls` defaults to `true`; omitting the flag is the same as passing `--starttls`. The CLI fails at the `STARTTLS` step and exits `1` if the server does not advertise STARTTLS, before it sends credentials or any `MAIL FROM`/`RCPT TO` command. It never silently downgrades to plaintext. For implicit TLS, usually port `465`, pass `--tls` instead; `--no-starttls` is not needed there.

If you deliberately need a plaintext session, such as an internal relay, opt out explicitly with `--no-starttls` or `--starttls=false`. That switch only removes the STARTTLS requirement for a plaintext connection; it does not turn off certificate checking (that is `--insecure`) and it is not needed with `--tls`. Credentials over plaintext are still refused unless you also pass `--insecure`, and both flags should be used only on a trusted network.

## Why

Diagnosing "email isn't sending" problems usually means reaching for a full mail client, writing a throwaway script, or digging through application logs. `smtp-tester` isolates the SMTP layer so you can answer a narrow question fast: can this host, on this port, with these credentials, actually talk to the mail server?

- Single static binary or a dependency-free Node CLI, with no runtime libraries to install.
- Reports failures per SMTP step (connect, `STARTTLS`, `AUTH`, `MAIL FROM`, `RCPT TO`), not just a generic timeout.
- Safe by default — it does not send a message unless you explicitly pass `--send`, and it requires STARTTLS unless you explicitly opt out.
- Scriptable: exits `0` on success, `1` on failure, and `2` on bad usage.

## One-command run

Prefer a standalone binary? These commands need no Go, Node or Docker: they use `curl` (present on macOS and most Linux distributions) to download the matching prebuilt binary into a fresh temporary folder, verify its SHA-256 checksum, run it with your arguments, and delete the folder afterwards. The binary is fetched to a temporary folder and removed when the run finishes; the checksum is verified before anything executes, and a missing or mismatched checksum aborts the run.

**Linux and macOS** (amd64 and arm64):

```sh
curl -fsSL https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.sh | sh -s -- --host=smtp.gmail.com --port=587 --user=me@example.com --sender=me@example.com --receiver=you@example.com
```

**Windows** (PowerShell 5.1 and 7+, x64 and ARM64):

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.ps1))) --host=smtp.gmail.com --port=587 --user=me@example.com --sender=me@example.com --receiver=you@example.com
```

On Windows ARM64 the x64 build is used under emulation.

### Passing the password safely

The runner is piped into the shell, so stdin is not available to the binary and there is no interactive password prompt. Do not type a literal password into the command: it would be saved in your shell history and visible in the process list. Use the silent prompt below instead; the password stays in a subshell and is never exported to your parent shell.

**bash / zsh** - these snippets target bash and zsh, the default interactive shells on macOS and on most Linux distributions:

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
$bstr = [IntPtr]::Zero
try {
    $secure = Read-Host -AsSecureString -Prompt 'SMTP password'
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $env:SMTP_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    & ([scriptblock]::Create((irm https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.ps1))) --host=smtp.gmail.com --user=me@example.com --sender=me@example.com --receiver=you@example.com
}
finally {
    Remove-Item Env:SMTP_PASSWORD -ErrorAction SilentlyContinue
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
```

`read -rs` hides the typed characters, `-r` keeps backslashes, and `IFS=` keeps leading and trailing spaces. The subshell exits before the run if the read fails or is interrupted, so Ctrl+C does not run the tester, and the `EXIT` trap restores terminal echo. `Read-Host -AsSecureString` does the equivalent on Windows; the `finally` block removes the environment variable and frees the BSTR even on an error or interrupt. `SMTP_PASSWORD` is used only when `--password` is empty, so an explicit `--password` still wins, but avoid it because it can leak through history or the process list. Neither the runner nor the tester writes the password to disk.

Both commands return the tester's own exit code (`0` success, `1` failure, `2` bad usage), so they work in scripts.

> [!IMPORTANT]
> These one-line commands work only after this runner is merged to `main` and the next release workflow has run: the raw URL reads `main`, and each release must publish the `SHA256SUMS` file the runners verify against.

> [!NOTE]
> `SHA256SUMS` is downloaded from the same release as the binary. It catches corrupted or mismatched downloads, but it does not prove who published them; that would need a signature. If a run happens while a release is being updated, the binary and `SHA256SUMS` can briefly come from different builds and verification can fail; wait a minute and retry.

### Download a binary instead

Prefer to keep the executable? Download the asset for your platform from the [`latest` release](https://github.com/nooblk-98/smtp-tester/releases/tag/latest) — no build step required.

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

Other available assets: `smtp-tester-linux-arm64` and `smtp-tester-darwin-amd64`. Every CI run also cuts a pinned, versioned [release](https://github.com/nooblk-98/smtp-tester/releases) (`v1.2.3`, ...) with the same assets, a `SHA256SUMS` file, and its own patch version, if you'd rather not track `latest`.

> [!TIP]
> Binaries are also committed to [`bin/`](bin/) on `main` on every build, so `raw.githubusercontent.com/nooblk-98/smtp-tester/main/bin/<file>` works as an alternative download source.

### Testing the runner locally

Both runners accept `SMTP_TESTER_BASE_URL` to override the download base URL, so you can point them at a local static server that hosts a locally built binary and a matching `SHA256SUMS` file. The default base URL is HTTPS (`https://github.com/nooblk-98/smtp-tester/releases/download/latest`). `http://` is accepted only through this explicit override, only for loopback hosts (`127.0.0.1`, `localhost`, `[::1]`), and prints a warning; redirects from a loopback base may not leave loopback.

```sh
SMTP_TESTER_BASE_URL=http://127.0.0.1:8080 sh run.sh --version
```

```powershell
$env:SMTP_TESTER_BASE_URL = 'http://127.0.0.1:8080'
& ([scriptblock]::Create((Get-Content -Raw .\run.ps1))) --version
```

## Usage

```bash
smtp-tester --smtphost=<host> --port=<port> --sender=<from> --receiver=<to> [flags]
```

| Flag | Default | Description |
| --- | --- | --- |
| `--smtphost` | — | SMTP server host (required). `--host` is an alias. |
| `--port` | `587` | SMTP server port. |
| `--sender` | — | `MAIL FROM` address (required). |
| `--receiver` | — | `RCPT TO` address (required). `--recipient` is an alias. |
| `--user` | — | Username for `AUTH`, if the server requires authentication. |
| `--password` | `SMTP_PASSWORD` | Password for `AUTH`. Falls back to the `SMTP_PASSWORD` environment variable when empty. |
| `--tls` | `false` | Connect using implicit TLS (typically port `465`). |
| `--starttls` | `true` | Require `STARTTLS`; omitting the flag keeps this on. Fails if the server does not advertise it, before credentials or mail commands. Use `--starttls=false` or `--no-starttls` to allow plaintext explicitly; neither affects `--tls` or certificate checks. |
| `--insecure` | `false` | Skip TLS certificate verification. Useful for self-signed or internal relays. |
| `--timeout` | `10s` | Connection and command timeout. Accepts Go-style durations such as `500ms` or `1m`; a bare number means seconds. |
| `--send` | `false` | Actually deliver a test email to `--receiver` instead of stopping at `RSET`. |
| `--verbose` | `false` | Print each SMTP step as it happens. |
| `--version` | — | Print the version and exit. |
| `--help`, `-h` | — | Print usage and exit. |

### Examples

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

Self-signed STARTTLS relay, verbose output:

```bash
smtp-tester --smtphost=mail.internal --port=25 --insecure --verbose \
  --sender=me@internal --receiver=you@internal
```

Plaintext relay that does not offer STARTTLS, opted out explicitly:

```bash
smtp-tester --smtphost=mail.internal --port=25 --no-starttls --verbose \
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

Exit codes are `0` on success, `1` on failure, and `2` for bad usage, making the tool easy to drop into scripts or CI health checks.

## Building from source

### Node.js CLI

Requires Node.js 18 or later. There are no dependencies to install.

```bash
npm start -- --host=smtp.example.com --sender=me@example.com --receiver=you@example.com
npm test
```

### Go binary

Requires Go 1.22 or later.

```bash
go build -o smtp-tester .
```

## How releases are built

[`.github/workflows/build.yml`](.github/workflows/build.yml) cross-compiles the CLI for `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, and `windows/amd64` on every push to `main` (and on version tags), then:

1. Reads the highest existing `vMAJOR.MINOR.PATCH` git tag, bumps `PATCH` by one, and pushes the new tag (skipped when the run was itself triggered by pushing a `v*` tag — that tag is used as-is).
2. Generates a `SHA256SUMS` file for all build assets.
3. Cuts a pinned, versioned GitHub Release for that tag with the build assets and `SHA256SUMS`, and marks it as the repo's "Latest" release.
4. Also publishes the binaries and `SHA256SUMS` as assets on the separate, rolling `latest` release (stable URL, always overwritten). This is what `run.sh` and `run.ps1` download from.
5. Commits the binaries into [`bin/`](bin/) on `main` as a secondary distribution path.

The Node CLI has its own workflow, [`.github/workflows/node.yml`](.github/workflows/node.yml), which runs `npm test` on Linux, macOS and Windows with Node 18, 20 and 22. Once `build.yml` has created a `v*` tag, it calls that workflow again to publish `@lahiru98s/smtp-tester` to npm with provenance, but only when the `NPM_TOKEN` secret is configured. The tag is created with `GITHUB_TOKEN`, and GitHub does not start a second workflow for those events, which is why the publish is a direct reusable-workflow call rather than a tag trigger.
