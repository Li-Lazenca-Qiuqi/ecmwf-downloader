param([string] $InstallRoot, [string] $InstalledVersion)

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

if ($InstallRoot) {
    $ErrorActionPreference = 'Stop'
    try { $null = Assert-Layout $InstallRoot $InstalledVersion 'installed' }
    catch { exit 2 }
}
