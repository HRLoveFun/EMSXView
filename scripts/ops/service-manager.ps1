#!/usr/bin/env powershell
<#
.SYNOPSIS
    EMSXView Trading Tool - Service Manager
    Manages backend and frontend services with synchronized startup/shutdown

.DESCRIPTION
    This script provides comprehensive service management for the EMSXView Trading Tool:
    - Start/Stop/Restart backend and frontend services
    - Port conflict detection and resolution
    - Health checks and connection validation
    - Synchronized startup (backend starts first, then frontend)
    - Graceful shutdown with cleanup

.PARAMETER Action
    The action to perform: start, stop, restart, status, logs, start-marketview
    （start-marketview 供桌面启动器复用：MarketView 启动逻辑只在本脚本实现一次）

.PARAMETER Environment
    The environment to run: dev (default) or prod

.EXAMPLE
    .\service-manager.ps1 start
    Starts both backend and frontend services

.EXAMPLE
    .\service-manager.ps1 restart -Environment prod
    Restarts services in production mode

.EXAMPLE
    .\service-manager.ps1 status
    Shows current service status
#>

param(
    [Parameter(Position=0)]
    [ValidateSet("start", "stop", "restart", "status", "logs", "kill", "wait-frontend", "start-marketview")]
    [string]$Action = "status",

    [Parameter()]
    [ValidateSet("dev", "prod")]
    [string]$Environment = "dev",

    [Parameter()]
    [switch]$VerboseOutput
)

# ── 控制台编码（2026-10-27）──────────────────────────────────────────────────
# Windows PowerShell 5.1 在 `chcp 65001` 的窗口里仍可能按 OEM 代码页编码输出，
# 中文变成 mojibake（实测 "å·²è¿æ¥"）。显式与 .bat 的 chcp 65001 对齐；
# 非交互宿主（VBS 隐藏窗口）可能不允许改，失败时保持原状、不影响功能。
try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
}
catch {
}

# Configuration
$Config = @{
    ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
    Backend = @{
        Port = 3000
        Script = "backend\api\main.py"
        ProcessName = "python"
        HealthUrl = "http://localhost:3000/api/health"
        StartupStatusScript = "scripts\diagnose\check-startup-status.ps1"
        RequestTimeoutSec = 5
        StartupDelay = 30
        StartupPollInterval = 2
    }
    Frontend = @{
        DevPort = 5173
        ProdPort = 80
        DevScript = "npm run dev"
        ProdScript = "npm run preview"
        ProcessName = "node"
        StartupDelay = 30
    }
    # MarketView 是独立微服务（core 没有桥接路径）：前端 Market View 标签页的
    # 全部数据面板都打 /api/marketview/*，服务未启动时 Vite 代理返回 500，
    # 页面表现为「所有数据面板 Request failed: 500」（2026-10-28 实测）。
    # 它与 backend/frontend 无启动依赖（只读数据层 + 无 Bloomberg 会话），
    # 因此 start 时先拉起，失败也只告警、不阻断其余服务。
    MarketView = @{
        Port = 8001
        Dir = "MarketView"
        Script = "main.py"
        HealthUrl = "http://localhost:8001/openapi.json"
        StartupDelay = 30
        RequestTimeoutSec = 3
    }
    LogDir = "logs/service"
}

# Colors for output
$Colors = @{
    Success = "Green"
    Error = "Red"
    Warning = "Yellow"
    Info = "Cyan"
    Normal = "White"
}

# Helper Functions
function Write-Status {
    param([string]$Message, [string]$Level = "Info")
    $color = $Colors[$Level]
    Write-Host "[$Level] $Message" -ForegroundColor $color
}

function Write-Separator {
    Write-Host "-" * 60 -ForegroundColor DarkGray
}

function Test-PortActiveListen {
    <#
    .SYNOPSIS
        Returns $true only when a process is actively LISTENING on the given port.
        Ignores TIME_WAIT / CLOSE_WAIT / stale orphaned connections.
    #>
    param([int]$Port)
    $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    return $null -ne $connection
}

function Wait-PortListenFree {
    <#
    .SYNOPSIS
        Polls until nothing is actively LISTENING on the given port.

    .DESCRIPTION
        只等活跃监听者退出，不再等 TIME_WAIT 清空。TIME_WAIT 是已关闭连接的
        正常残留（Windows 默认约 120s），**不会阻止重新 bind**（2026-11-10 实测：
        杀掉服务端后立刻 bind 成功）。旧实现等「任意状态」的连接清零，实测后端
        刚停时 :3000 留下 50 条 TimeWait，restart 因此在启动阶段误判「端口仍忙」
        而放弃，最终留下服务已停的状态。
    #>
    param([int]$Port, [int]$MaxWaitSeconds = 10)
    for ($i = 0; $i -lt $MaxWaitSeconds; $i++) {
        if (-not (Test-PortActiveListen -Port $Port)) {
            return $true
        }
        Start-Sleep -Seconds 1
    }
    return (-not (Test-PortActiveListen -Port $Port))
}

