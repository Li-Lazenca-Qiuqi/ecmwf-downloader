param([switch] $Worker)

$ErrorActionPreference = 'Stop'
if (-not $Worker) {
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Start-Process -FilePath $powershell -WindowStyle Hidden -ArgumentList @(
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Worker'
    )
    return
}

Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-Sha256([string] $Path) {
    $stream = [IO.File]::OpenRead($Path)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') }
    finally { $hash.Dispose(); $stream.Dispose() }
}

function Test-Inside([string] $Parent, [string] $Child) {
    $parentPath = [IO.Path]::GetFullPath($Parent).TrimEnd('\')
    $childPath = [IO.Path]::GetFullPath($Child).TrimEnd('\')
    return $childPath.Equals($parentPath, [StringComparison]::OrdinalIgnoreCase) -or
        $childPath.StartsWith($parentPath + '\', [StringComparison]::OrdinalIgnoreCase)
}

function Assert-Layout([string] $Root, [string] $Version, [string] $Mode) {
    $manifest = 'resources\update-layout.json'
    $marker = if ($Mode -eq 'portable') { 'resources\portable-update' } else { 'Uninstall ECMWF Downloader.exe' }
    foreach ($relative in @($manifest, $marker, 'ECMWF Downloader.exe', 'resources\backend\ecmwf-backend.exe')) {
        if (-not [IO.File]::Exists((Join-Path $Root $relative))) { throw 'layout' }
    }
    $layout = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $Root $manifest) | ConvertFrom-Json
    if ($layout.version -cne $Version -or $layout.files.Count -eq 0) { throw 'layout' }
    $files = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($relative in (@($layout.files) + $manifest + $marker)) {
        $relative = $relative.Replace('/', '\')
        if ([IO.Path]::IsPathRooted($relative) -or $relative -match '(^|\\)\.{1,2}($|\\)|:') { throw 'layout' }
        if (-not $files.Add($relative)) { throw 'layout' }
        $parent = [IO.Path]::GetDirectoryName($relative)
        while ($parent -and $directories.Add($parent)) { $parent = [IO.Path]::GetDirectoryName($parent) }
    }
    $rootItem = Get-Item -LiteralPath $Root -Force
    if ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'layout' }
    $queue = [Collections.Generic.Queue[string]]::new()
    $queue.Enqueue($rootItem.FullName)
    while ($queue.Count -gt 0) {
        foreach ($item in (Get-ChildItem -LiteralPath ($queue.Dequeue()) -Force)) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'layout' }
            $relative = $item.FullName.Substring($rootItem.FullName.Length + 1)
            if ($item.PSIsContainer) {
                if (-not $directories.Contains($relative)) { throw 'layout' }
                $queue.Enqueue($item.FullName)
            } elseif (-not $files.Remove($relative)) { throw 'layout' }
        }
    }
    if ($files.Count -ne 0) { throw 'layout' }
    return $layout
}

