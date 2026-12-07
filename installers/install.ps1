$ErrorActionPreference = 'Stop'
node (Join-Path $PSScriptRoot 'manage.mjs') @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
