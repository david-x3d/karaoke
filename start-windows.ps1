param([string]$Action = 'start')
& (Join-Path $PSScriptRoot 'start.bat') $Action
exit $LASTEXITCODE
