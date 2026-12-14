param([ValidateSet('start', 'stop', 'status', 'manager')][string]$Action = 'start')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try {
    $pocketRoot = Split-Path -Parent $PSScriptRoot
    . (Join-Path $PSScriptRoot 'find-codex-node.ps1')
    $pocketNode = Find-CodexNode
    if (-not $env:POCKET_STATE_DIR) { $env:POCKET_STATE_DIR = Join-Path $env:LOCALAPPDATA 'Yituo AI' }
    $env:POCKET_CONFIG = Join-Path $env:POCKET_STATE_DIR 'companion.json'
    if (-not $env:POCKET_MANAGER_PORT) { $env:POCKET_MANAGER_PORT = '43787' }
    if ($Action -eq 'start' -and -not $env:CODEX_APP_TOOLS_PIPE_PATH) {
        throw '此兼容模式需在 Codex 内置的 PowerShell 终端执行。日常使用请直接打开易拓 AI，无需运行命令。'
    }
    Push-Location -LiteralPath $pocketRoot
    try { & $pocketNode (Join-Path $PSScriptRoot 'desktop-service.mjs') $Action --open-manager; $pocketExitCode = $LASTEXITCODE }
    finally { Pop-Location }
    exit $pocketExitCode
} catch { Write-Error $_.Exception.Message; exit 1 }
