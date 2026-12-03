# smtp-tester one-command runner for Windows (PowerShell 5.1 and 7+).
#
# Usage:
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/nooblk-98/smtp-tester/main/run.ps1))) --host=smtp.example.com --sender=me@example.com --receiver=you@example.com
#
# Downloads the Windows prebuilt binary from the rolling "latest" release into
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
# This script never calls exit, so it cannot close the caller's shell. It sets
# $LASTEXITCODE to the tester's exit status (or 1 when setup/verification fails).

$ErrorActionPreference = 'Stop'

# Capture the arguments the caller passed to the scriptblock.
$SmtpTesterArgs = @($args)

function Test-SmtpTesterLoopbackUri {
    param([Parameter(Mandatory = $true)][System.Uri]$Uri)

    # Userinfo (http://localhost@evil.com) must never count as loopback.
    if (-not [string]::IsNullOrEmpty($Uri.UserInfo)) {
        return $false
    }

    if ($Uri.HostNameType -eq [System.UriHostNameType]::Dns) {
        return ($Uri.Host -eq 'localhost')
    }

    if ($Uri.HostNameType -eq [System.UriHostNameType]::IPv4 -or
        $Uri.HostNameType -eq [System.UriHostNameType]::IPv6) {
        $address = $null
        if ([System.Net.IPAddress]::TryParse($Uri.DnsSafeHost, [ref]$address)) {
            return ($address.Equals([System.Net.IPAddress]::Loopback) -or
                $address.Equals([System.Net.IPAddress]::IPv6Loopback))
        }
    }

    return $false
}

function Get-SmtpTesterRedactedUrl {
    param([Parameter(Mandatory = $true)][System.Uri]$Uri)
    return ($Uri.AbsoluteUri -replace '^([A-Za-z][A-Za-z0-9+.-]*://)[^/?#]*@', '$1')
}

function Assert-SmtpTesterNoUserInfo {
    param([Parameter(Mandatory = $true)][System.Uri]$Uri)
    if (-not [string]::IsNullOrEmpty($Uri.UserInfo)) {
        throw 'credentials (user:pass@) are not allowed in download URLs'
    }
}

function Get-SmtpTesterBaseUrl {
    $base = $env:SMTP_TESTER_BASE_URL
    if ([string]::IsNullOrWhiteSpace($base)) {
        return 'https://github.com/nooblk-98/smtp-tester/releases/download/latest'
    }

    $base = $base.Trim().TrimEnd('/')
    $uri = $null
    if (-not [System.Uri]::TryCreate($base, [System.UriKind]::Absolute, [ref]$uri)) {
        throw 'SMTP_TESTER_BASE_URL is not a valid absolute URL.'
    }
    if (-not [string]::IsNullOrEmpty($uri.Query) -or -not [string]::IsNullOrEmpty($uri.Fragment)) {
        throw 'SMTP_TESTER_BASE_URL must not contain a query or fragment.'
    }

    # Credentials are never allowed, for http or https, before any log or request.
    Assert-SmtpTesterNoUserInfo -Uri $uri

    switch ($uri.Scheme) {
        'https' { }
        'http' {
            if (-not (Test-SmtpTesterLoopbackUri -Uri $uri)) {
                throw "http:// is only allowed for loopback hosts (127.0.0.1, localhost, [::1]); refusing $(Get-SmtpTesterRedactedUrl -Uri $uri)"
            }
            Write-Host "smtp-tester: warning: using non-HTTPS loopback base URL $(Get-SmtpTesterRedactedUrl -Uri $uri)"
        }
        default {
            throw "SMTP_TESTER_BASE_URL must be https:// (http:// only for loopback testing); refusing $(Get-SmtpTesterRedactedUrl -Uri $uri)"
        }
    }

    return $uri.AbsoluteUri.TrimEnd('/')
}

function Get-SmtpTesterDownloadPolicy {
    param([Parameter(Mandatory = $true)][System.Uri]$Uri)

    Assert-SmtpTesterNoUserInfo -Uri $Uri

    switch ($Uri.Scheme) {
        'https' { return 'https' }
        'http' {
            if (Test-SmtpTesterLoopbackUri -Uri $Uri) {
                return 'http-loopback'
            }
            throw "http:// is only allowed for loopback hosts (127.0.0.1, localhost, [::1]): $(Get-SmtpTesterRedactedUrl -Uri $Uri)"
        }
        default {
            throw "unsupported URL scheme '$($Uri.Scheme)' in $(Get-SmtpTesterRedactedUrl -Uri $Uri)"
        }
    }
}

