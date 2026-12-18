$ErrorActionPreference = 'Stop'
$modulePath = $env:PSModulePath
$env:PSModulePath = "$PSHOME\Modules"
$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($job)) | ConvertFrom-Json
$client = $job.client
$directory = Split-Path -Parent $client
$version = $job.version
$logFile = $job.log

function Write-UpdateLog([string]$message) {
    Add-Content -LiteralPath $logFile -Encoding UTF8 -Value "$(Get-Date -Format s) [$version] $message"
}

try {
    Set-Location -LiteralPath (Split-Path -Parent $job.inject)
    [Environment]::CurrentDirectory = (Get-Location).Path
    $digest = Get-FileHash -LiteralPath $job.installer -Algorithm SHA512
    if ($digest.Hash -ne $job.sha512) {
        throw '更新包 SHA-512 校验失败'
    }

    # 使用客户端退出时的静默安装模式，等待安装程序及其子进程完成后再启动客户端。
    Write-UpdateLog '开始安装'
    $arguments = @('--updated', '/S')
    if ($job.packageFile) {
        $arguments += '--package-file="' + $job.packageFile + '"'
    }
    if ($job.installDirectory) {
        $directory = $job.installDirectory
        $client = Join-Path $directory (Split-Path -Leaf $client)
        $arguments += '/D=' + $directory
    }
    $installer = Start-Process -FilePath $job.installer -ArgumentList $arguments -Wait -PassThru
    if ($installer.ExitCode -ne 0) {
        throw "安装程序退出码 $($installer.ExitCode)"
    }

    # 使用新版客户端自带的 Node，避免依赖终端 PATH 或更新时联网安装 npm 包。
    $env:ELECTRON_RUN_AS_NODE = '1'
    $env:ELECTRON_NO_ASAR = '1'
    try {
        $output = & $client $job.inject $version 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0 -or $output.Trim() -ne $version) {
            throw "恢复注入失败 $output"
        }
    } finally {
        Remove-Item Env:ELECTRON_RUN_AS_NODE,Env:ELECTRON_NO_ASAR
    }
    Write-UpdateLog '已恢复 BiliLoader'
    if ($job.relaunch) {
        $env:PSModulePath = $modulePath
        $launch = @{ FilePath = $client; WorkingDirectory = $directory }
        if ($job.userData) {
            $launch.ArgumentList = '--user-data-dir="' + $job.userData + '"'
        }
        Start-Process @launch
    }
} catch {
    $message = "哔哩哔哩 $version 更新失败，$($_.Exception.Message)"
    Write-UpdateLog $message
    (New-Object -ComObject WScript.Shell).Popup($message, 0, 'BiliLoader', 16) | Out-Null
    exit 1
}
