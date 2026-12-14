$ErrorActionPreference = 'Stop'
$entry = $null
if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'package.json'))) {
    $entry = Join-Path $PSScriptRoot 'cli\install.ts'
    if (-not (Test-Path -LiteralPath $entry)) { $entry = Join-Path $PSScriptRoot 'cli\install.js' }
}
$previousSource = $env:CYCLEPILOT_REPO
$temporary = $null
try {
    if (-not $entry -or -not (Test-Path -LiteralPath $entry)) {
        if (-not $env:CYCLEPILOT_REPO) { $env:CYCLEPILOT_REPO = 'https://github.com/LeopoldinShenzhen/CyclePilot.git' }
        $scratch = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
        $name = 'cyclepilot-bootstrap-' + [guid]::NewGuid().ToString('N')
        $path = Join-Path $scratch $name
        if (Test-Path -LiteralPath $path) { throw 'Temporary path already exists' }
        $temporary = [IO.Directory]::CreateDirectory($path).FullName
        & git.exe clone --quiet --depth 1 -- $env:CYCLEPILOT_REPO $temporary
        if ($LASTEXITCODE -ne 0) { throw 'Unable to fetch CyclePilot' }
        $entry = Join-Path $temporary 'cli\install.ts'
    }
    & node.exe --disable-warning=ExperimentalWarning $entry @args
    if ($LASTEXITCODE -ne 0) { throw 'CyclePilot installation failed' }
} finally {
    $env:CYCLEPILOT_REPO = $previousSource
    if ($temporary -and [IO.Path]::GetFullPath($temporary) -eq [IO.Path]::GetFullPath((Join-Path $scratch $name))) {
        Remove-Item -LiteralPath $temporary -Recurse -Force
    }
}
if (-not $env:CYCLEPILOT_HOME) {
    $bin = Join-Path $env:USERPROFILE '.cyclepilot\app\bin'
    $path = [string][Environment]::GetEnvironmentVariable('Path', 'User')
    if ($bin -notin ($path -split ';')) {
        [Environment]::SetEnvironmentVariable('Path', ($path.TrimEnd(';') + ';' + $bin).TrimStart(';'), 'User')
    }
    if ($bin -notin ($env:Path -split ';')) { $env:Path += ';' + $bin }
}