function Start-DetachedProcess {
    <#
    .SYNOPSIS
        Starts a long-running cmd child without inheriting this process's stdout/stderr.

    .DESCRIPTION
        子进程自己的输出由命令行里的 `>> log 2>&1` 写文件，不需要父进程的句柄。
        用 `ProcessStartInfo(UseShellExecute=false)` 启动时，子进程会继承调用方的
        stdout 管道：一旦调用方是 `powershell -File service-manager.ps1 restart | tail`
        这类管道，长驻子进程就一直持有写端，管道永远等不到 EOF，外层命令看起来
        「卡死」（2026-11-10 实测：restart 实际已结束，外层 0 字节输出且永不返回）。
        Start-Process 走 ShellExecute，子进程拿独立句柄，不再拖住父进程的管道。
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory
    )
    return Start-Process -FilePath "cmd" -ArgumentList $Arguments `
        -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru
}

function Get-ProcessUsingPortListening {
    <#
    .SYNOPSIS
        Returns the process that is actively LISTENING on the given port.
        Unlike Get-ProcessUsingPort, this correctly ignores stale orphaned connections.
    #>
    param([int]$Port)
    $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($connection) {
        return Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
    }
    return $null
}

function Test-BackendHealth {
    try {
        $response = Invoke-WebRequest -Uri $Config.Backend.HealthUrl -Method GET -TimeoutSec $Config.Backend.RequestTimeoutSec -ErrorAction SilentlyContinue
        return $response.StatusCode -eq 200
    }
    catch {
        return $false
    }
}

function Get-BackendStartupSnapshot {
    param(
        [int]$MaxWaitSeconds = 0,
        [switch]$RequireReady
    )

    $scriptPath = Join-Path $Config.ProjectRoot $Config.Backend.StartupStatusScript
    if (-not (Test-Path $scriptPath)) {
        return @{
            Available = $false
            Error = "Startup status script not found: $scriptPath"
            Snapshot = $null
            ExitCode = $null
        }
    }

    $commandArgs = @(
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', $scriptPath,
        '-BaseUrl', "http://localhost:$($Config.Backend.Port)",
        '-TimeoutSec', [string]$Config.Backend.RequestTimeoutSec,
        '-MaxWaitSeconds', [string]$MaxWaitSeconds,
        '-PollIntervalSeconds', [string]$Config.Backend.StartupPollInterval,
        '-JsonOutput'
    )

    if ($RequireReady) {
        $commandArgs += '-RequireReady'
    }

    $output = & powershell @commandArgs 2>&1
    $exitCode = $LASTEXITCODE
    $rawOutput = ($output | Out-String).Trim()

    if ($exitCode -ne 0) {
        return @{
            Available = $false
            Error = if ($rawOutput) { $rawOutput } else { "startup-status script failed with exit code $exitCode" }
            Snapshot = $null
            ExitCode = $exitCode
        }
    }

    if (-not $rawOutput) {
        return @{
            Available = $false
            Error = 'startup-status script returned no output.'
            Snapshot = $null
            ExitCode = $exitCode
        }
    }

    try {
        $snapshot = $rawOutput | ConvertFrom-Json
        return @{
            Available = $true
            Error = $null
            Snapshot = $snapshot
            ExitCode = $exitCode
        }
    }
    catch {
        return @{
            Available = $false
            Error = "Failed to parse startup-status output: $($_.Exception.Message)"
            Snapshot = $null
            ExitCode = $exitCode
        }
    }
}

function Test-BackendHttpReady {
    $startupResult = Get-BackendStartupSnapshot
    return $startupResult.Available -and [bool]$startupResult.Snapshot.httpReady
}

function Get-ServiceStatus {
    $backendProcess = Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -like "*backend\api\main.py*" -or
        $_.CommandLine -like "*backend/api/main.py*" -or
        ($_.Name -eq "python.exe" -and $_.CommandLine -like "*main:app*")
    } | Select-Object -First 1

    $backendPortInUse = Test-PortActiveListen -Port $Config.Backend.Port
    $frontendPort = if ($Environment -eq "dev") { $Config.Frontend.DevPort } else { $Config.Frontend.ProdPort }
    $frontendPortInUse = Test-PortActiveListen -Port $frontendPort
    # 前端进程识别：优先看端口监听者——npm 的 .bin shim 启动 vite 时命令行是
    # node "...\node_modules\..\vite\bin\vite.js"，不含 \frontend，仅靠命令行会漏报/漏杀。
    $frontendProcess = if ($frontendPortInUse) {
        # 统一返回 CIM 对象（带 ProcessId），与命令行兜底分支及显示层一致；
        # Get-Process 只有 Id，会让 "(PID: )" 为空。
        $listener = Get-ProcessUsingPortListening -Port $frontendPort
        if ($listener) {
            Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.Id)" -ErrorAction SilentlyContinue
        }
    }
    else {
        Get-CimInstance Win32_Process | Where-Object {
            $_.CommandLine -like "*vite*" -and ($_.CommandLine -like "*\frontend*" -or $_.CommandLine -like "*EMSXView*")
        } | Select-Object -First 1
    }
    $backendStartup = if ($backendPortInUse) { Get-BackendStartupSnapshot } else { $null }

    return @{
        Backend = @{
            Running = $null -ne $backendProcess
            PortInUse = $backendPortInUse
            Process = $backendProcess
            HttpReady = if ($backendStartup -and $backendStartup.Available) { [bool]$backendStartup.Snapshot.httpReady } else { $false }
            Healthy = if ($backendStartup -and $backendStartup.Available) { [bool]$backendStartup.Snapshot.healthSuccess } else { $false }
            Startup = if ($backendStartup -and $backendStartup.Available) { $backendStartup.Snapshot } else { $null }
            StartupError = if ($backendStartup -and -not $backendStartup.Available) { $backendStartup.Error } else { $null }
        }
        Frontend = @{
            Running = $null -ne $frontendProcess
            PortInUse = $frontendPortInUse
            Process = $frontendProcess
        }
    }
}

function Show-BackendStartupSummary {
    param(
        [hashtable]$BackendStatus,
        [switch]$IncludeHealthLine
    )

    if ($IncludeHealthLine) {
        Write-Host "  Health Check: " -NoNewline
        if ($BackendStatus.Healthy) {
            Write-Host "HEALTHY" -ForegroundColor Green
        }
        else {
            Write-Host "NOT RESPONDING" -ForegroundColor Red
        }
    }

    Write-Host "  HTTP Ready: " -NoNewline
    if ($BackendStatus.HttpReady) {
        Write-Host "READY" -ForegroundColor Green
    }
    else {
        Write-Host "NOT READY" -ForegroundColor Yellow
    }

    if ($BackendStatus.Startup) {
        Write-Host "  Startup Phase: " -NoNewline
        if ($BackendStatus.Startup.ready) {
            Write-Host ($BackendStatus.Startup.phase.ToUpper()) -ForegroundColor Green
        }
        else {
            Write-Host ($BackendStatus.Startup.phase.ToUpper()) -ForegroundColor Yellow
        }

        Write-Host "  Bloomberg: " -NoNewline
        if ($BackendStatus.Startup.bloombergStatus -eq 'connected') {
            Write-Host ($BackendStatus.Startup.bloombergStatus.ToUpper()) -ForegroundColor Green
        }
        else {
            Write-Host ($BackendStatus.Startup.bloombergStatus.ToUpper()) -ForegroundColor Yellow
        }

        Write-Host "  Subscriptions: " -NoNewline
        Write-Host "ordersInit=$($BackendStatus.Startup.ordersInitPaintDone) routesInit=$($BackendStatus.Startup.routesInitPaintDone) orders=$($BackendStatus.Startup.orderCount) routes=$($BackendStatus.Startup.routeCount)" -ForegroundColor Gray

        if ($BackendStatus.Startup.message) {
            Write-Host "  Startup Message: $($BackendStatus.Startup.message)" -ForegroundColor Gray
        }
    }
    elseif ($BackendStatus.StartupError) {
        Write-Host "  Startup Status: " -NoNewline
        Write-Host "UNAVAILABLE" -ForegroundColor Yellow
        Write-Host "  Startup Error: $($BackendStatus.StartupError)" -ForegroundColor Gray
    }
}

function Stop-BackendService {
    Write-Status "Stopping backend service..." "Info"
    $killed = @{}

    # 1) 端口监听者优先：不管用什么方式启动的，监听 :3000 的就是后端主进程
    $listener = Get-ProcessUsingPortListening -Port $Config.Backend.Port
    if ($listener) {
        try {
            Stop-Process -Id $listener.Id -Force -ErrorAction Stop
            $killed[[string]$listener.Id] = $true
            Write-Status "Stopped backend listener on port $($Config.Backend.Port) (PID: $($listener.Id))" "Success"
        }
        catch {
            Write-Status "Failed to stop process $($listener.Id): $($_.Exception.Message)" "Error"
        }
    }

    # 2) 命令行兜底：已启动但尚未监听端口的残留进程
    $processes = Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -like "*backend\api\main.py*" -or
        $_.CommandLine -like "*backend/api/main.py*" -or
        ($_.Name -eq "python.exe" -and $_.CommandLine -like "*main:app*")
    }

    foreach ($proc in $processes) {
        if ($killed.ContainsKey([string]$proc.ProcessId)) { continue }
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
            $killed[[string]$proc.ProcessId] = $true
            Write-Status "Stopped Python process (PID: $($proc.ProcessId))" "Success"
        }
        catch {
            Write-Status "Failed to stop process $($proc.ProcessId): $($_.Exception.Message)" "Error"
        }
    }

    # 只等监听者退出；TIME_WAIT 不阻塞重新 bind，无需等它清零（否则白等 60s）
    if (-not (Wait-PortListenFree -Port $Config.Backend.Port -MaxWaitSeconds 10)) {
        Write-Status "Port $($Config.Backend.Port) is still listening after 10s." "Warning"
    }

    Write-Status "Backend service stopped" "Success"
}

function Stop-FrontendService {
    Write-Status "Stopping frontend service..." "Info"

    $frontendPort = if ($Environment -eq "dev") { $Config.Frontend.DevPort } else { $Config.Frontend.ProdPort }
    $killed = @{}

    # 1) 端口监听者优先：npm 的 .bin shim 启动 vite 时命令行是
    #    node "...\node_modules\..\vite\bin\vite.js"，不含 \frontend，
    #    只按命令行匹配会漏杀（2026-10-27 实测：端口被占用导致 restart 失败）。
    $listener = Get-ProcessUsingPortListening -Port $frontendPort
    if ($listener) {
        try {
            Stop-Process -Id $listener.Id -Force -ErrorAction Stop
            $killed[[string]$listener.Id] = $true
            Write-Status "Stopped frontend listener on port $frontendPort (PID: $($listener.Id), $($listener.ProcessName))" "Success"
        }
        catch {
            Write-Status "Failed to stop process $($listener.Id): $($_.Exception.Message)" "Error"
        }
    }

    # 2) 命令行兜底：本项目目录下的 vite 残留（未监听端口的进程）
    $processes = Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -like "*vite*" -and ($_.CommandLine -like "*\frontend*" -or $_.CommandLine -like "*EMSXView*")
    }
    foreach ($proc in $processes) {
        if ($killed.ContainsKey([string]$proc.ProcessId)) { continue }
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
            $killed[[string]$proc.ProcessId] = $true
            Write-Status "Stopped Node process (PID: $($proc.ProcessId))" "Success"
        }
        catch {
            Write-Status "Failed to stop process $($proc.ProcessId): $($_.Exception.Message)" "Error"
        }
    }

    # 3) 等待端口释放（最多 10 秒），避免紧接着启动时仍报占用
    for ($i = 0; $i -lt 20; $i++) {
        if (-not (Test-PortActiveListen -Port $frontendPort)) { break }
        Start-Sleep -Milliseconds 500
    }

    Write-Status "Frontend service stopped" "Success"
}

function Start-BackendService {
    Write-Status "Starting backend service..." "Info"

    # First check: is someone actively listening?  If so, bail out early.
    if (Test-PortActiveListen -Port $Config.Backend.Port) {
        $proc = Get-ProcessUsingPortListening -Port $Config.Backend.Port
        Write-Status "Port $($Config.Backend.Port) is already in use by process: $($proc.ProcessName) (PID: $($proc.Id))" "Error"
        Write-Status "Please stop the existing service first or use 'restart' action" "Warning"
        return $false
    }

    # 不再等 TIME_WAIT 清零：它不是端口占用，也不会阻止 bind。
    # 只要没有活跃 LISTEN（上一个检查已确认），就可以直接启动。

    $logDir = Join-Path $Config.ProjectRoot $Config.LogDir
    if (-not (Test-Path $logDir)) {
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }

    $backendScript = Join-Path $Config.ProjectRoot $Config.Backend.Script
    $logFile = Join-Path $logDir "backend-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"

    Write-Status "Starting backend (log: $logFile)..." "Info"

    # 用 cmd.exe 把 stdout/stderr 直接写日志文件：既避开无人读取的 .NET 管道
    # 缓冲（写满后子进程阻塞、接口假死），又通过 Start-DetachedProcess 让子进程
    # 不继承本进程的 stdout（否则 `| tail` 之类的外层管道永不返回）。
    #
    # PYTHONPATH 显式指向本脚本解析出的项目根：本仓库可能以 editable 安装把
    # `CostView` 指向另一个 checkout；worktree 直接跑启动器时，子进程若不带上
    # 当前根，会优先导入那个 checkout（表现为新端点 404，但代码明明存在）。
    # 与 scripts/deploy/start-backend.ps1 的 `$env:PYTHONPATH = $ProjectRoot` 同义。
    $previousPythonPath = $env:PYTHONPATH
    $env:PYTHONPATH = [string]$Config.ProjectRoot
    try {
        $process = Start-DetachedProcess `
            -Arguments "/c python `"$backendScript`" >> `"$logFile`" 2>&1" `
            -WorkingDirectory (Split-Path $backendScript -Parent)
    }
    finally {
        $env:PYTHONPATH = $previousPythonPath
    }

    if ($null -eq $process) {
        Write-Status "Failed to launch backend process (see $logFile)." "Error"
        return $false
    }

    Write-Status "Waiting for backend to start (up to $($Config.Backend.StartupDelay) seconds)..." "Info"
    $elapsed = 0
    $started = $false
    $startupSnapshot = $null
    $startupError = $null

    while ($elapsed -lt $Config.Backend.StartupDelay) {
        Start-Sleep -Milliseconds 500
        $elapsed += 0.5

        $startupResult = Get-BackendStartupSnapshot
        if ($startupResult.Available -and [bool]$startupResult.Snapshot.httpReady) {
            $started = $true
            $startupSnapshot = $startupResult.Snapshot
            break
        }

        if ($startupResult -and -not $startupResult.Available) {
            $startupError = $startupResult.Error
        }

        if ($process.HasExited) {
            Write-Status "Backend process exited unexpectedly!" "Error"
            return $false
        }
    }

    if ($started) {
        Write-Status "Backend HTTP interface is available on port $($Config.Backend.Port)" "Success"
        if ($startupSnapshot.ready) {
            Write-Status "Backend startup phase: ready" "Success"
        }
        else {
            Write-Status "Backend startup phase: $($startupSnapshot.phase)" "Warning"
            if ($startupSnapshot.message) {
                Write-Status $startupSnapshot.message "Info"
            }
        }
        return $true
    }
    else {
        Write-Status "Backend failed to start within expected time" "Warning"
        Write-Status "Process may still be starting - check logs at $logFile" "Warning"
        if ($startupError) {
            Write-Status $startupError "Warning"
        }
        return $false
    }
}

