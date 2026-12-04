# mc-loud-proxy - Windows launcher
#
# NOTE: this file is intentionally ASCII-only. Windows PowerShell 5.1 decodes
# BOM-less .ps1 files with the active ANSI code page, so CJK text inside the
# script can swallow the following brace and break parsing ("Missing closing }").
#
# NOTE: Start-Process is NOT used here. PS 5.1 builds an environment dictionary
# when starting a process and throws "An item with the same key has already been
# added: NO_PROXY / no_proxy" when the environment holds duplicate case-variant
# keys (common with Clash / proxy tools). We start via .NET Process + cmd.exe
# redirection instead, which inherits the environment untouched.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File start.ps1          start
#   powershell -ExecutionPolicy Bypass -File start.ps1 stop     stop
#   powershell -ExecutionPolicy Bypass -File start.ps1 status   status
#
# Set NODE_EXE to use a specific node.exe (e.g. a bundled runtime) when node is
# not on PATH.

param([string]$Action = "start")

$ErrorActionPreference = "Stop"
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PidFile = Join-Path $Dir ".pid"
$LogFile = Join-Path $Dir "server.log"
$LogErr = Join-Path $Dir "server.log.err"

# Port comes from config.json; fall back to 8787.
$Port = 8787
$Cfg = Join-Path $Dir "config.json"
if (Test-Path $Cfg) {
    try {
        $j = Get-Content $Cfg -Raw | ConvertFrom-Json
        if ($j.port) { $Port = [int]$j.port }
    } catch {}
}

function Test-Alive {
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3 -UseBasicParsing
        return $r.StatusCode -eq 200
    } catch { return $false }
}

function Find-Node {
    if ($env:NODE_EXE -and (Test-Path $env:NODE_EXE)) { return $env:NODE_EXE }
    $c = Get-Command node -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    return $null
}

switch ($Action) {
    "stop" {
        if (Test-Path $PidFile) {
            $procId = (Get-Content $PidFile -Raw).Trim()
            try {
                Stop-Process -Id $procId -Force -ErrorAction Stop
                Write-Host "stopped pid $procId"
            } catch { Write-Host "pid $procId already gone" }
            Remove-Item $PidFile -ErrorAction SilentlyContinue
        } else {
            Write-Host "no .pid file"
        }
        # The cmd.exe wrapper may linger after its child is killed.
        Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like "*$Dir*server.mjs*" } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    "status" {
        if (Test-Alive) {
            $known = if (Test-Path $PidFile) { (Get-Content $PidFile -Raw).Trim() } else { "?" }
            Write-Host "running http://127.0.0.1:$Port  pid=$known"
            (Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing).Content
        } else {
            Write-Host "not running"
        }
    }
    default {
        if (Test-Alive) { Write-Host "already running http://127.0.0.1:$Port"; exit 0 }

        $nodeExe = Find-Node
        if (-not $nodeExe) {
            Write-Host "node not found. Install Node.js 18+ (https://nodejs.org/) or set NODE_EXE."
            exit 1
        }

        # Spawn through WMI: the process is fully detached from this shell.
        # Using [Diagnostics.Process]::Start here makes the cmd.exe wrapper inherit our
        # stdout pipe, so the caller never sees the command finish (observed: a restart
        # call hung for 10+ minutes), and killing that shell kills node with it.
        $cmdline = 'cmd.exe /c ""' + $nodeExe + '" server.mjs > "' + $LogFile + '" 2> "' + $LogErr + '""'
        $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create `
            -Arguments @{ CommandLine = $cmdline; CurrentDirectory = $Dir }
        if ($created.ReturnValue -ne 0) {
            Write-Host "failed to spawn node (WMI return $($created.ReturnValue))"
            exit 1
        }

        # The recorded pid must be node.exe (not the cmd.exe wrapper), otherwise
        # stop would orphan the real server.
        $nodePid = $null
        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 250
            $child = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -like '*server.mjs*' } | Select-Object -First 1
            if ($child) { $nodePid = $child.ProcessId; break }
        }
        if (-not $nodePid) {
            Write-Host "failed to start node (wrapper pid $($wrapper.Id) exited?)"
            if (Test-Path $LogErr) { Get-Content $LogErr -Tail 20 }
            exit 1
        }
        $nodePid | Out-File -FilePath $PidFile -Encoding ascii -NoNewline

        for ($i = 0; $i -lt 40; $i++) {
            if (Test-Alive) { break }
            Start-Sleep -Milliseconds 500
        }
        if (Test-Alive) {
            Write-Host "started http://127.0.0.1:$Port  pid=$nodePid"
            Write-Host "OpenAI compatible base: http://127.0.0.1:$Port/v1"
            Write-Host "Token setup page:       http://127.0.0.1:$Port/setup"
        } else {
            Write-Host "start failed, last log lines:"
            if (Test-Path $LogFile) { Get-Content $LogFile -Tail 20 }
            if (Test-Path $LogErr) { Get-Content $LogErr -Tail 20 }
            exit 1
        }
    }
}
