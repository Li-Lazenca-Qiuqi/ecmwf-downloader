param([string] $OutputDirectory = (Join-Path $PSScriptRoot 'dist'))

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw '请在 Windows x64 原生 PowerShell 7 中构建安装包。'
}

$project = Split-Path -Parent $PSScriptRoot
$frontend = Join-Path $project 'frontend'
$build = Join-Path $PSScriptRoot 'build'
$web = Join-Path $build 'web'
$backend = Join-Path $build 'backend'
$entry = Join-Path $PSScriptRoot 'backend.py'
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$version = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json).version

npm --prefix $frontend ci --no-audit --no-fund
npm --prefix $frontend run build -- --outDir $web

# 只将构建的静态页面注入后端包，配置和数据库由应用首次启动时创建。
uv run --project $project --locked --python 3.12 --extra ai --with 'pyinstaller==6.22.3' pyinstaller `
    --noconfirm --onedir --noupx --name ecmwf-backend `
    --specpath $build --workpath (Join-Path $build 'pyinstaller') --distpath $backend `
    --add-data "${web}:ecmwf_downloader/web/static" `
    --hidden-import uvicorn.loops.asyncio `
    --hidden-import uvicorn.protocols.http.h11_impl `
    --hidden-import uvicorn.lifespan.on $entry

Push-Location -LiteralPath $PSScriptRoot
try {
    & '.\node_modules\.bin\electron-builder.cmd' --win nsis --x64 "--config.directories.output=$output"
} finally {
    Pop-Location
}

# 安装程序封包后再写入免安装标记，两种应用使用同一套程序文件。
$portable = Join-Path $output 'win-unpacked'
[IO.File]::WriteAllBytes((Join-Path $portable 'resources/portable-update'), [byte[]]::new(0))
$archive = Join-Path $output "ECMWF-Downloader-Portable-$version-x64.zip"
$temporary = "$archive.part"
try {
    [IO.Compression.ZipFile]::CreateFromDirectory($portable, $temporary)
    [IO.File]::Move($temporary, $archive, $true)
} finally {
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
node (Join-Path $PSScriptRoot 'write-update-manifest.cjs') $output $version