function Start-FrontendService {
    param([bool]$WaitForBackend = $true)

    Write-Status "Starting frontend service ($Environment mode)..." "Info"

    $frontendPort = if ($Environment -eq "dev") { $Config.Frontend.DevPort } else { $Config.Frontend.ProdPort }

    if ($WaitForBackend -and -not (Test-BackendHttpReady)) {
        Write-Status "Backend HTTP interface is not ready yet. Waiting..." "Warning"
        $attempts = 0
        while ($attempts -lt 10 -and -not (Test-BackendHttpReady)) {
            Start-Sleep -Seconds 1
            $attempts++
        }

        if (-not (Test-BackendHttpReady)) {
            Write-Status "Backend HTTP interface is still unavailable. Frontend may show startup gating until backend responds." "Warning"
        }
    }

    # Active listen check — someone else is really holding the port
    if (Test-PortActiveListen -Port $frontendPort) {
        $proc = Get-ProcessUsingPortListening -Port $frontendPort
        Write-Status "Port $frontendPort is already in use by process: $($proc.ProcessName) (PID: $($proc.Id))" "Error"
        return $false
    }

    # 不再等 TIME_WAIT 清零：它不是端口占用，也不会阻止 bind。
    # 只要没有活跃 LISTEN（上一个检查已确认），就可以直接启动。

    $frontendDir = Join-Path $Config.ProjectRoot "frontend"
    $logDir = Join-Path $Config.ProjectRoot $Config.LogDir
    if (-not (Test-Path $logDir)) {
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }

    $logFile = Join-Path $logDir "frontend-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"
    $script = if ($Environment -eq "dev") { $Config.Frontend.DevScript } else { $Config.Frontend.ProdScript }

    Write-Status "Starting frontend (log: $logFile)..." "Info"

    # 用 cmd.exe 把 stdout/stderr 直接写日志文件：既避开无人读取的 .NET 管道
    # 缓冲（写满后 Vite 阻塞、页面假死），又通过 Start-DetachedProcess 让子进程
    # 不继承本进程的 stdout（否则 `| tail` 之类的外层管道永不返回）。
    $process = Start-DetachedProcess `
        -Arguments "/c cd /d `"$frontendDir`" && $script >> `"$logFile`" 2>&1" `
        -WorkingDirectory $frontendDir

    if ($null -eq $process) {
        Write-Status "Failed to launch frontend process (see $logFile)." "Error"
        return $false
    }

    Write-Status "Waiting for frontend to start (up to $($Config.Frontend.StartupDelay) seconds)..." "Info"
    Start-Sleep -Seconds $Config.Frontend.StartupDelay

    if (-not $process.HasExited) {
        Write-Status "Frontend started successfully on port $frontendPort" "Success"
        Write-Status "Access URL: http://localhost:$frontendPort" "Info"
        return $true
    }
    else {
        Write-Status "Frontend process exited unexpectedly!" "Error"
        return $false
    }
}

function Test-MarketViewReady {
    # /openapi.json 是 FastAPI 自带路由：不触库、不受鉴权影响，适合做就绪探针
    param([int]$TimeoutSec = 3)
    try {
        $req = [System.Net.HttpWebRequest]::Create($Config.MarketView.HealthUrl)
        $req.Timeout = $TimeoutSec * 1000
        $resp = $req.GetResponse()
        $code = [int]$resp.StatusCode
        $resp.Close()
        return ($code -ge 200 -and $code -lt 400)
    }
    catch {
        return $false
    }
}

function Start-MarketViewService {
    $port = $Config.MarketView.Port
    Write-Status "Starting MarketView service (port $port)..." "Info"

    if (Test-PortActiveListen -Port $port) {
        if (Test-MarketViewReady) {
            Write-Status "MarketView already running on port $port" "Success"
            return $true
        }
        Write-Status "Port $port is in use but /openapi.json is not responding; leaving it untouched" "Warning"
        return $false
    }

    $dir = Join-Path $Config.ProjectRoot $Config.MarketView.Dir
    $scriptPath = Join-Path $dir $Config.MarketView.Script
    $logDir = Join-Path $Config.ProjectRoot $Config.LogDir
    if (-not (Test-Path $logDir)) {
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }
    $logFile = Join-Path $logDir "marketview-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"

    # 与 backend 一致：cmd.exe 重定向到文件（避免无人读取的 .NET 管道缓冲写满后
    # 阻塞子进程），并由 Start-DetachedProcess 切断对父进程 stdout 的继承。
    [void](Start-DetachedProcess `
        -Arguments "/c python `"$scriptPath`" >> `"$logFile`" 2>&1" `
        -WorkingDirectory $dir)

    Write-Status "Waiting for MarketView (log: $logFile)..." "Info"
    for ($i = 0; $i -lt $Config.MarketView.StartupDelay; $i++) {
        Start-Sleep -Seconds 1
        if (Test-MarketViewReady) {
            Write-Status "MarketView is ready after $($i + 1)s on port $port" "Success"
            return $true
        }
    }
    Write-Status "MarketView did not become ready within $($Config.MarketView.StartupDelay)s - see $logFile" "Warning"
    return $false
}