function Assert-SmtpTesterRedirectAllowed {
    param(
        [Parameter(Mandatory = $true)][string]$Policy,
        [Parameter(Mandatory = $true)][System.Uri]$NextUri
    )

    # Credentials are never allowed in a redirect target, http or https.
    Assert-SmtpTesterNoUserInfo -Uri $NextUri

    switch ($Policy) {
        'https' {
            if ($NextUri.Scheme -ne 'https') {
                throw "refusing non-HTTPS redirect to $(Get-SmtpTesterRedactedUrl -Uri $NextUri)"
            }
        }
        'http-loopback' {
            if ($NextUri.Scheme -ne 'http' -or -not (Test-SmtpTesterLoopbackUri -Uri $NextUri)) {
                throw "refusing redirect outside loopback: $(Get-SmtpTesterRedactedUrl -Uri $NextUri)"
            }
        }
        default {
            throw "internal error: unknown download policy '$Policy'"
        }
    }
}

function Get-SmtpTesterAsset {
    $arch = $env:PROCESSOR_ARCHITEW6432
    if ([string]::IsNullOrWhiteSpace($arch)) {
        $arch = $env:PROCESSOR_ARCHITECTURE
    }
    switch -Regex ($arch) {
        '^(?i)AMD64$' { return 'smtp-tester-windows-amd64.exe' }
        # Windows on ARM64 runs x64 binaries under emulation, so reuse amd64.
        '^(?i)ARM64$' { return 'smtp-tester-windows-amd64.exe' }
        default {
            throw "Unsupported Windows architecture '$arch'. Only x64 and ARM64 are supported."
        }
    }
}

