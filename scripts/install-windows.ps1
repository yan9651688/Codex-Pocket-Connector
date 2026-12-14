$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try {
    $pocketSource = Join-Path (Split-Path -Parent $PSScriptRoot) 'app'
    if (-not (Test-Path -LiteralPath (Join-Path $pocketSource 'connector.mjs') -PathType Leaf)) { throw '请完整解压 ZIP 后再添加开始菜单入口。' }
    $pocketManifest = Get-Content -LiteralPath (Join-Path $pocketSource 'package.json') -Raw | ConvertFrom-Json
    $pocketVersion = $pocketManifest.pocketVersion
    if (-not $pocketVersion) { $pocketVersion = $pocketManifest.version }
    if ($pocketVersion -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(\.(0|[1-9]\d*))?$') { throw '连接器版本号无效。' }
    $pocketBase = Join-Path $env:LOCALAPPDATA 'Programs\Yituo AI'
    $pocketVersionRoot = Join-Path $pocketBase $pocketVersion
    $pocketInstall = Join-Path $pocketVersionRoot 'app'
    if (Test-Path -LiteralPath $pocketVersionRoot) {
        if (-not (Test-Path -LiteralPath (Join-Path $pocketInstall 'Yituo-AI.exe') -PathType Leaf)) { throw '已有同版本目录不完整，请重新下载单文件 EXE，或直接使用解压后的免安装目录。' }
    } else {
        New-Item -ItemType Directory -Path $pocketInstall -Force | Out-Null
        foreach ($member in Get-ChildItem -LiteralPath $pocketSource -Force) { Copy-Item -LiteralPath $member.FullName -Destination $pocketInstall -Recurse -Force }
    }
    $pocketShell = New-Object -ComObject WScript.Shell
    $pocketMenu = Join-Path ([Environment]::GetFolderPath('Programs')) '易拓 AI.lnk'
    $pocketShortcut = $pocketShell.CreateShortcut($pocketMenu)
    $pocketShortcut.TargetPath = Join-Path $pocketInstall 'Yituo-AI.exe'
    $pocketShortcut.WorkingDirectory = $pocketInstall
    $pocketShortcut.IconLocation = Join-Path $pocketInstall 'Pocket.ico'
    $pocketShortcut.Description = '用手机继续电脑上的 Codex 对话'
    $pocketShortcut.Save()
    Write-Host ('已为当前 Windows 用户安装：' + $pocketInstall)
    Write-Host '可从开始菜单打开易拓 AI，无需管理员权限。'
    Start-Process -FilePath (Join-Path $pocketInstall 'Yituo-AI.exe')
} catch { Write-Host $_.Exception.Message -ForegroundColor Red; Read-Host '按回车关闭'; exit 1 }