function Get-InstallRegistration([string] $Root, [string] $Guid) {
    if ($Guid -notmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { throw 'registration' }
    $installKey = "Software\$Guid"
    $uninstallKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$Guid"
    $install = Get-ItemProperty -LiteralPath "HKCU:\$installKey"
    $uninstall = Get-ItemProperty -LiteralPath "HKCU:\$uninstallKey"
    $expected = '"' + (Join-Path $Root 'Uninstall ECMWF Downloader.exe') + '" /currentuser'
    if ($install.InstallLocation -ine $Root -or $uninstall.UninstallString -ine $expected) { throw 'registration' }
    return @($installKey, $uninstallKey)
}

function Wait-ForExit([int] $ProcessId) {
    try { $appProcess = [Diagnostics.Process]::GetProcessById($ProcessId) }
    catch [ArgumentException] { return }
    try { if (-not $appProcess.WaitForExit(300000)) { throw 'shutdown' } }
    finally { $appProcess.Dispose() }
}

$jobPath = Join-Path $PSScriptRoot 'job.json'
$helperPath = Join-Path $PSScriptRoot 'helper.json'
$readyPath = Join-Path $PSScriptRoot 'ready.json'
$bootPath = Join-Path $PSScriptRoot 'boot.json'
$pendingPath = Join-Path $PSScriptRoot 'pending.json'
$resultPath = Join-Path $PSScriptRoot 'result.json'
$logPath = Join-Path $PSScriptRoot 'worker.log'
$job = Get-Content -Raw -Encoding UTF8 -LiteralPath $jobPath | ConvertFrom-Json
$runtime = [IO.Path]::GetFullPath($job.runtime).TrimEnd('\')
$parent = [IO.Directory]::GetParent($runtime).FullName
$transaction = Join-Path $parent ('.ecmwf-update-' + [Guid]::NewGuid().ToString('N'))
$backup = Join-Path $transaction 'previous'
$staged = Join-Path $transaction 'next'
$phase = 'shutdown'
$exited = $false
$cleanup = $true
$updated = $false
$registryBackup = @()
try {
    $marker = @{ token = $job.token; pid = $PID } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText("$helperPath.tmp", $marker)
    Move-Item -LiteralPath "$helperPath.tmp" -Destination $helperPath -Force
    Wait-ForExit $job.pid
    Wait-ForExit $job.backendPid
    if (-not [IO.File]::Exists($jobPath) -or
        (Get-Content -Raw -Encoding UTF8 -LiteralPath $jobPath | ConvertFrom-Json).token -ne $job.token) { return }
    $exited = $true
    Remove-Item -LiteralPath $pendingPath -Force -ErrorAction SilentlyContinue

    $phase = 'layout'
    if ($job.mode -notin @('portable', 'installed') -or (Test-Inside $runtime $PSScriptRoot) -or
        $job.executable -ine (Join-Path $runtime 'ECMWF Downloader.exe')) { throw 'layout' }
    foreach ($protected in (@($job.protectedPaths) + $job.workspace)) {
        if (Test-Inside $runtime $protected) { throw 'layout' }
    }
    $layout = Assert-Layout $runtime $job.currentVersion $job.mode
    if ($job.mode -eq 'installed') {
        $phase = 'registration'
        $registryKeys = @(Get-InstallRegistration $runtime $layout.installerGuid)
    }

    $phase = 'package'
    $extension = if ($job.mode -eq 'portable') { 'zip' } else { 'exe' }
    $expected = Join-Path $PSScriptRoot ($job.sha256 + '.' + $extension)
    if ($job.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $job.package -ine $expected -or
        (Get-Item -LiteralPath $expected).Length -ne $job.size -or
        (Get-Sha256 $expected) -ine $job.sha256) { throw 'package' }

    [IO.Directory]::CreateDirectory($transaction) | Out-Null
    if ($job.mode -eq 'portable') {
        [IO.Compression.ZipFile]::ExtractToDirectory($expected, $staged)
        $null = Assert-Layout $staged $job.version $job.mode
        $phase = 'swap'
        [IO.Directory]::Move($runtime, $backup)
        $updated = $true
        [IO.Directory]::Move($staged, $runtime)
    } else {
        $phase = 'installer'
        Copy-Item -LiteralPath $runtime -Destination $backup -Recurse -Force
        $registryBackup = foreach ($key in $registryKeys) {
            $file = Join-Path $transaction ((Split-Path -Leaf (Split-Path -Parent $key)) + '.reg')
            & "$env:SystemRoot\System32\reg.exe" export "HKCU\$key" $file /y | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'installer' }
            $file
        }
        $updated = $true
        $installer = Start-Process -FilePath $expected -ArgumentList "/S --updated /D=$runtime" -PassThru -Wait -WindowStyle Hidden
        if ($installer.ExitCode -ne 0) { throw 'installer' }
        $newLayout = Assert-Layout $runtime $job.version $job.mode
        if ($newLayout.installerGuid -ne $layout.installerGuid) { throw 'installer' }
        $null = Get-InstallRegistration $runtime $newLayout.installerGuid
    }

    $phase = 'startup'
    $env:ECMWF_WORKSPACE_DIR = $job.workspace
    $env:ECMWF_DESKTOP_UPDATE_ATTEMPT = $job.token
    $candidate = Start-Process -FilePath $job.executable -WorkingDirectory $job.workspace -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(55)
    while (-not $candidate.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        if ([IO.File]::Exists($readyPath)) {
            $ready = Get-Content -Raw -Encoding UTF8 -LiteralPath $readyPath | ConvertFrom-Json
            if ($ready.token -eq $job.token -and $ready.pid -eq $candidate.Id) { break }
        }
        Start-Sleep -Milliseconds 150
    }
    if ($candidate.HasExited -or $ready.token -ne $job.token -or $ready.pid -ne $candidate.Id) {
        if (-not $candidate.HasExited) { $candidate.Kill(); $candidate.WaitForExit() }
        if ([IO.File]::Exists($bootPath)) {
            $boot = Get-Content -Raw -Encoding UTF8 -LiteralPath $bootPath | ConvertFrom-Json
            if ($boot.token -eq $job.token) { Wait-ForExit $boot.backendPid }
        }
        throw 'startup'
    }
    $phase = 'complete'
} catch {
    [IO.File]::AppendAllText($logPath, "${phase}: $_`r`n")
    if ($updated) {
        $failedPhase = $phase
        $phase = 'restore'
        $cleanup = $false
        try {
            if ([IO.Directory]::Exists($runtime)) { [IO.Directory]::Move($runtime, (Join-Path $transaction 'failed')) }
            [IO.Directory]::Move($backup, $runtime)
            foreach ($file in $registryBackup) {
                & "$env:SystemRoot\System32\reg.exe" import $file | Out-Null
                if ($LASTEXITCODE -ne 0) { throw 'restore' }
            }
            $cleanup = $true
            $phase = $failedPhase
        } catch { [IO.File]::AppendAllText($logPath, "${phase}: $_`r`n") }
    }
    $result = @{ phase = $phase; version = $job.version } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($resultPath, $result)
} finally {
    if ($cleanup -and [IO.Directory]::Exists($transaction) -and
        [IO.Directory]::GetParent($transaction).FullName -ieq $parent -and
        [IO.Path]::GetFileName($transaction) -cmatch '^\.ecmwf-update-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $transaction -Recurse -Force -ErrorAction SilentlyContinue
    }
    foreach ($file in @($jobPath, $helperPath, $readyPath, $bootPath)) {
        Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    }
    if ($phase -eq 'complete') {
        Remove-Item -LiteralPath $expected -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $resultPath -Force -ErrorAction SilentlyContinue
    } elseif ($exited) {
        $env:ECMWF_WORKSPACE_DIR = $job.workspace
        Remove-Item Env:ECMWF_DESKTOP_UPDATE_ATTEMPT -ErrorAction SilentlyContinue
        $launcher = if ([IO.File]::Exists($job.executable)) { $job.executable } else { Join-Path $backup 'ECMWF Downloader.exe' }
        if ([IO.File]::Exists($launcher)) { Start-Process -FilePath $launcher -WorkingDirectory $job.workspace }
    }
}
