param(
    [string]$AppDir,
    [switch]$Locate
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$clientName = '哔哩哔哩.exe'

function Find-BiliClient {
    $running = Get-Process -Name '哔哩哔哩' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path } | Select-Object -ExpandProperty Path -Unique
    foreach ($exe in $running) {
        Split-Path -Parent $exe
    }

    $keys = @(
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\bilibili'
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\bilibili'
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\bilibili'
    )
    foreach ($record in Get-ItemProperty -LiteralPath $keys -ErrorAction SilentlyContinue) {
        if ($record.InstallLocation) { $record.InstallLocation.Trim('"') }
        if ($record.UninstallString -match '^\s*"?([^"]+?\.exe)"?(?:\s|$)') {
            Split-Path -Parent $Matches[1]
        }
    }

    Join-Path $env:LOCALAPPDATA 'bilibili'
    Join-Path $env:ProgramFiles 'bilibili'
    'D:\bilibili'
    'C:\bilibili'
}

try {
    if ($AppDir) {
        $item = Get-Item -LiteralPath $AppDir
        if ($item.PSIsContainer) {
            $AppDir = $item.FullName
        } elseif ($item.Name -eq $clientName) {
            $AppDir = $item.DirectoryName
        } else {
            throw '请拖入哔哩哔哩安装目录或哔哩哔哩.exe。'
        }
    } else {
        $AppDir = Find-BiliClient | Where-Object {
            (Test-Path -LiteralPath (Join-Path $_ $clientName) -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $_ 'resources\app.asar') -PathType Leaf)
        } | Select-Object -First 1
    }
    if ($Locate) {
        if ($AppDir) { Write-Output $AppDir }
        exit 0
    }
    if (!$AppDir) { throw '未找到客户端，请将哔哩哔哩安装目录拖到 setup.cmd 上。' }
    $client = Join-Path $AppDir $clientName
    if (!(Test-Path -LiteralPath $client -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $AppDir 'resources\app.asar') -PathType Leaf)) {
        throw "未找到完整的哔哩哔哩客户端，请检查目录 $AppDir"
    }

    # 复用客户端内置的 Node，按普通文件读写 ASAR。
    $env:ELECTRON_RUN_AS_NODE = '1'
    $env:ELECTRON_NO_ASAR = '1'
    & $client (Join-Path $PSScriptRoot 'install.js') --app $AppDir | Out-Host
    exit $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine("安装失败：" + $_.Exception.Message)
    exit 1
}