function Stop-MarketViewService {
    $port = $Config.MarketView.Port
    Write-Status "Stopping MarketView service..." "Info"
    $killed = @{}

    # 1) 端口监听者优先：`python main.py` 的命令行不含目录，只能靠端口定位
    $listener = Get-ProcessUsingPortListening -Port $port
    if ($listener) {
        try {
            Stop-Process -Id $listener.Id -Force -ErrorAction Stop
            $killed[[string]$listener.Id] = $true
            Write-Status "Stopped MarketView listener on port $port (PID: $($listener.Id))" "Success"
        }
        catch {
            Write-Status "Failed to stop process $($listener.Id): $($_.Exception.Message)" "Error"
        }
    }

    # 2) 命令行兜底：带完整路径启动、尚未监听端口的残留进程
    $processes = Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq "python.exe" -and $_.CommandLine -like "*MarketView*main.py*"
    }
    foreach ($proc in $processes) {
        if ($killed.ContainsKey([string]$proc.ProcessId)) { continue }
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
            $killed[[string]$proc.ProcessId] = $true
            Write-Status "Stopped MarketView process (PID: $($proc.ProcessId))" "Success"
        }
        catch {
            Write-Status "Failed to stop process $($proc.ProcessId): $($_.Exception.Message)" "Error"
        }
    }

    for ($i = 0; $i -lt 20; $i++) {
        if (-not (Test-PortActiveListen -Port $port)) { break }
        Start-Sleep -Milliseconds 500
    }
    Write-Status "MarketView service stopped" "Success"
}