function Get-SmtpTesterHash {
    param([Parameter(Mandatory = $true)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-SmtpTesterExpectedHash {
    param(
        [Parameter(Mandatory = $true)][string]$SumsPath,
        [Parameter(Mandatory = $true)][string]$Asset
    )
    foreach ($line in (Get-Content -LiteralPath $SumsPath)) {
        $trimmed = $line.Trim()
        if ($trimmed.Length -eq 0) { continue }
        $parts = $trimmed -split '\s+'
        if ($parts.Count -lt 2) { continue }
        $name = $parts[1] -replace '^\*', ''
        if ($name -eq $Asset) {
            return $parts[0].ToLowerInvariant()
        }
    }
    return $null
}

# Quote one argument using the Windows CommandLineToArgvW rules, so that
# ProcessStartInfo.Arguments reaches the child process unchanged on both
# Windows PowerShell 5.1 and PowerShell 7+ (including 7.3's native argument
# passing changes, which this path does not use).
function ConvertTo-WindowsArgument {
    param([AllowEmptyString()][string]$Value)

    if ($null -eq $Value) { $Value = '' }
    if ($Value.Length -eq 0) { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }

    $builder = New-Object System.Text.StringBuilder
    [void]$builder.Append([char]'"')

    $backslashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq [char]'\') {
            $backslashes++
            continue
        }
        if ($character -eq [char]'"') {
            [void]$builder.Append([char]'\', (2 * $backslashes + 1))
            [void]$builder.Append([char]'"')
            $backslashes = 0
            continue
        }
        if ($backslashes -gt 0) {
            [void]$builder.Append([char]'\', $backslashes)
            $backslashes = 0
        }
        [void]$builder.Append($character)
    }
    if ($backslashes -gt 0) {
        [void]$builder.Append([char]'\', (2 * $backslashes))
    }

    [void]$builder.Append([char]'"')
    return $builder.ToString()
}

function Invoke-SmtpTesterDownload {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$OutFile
    )

    $current = [System.Uri]::new($Uri)
    $policy = Get-SmtpTesterDownloadPolicy -Uri $current
    $maxRedirects = 10

    for ($hop = 0; $hop -le $maxRedirects; $hop++) {
        $request = [System.Net.HttpWebRequest]::Create($current)
        $request.Method = 'GET'
        $request.AllowAutoRedirect = $false
        $request.Timeout = 60000
        $request.ReadWriteTimeout = 60000
        $request.UserAgent = 'smtp-tester-runner'
        if ($policy -eq 'http-loopback') {
            # Never send loopback test traffic through a system proxy.
            $request.Proxy = $null
        }

        $response = $null
        try {
            try {
                $response = [System.Net.HttpWebResponse]$request.GetResponse()
            }
            catch [System.Net.WebException] {
                if ($_.Exception.Response) {
                    $response = [System.Net.HttpWebResponse]$_.Exception.Response
                }
                else {
                    throw
                }
            }

            $status = [int]$response.StatusCode

            if ($status -ge 300 -and $status -lt 400) {
                $location = $response.Headers['Location']
                if ([string]::IsNullOrWhiteSpace($location)) {
                    throw "redirect from $(Get-SmtpTesterRedactedUrl -Uri $current) had no Location header"
                }
                $next = [System.Uri]::new($current, $location)
                Assert-SmtpTesterRedirectAllowed -Policy $policy -NextUri $next
                $current = $next
                continue
            }

            if ($status -ne 200) {
                throw "download failed with HTTP $status from $(Get-SmtpTesterRedactedUrl -Uri $current)"
            }

            $inputStream = $response.GetResponseStream()
            $outputStream = [System.IO.File]::Create($OutFile)
            try {
                $inputStream.CopyTo($outputStream)
            }
            finally {
                $outputStream.Dispose()
                $inputStream.Dispose()
            }
            return
        }
        finally {
            if ($null -ne $response) {
                $response.Dispose()
            }
        }
    }

    throw "too many redirects downloading $(Get-SmtpTesterRedactedUrl -Uri $current)"
}

function Invoke-SmtpTester {
    $workDir = $null
    $status = 1

    try {
        # Windows PowerShell 5.1 defaults to older TLS; force TLS 1.2 or newer.
        try {
            [Net.ServicePointManager]::SecurityProtocol = `
                [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        }
        catch { }

        # Native non-zero exits are normal here; handle them ourselves.
        if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
            $PSNativeCommandUseErrorActionPreference = $false
        }

        $baseUrl = Get-SmtpTesterBaseUrl
        $asset = Get-SmtpTesterAsset

        $workDir = Join-Path ([IO.Path]::GetTempPath()) ('smtp-tester-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $workDir -Force | Out-Null

        $binPath = Join-Path $workDir $asset
        $sumsPath = Join-Path $workDir 'SHA256SUMS'

        $baseUri = [System.Uri]::new($baseUrl)
        Write-Host "smtp-tester: downloading $asset from $(Get-SmtpTesterRedactedUrl -Uri $baseUri)"
        Invoke-SmtpTesterDownload -Uri "$baseUrl/$asset" -OutFile $binPath
        Invoke-SmtpTesterDownload -Uri "$baseUrl/SHA256SUMS" -OutFile $sumsPath

        $expected = Get-SmtpTesterExpectedHash -SumsPath $sumsPath -Asset $asset
        if ([string]::IsNullOrWhiteSpace($expected)) {
            throw "SHA-256 for $asset is missing from SHA256SUMS; refusing to run."
        }

        $actual = Get-SmtpTesterHash -Path $binPath
        if ($actual -ne $expected) {
            throw "SHA-256 mismatch for $asset (expected $expected, got $actual); refusing to run."
        }

        Write-Host 'smtp-tester: checksum verified'

        $quotedArgs = @()
        foreach ($argument in $SmtpTesterArgs) {
            $quotedArgs += ConvertTo-WindowsArgument -Value ([string]$argument)
        }

        $startInfo = New-Object System.Diagnostics.ProcessStartInfo
        $startInfo.FileName = $binPath
        $startInfo.Arguments = ($quotedArgs -join ' ')
        $startInfo.UseShellExecute = $false
        $startInfo.WorkingDirectory = $workDir

        $process = [System.Diagnostics.Process]::Start($startInfo)
        $process.WaitForExit()
        $status = $process.ExitCode
        $process.Dispose()
    }
    catch {
        [Console]::Error.WriteLine("smtp-tester: " + $_.Exception.Message)
        $status = 1
    }
    finally {
        if ($workDir -and (Test-Path -LiteralPath $workDir)) {
            Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    return [int]$status
}

$SmtpTesterStatus = Invoke-SmtpTester
$global:LASTEXITCODE = $SmtpTesterStatus
