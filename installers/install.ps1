$ErrorActionPreference = 'Stop'
$Source = Split-Path -Parent $PSScriptRoot
$Prefix = if ($env:DC2_INSTALL_PREFIX) { $env:DC2_INSTALL_PREFIX } else { Join-Path $env:LOCALAPPDATA 'DC2Framework' }
$Bin = if ($env:DC2_BIN_DIR) { $env:DC2_BIN_DIR } else { Join-Path $Prefix 'bin' }
$null = Get-Command node -ErrorAction Stop
$null = Get-Command npm.cmd -ErrorAction Stop
node -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)'
if ($LASTEXITCODE -ne 0) { throw 'Node.js 22+ required.' }
$null = New-Item -ItemType Directory -Force -Path $Prefix,$Bin
$Prefix = (Resolve-Path $Prefix).Path; $Bin = (Resolve-Path $Bin).Path
$Launcher = Join-Path $Bin 'dc2.cmd'
if (Test-Path -LiteralPath $Launcher) { throw 'Existing dc2 launcher; choose a different DC2_BIN_DIR.' }
$Release = Join-Path $Prefix ('release-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $Release
try {
  foreach ($file in @('package.json','package-lock.json','LICENSE','README.md','src')) { Copy-Item -LiteralPath (Join-Path $Source $file) -Destination $Release -Recurse }
  Push-Location $Release
  try { npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }; node src/cli.mjs doctor; if ($LASTEXITCODE -ne 0) { throw 'Doctor failed' } } finally { Pop-Location }
  $Entry = Join-Path $Release 'src\cli.mjs'
  if ($Entry -match '[%\r\n"]') { throw 'Unsupported installation path' }
  $Bytes = [Text.Encoding]::UTF8.GetBytes("@echo off`r`nnode `"$Entry`" %*`r`n")
  $Stream = [IO.File]::Open($Launcher,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
  try { $Stream.Write($Bytes,0,$Bytes.Length) } finally { $Stream.Dispose() }
} catch { Remove-Item -LiteralPath $Release -Recurse -Force; throw }
Write-Output "Installed: $Launcher. Add $Bin to PATH; run dc2 setup and dc2 connect."