function Show-ServiceStatus {
    Write-Separator
    Write-Status "Service Status Check" "Info"
    Write-Separator

    $status = Get-ServiceStatus

    # Backend Status
    Write-Host "Backend Service: " -NoNewline
    if ($status.Backend.Running) {
        Write-Host "RUNNING" -ForegroundColor Green -NoNewline
        Write-Host " (PID: $($status.Backend.Process.ProcessId))" -ForegroundColor Gray
    }
    else {
        Write-Host "STOPPED" -ForegroundColor Red
    }

    Write-Host "  Port $($Config.Backend.Port): " -NoNewline
    if ($status.Backend.PortInUse) {
        Write-Host "IN USE" -ForegroundColor Green
    }
    else {
        Write-Host "FREE" -ForegroundColor Gray
    }

    Show-BackendStartupSummary -BackendStatus $status.Backend -IncludeHealthLine

    # Frontend Status
    $frontendPort = if ($Environment -eq "dev") { $Config.Frontend.DevPort } else { $Config.Frontend.ProdPort }
    Write-Host "`nFrontend Service: " -NoNewline
    if ($status.Frontend.Running) {
        Write-Host "RUNNING" -ForegroundColor Green -NoNewline
        Write-Host " (PID: $($status.Frontend.Process.ProcessId))" -ForegroundColor Gray
    }
    else {
        Write-Host "STOPPED" -ForegroundColor Red
    }

    Write-Host "  Port $frontendPort`: " -NoNewline
    if ($status.Frontend.PortInUse) {
        Write-Host "IN USE" -ForegroundColor Green
    }
    else {
        Write-Host "FREE" -ForegroundColor Gray
    }

    # MarketView 状态（未启动时前端 Market View 标签页所有数据面板会 500）
    $mvPort = $Config.MarketView.Port
    $mvProc = Get-ProcessUsingPortListening -Port $mvPort
    $mvReady = Test-MarketViewReady
    Write-Host "`nMarketView Service: " -NoNewline
    if ($mvProc) {
        Write-Host "RUNNING" -ForegroundColor Green -NoNewline
        Write-Host " (PID: $($mvProc.Id))" -ForegroundColor Gray
    }
    else {
        Write-Host "STOPPED" -ForegroundColor Red -NoNewline
        Write-Host " (Market View 标签页将全部 500)" -ForegroundColor Gray
    }

    Write-Host "  Port $mvPort`: " -NoNewline
    if ($mvProc) {
        Write-Host "IN USE" -ForegroundColor Green
    }
    else {
        Write-Host "FREE" -ForegroundColor Gray
    }

    Write-Host "  Ready (/openapi.json): " -NoNewline
    if ($mvReady) {
        Write-Host "READY" -ForegroundColor Green
    }
    else {
        Write-Host "NOT READY" -ForegroundColor Yellow
    }

    Write-Separator
}

function Show-Logs {
    $logRoot = Join-Path $Config.ProjectRoot "logs"

    if (-not (Test-Path $logRoot)) {
        Write-Status "Log directory not found: $logRoot" "Error"
        return
    }

    $logFiles = Get-ChildItem -Path $logRoot -Recurse -Filter "*.log" -File | Sort-Object LastWriteTime -Descending | Select-Object -First 15

    if ($logFiles.Count -eq 0) {
        Write-Status "No log files found" "Warning"
        return
    }

    Write-Separator
    Write-Status "Recent Log Files" "Info"
    Write-Separator

    $index = 1
    foreach ($file in $logFiles) {
        $relDir = $file.DirectoryName.Substring($logRoot.Length).TrimStart('\')
        $size = if ($file.Length -gt 1MB) {
            "{0:N2} MB" -f ($file.Length / 1MB)
        }
        else {
            "{0:N2} KB" -f ($file.Length / 1KB)
        }
        $label = if ($relDir) { "$relDir/$($file.Name)" } else { $file.Name }
        Write-Host "$index. $label" -ForegroundColor Cyan -NoNewline
        Write-Host " ($size, $($file.LastWriteTime))" -ForegroundColor Gray
        $index++
    }

    Write-Separator
    Write-Host "Log root: $logRoot" -ForegroundColor Gray
    Write-Host "Use 'Get-Content <logfile> -Tail 50' to view recent entries" -ForegroundColor Yellow
}

# Main Script Logic
Write-Separator
Write-Status "EMSXView Trading Tool - Service Manager" "Info"
Write-Status "Action: $Action | Environment: $Environment" "Info"
Write-Separator

switch ($Action) {
    "start" {
        & "$PSScriptRoot\cleanup-logs.ps1" -Force
        # MarketView 与 backend/frontend 无启动依赖（只读数据层），先拉起；
        # 失败只告警：其余服务照常启动，日志里留痕便于排查。
        [void](Start-MarketViewService)
        $backendStarted = Start-BackendService
        if ($backendStarted) {
            $frontendStarted = Start-FrontendService -WaitForBackend $true
            $serviceStatus = Get-ServiceStatus
            Write-Separator
            Write-Status "Backend Startup Summary" "Info"
            Show-BackendStartupSummary -BackendStatus $serviceStatus.Backend -IncludeHealthLine
            if (-not $frontendStarted) {
                Write-Status "Frontend failed to start cleanly. Backend summary shown above." "Warning"
                exit 1
            }
        }
        else {
            Write-Status "Backend failed to start. Frontend will not be started." "Error"
            exit 1
        }
    }
    "stop" {
        Stop-FrontendService
        Stop-MarketViewService
        Stop-BackendService
    }
    "restart" {
        Stop-FrontendService
        Stop-MarketViewService
        Stop-BackendService
        Write-Status "Waiting for services to fully stop..." "Info"
        Start-Sleep -Seconds 2
        & "$PSScriptRoot\cleanup-logs.ps1" -Force
        [void](Start-MarketViewService)
        $backendStarted = Start-BackendService
        if (-not $backendStarted) {
            # restart 已经把服务停掉了：启动失败时先重试一次，避免一个瞬时的
            # 端口/句柄竞争直接把整套服务留在「已停止」状态。
            Write-Status "Backend failed to start; retrying once in 5s..." "Warning"
            Start-Sleep -Seconds 5
            $backendStarted = Start-BackendService
        }
        if (-not $backendStarted) {
            Write-Status "Backend failed to start. Services are stopped; check the log above." "Error"
            exit 1
        }
        $frontendStarted = Start-FrontendService -WaitForBackend $true
        $serviceStatus = Get-ServiceStatus
        Write-Separator
        Write-Status "Backend Startup Summary" "Info"
        Show-BackendStartupSummary -BackendStatus $serviceStatus.Backend -IncludeHealthLine
        if (-not $frontendStarted) {
            Write-Status "Frontend failed to start cleanly. Backend summary shown above." "Warning"
            exit 1
        }
    }
    "start-marketview" {
        # 供 scripts/deploy/launch-emsxview.ps1（桌面快捷方式）复用：MarketView 的
        # 幂等判定、启动参数与日志路径只在 Start-MarketViewService 实现一次，
        # 避免两条启动路径能力分叉（本次缺陷根因：桌面启动器完全没有 MarketView 分支）。
        if (Start-MarketViewService) { exit 0 } else { exit 1 }
    }
    "status" {
        Show-ServiceStatus
    }
    "logs" {
        Show-Logs
    }
    "wait-frontend" {
        $frontendPort = if ($Environment -eq "dev") { $Config.Frontend.DevPort } else { $Config.Frontend.ProdPort }
        $url = "http://localhost:$frontendPort"
        $maxSec = 90

        Write-Status "Waiting for frontend to be ready at $url (up to ${maxSec}s)..." "Info"

        for ($i = 0; $i -lt $maxSec; $i++) {
            try {
                $req = [System.Net.HttpWebRequest]::Create($url)
                $req.Timeout = 3000
                $resp = $req.GetResponse()
                $code = [int]$resp.StatusCode
                $resp.Close()
                if ($code -eq 200) {
                    Write-Status "Frontend is ready (HTTP 200 after ${i}s)" "Success"
                    exit 0
                }
            }
            catch {
                # Not ready yet
            }

            if ($i % 5 -eq 0 -and $i -gt 0) {
                Write-Status "  ... still waiting ($i s elapsed)" "Warning"
            }
            Start-Sleep -Seconds 1
        }

        Write-Status "Frontend did not become ready within ${maxSec}s" "Error"
        exit 1
    }
    "kill" {
        Write-Status "Force killing all related processes..." "Warning"
        Stop-FrontendService
        Stop-MarketViewService
        Stop-BackendService
        Get-Process | Where-Object { $_.ProcessName -in @("python", "python3", "node") } | ForEach-Object {
            try {
                $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $($_.Id)"
                if ($procInfo.CommandLine -like "*EMSXView*" -or $procInfo.CommandLine -like "*emsxview*") {
                    Stop-Process -Id $_.Id -Force
                    Write-Status "Killed process $($_.ProcessName) (PID: $($_.Id))" "Success"
                }
            }
            catch {
                # Ignore errors
            }
        }
    }
}

Write-Separator
