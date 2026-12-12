# ΠAN system health for this Windows computer (the owner, Dec 9 2026: a health check for the SSD
# or any drive, and for memory, processor and the rest too, run on
# every computer with ΠAN). Runs as SYSTEM every 6 hours (scheduled task "PAN Health"), because the drive's
# wear and error counters need admin rights. It only READS and writes one file, which the ΠAN client sends
# to the hub with its heartbeat: C:\ProgramData\PAN\health.json. It changes nothing on the computer.
$ErrorActionPreference = 'SilentlyContinue'
$since = (Get-Date).AddDays(-7)
function Count-Events($filter) { try { @(Get-WinEvent -FilterHashtable $filter -ErrorAction Stop).Count } catch { 0 } }
function Last-Event($filter) { try { $e = Get-WinEvent -FilterHashtable $filter -MaxEvents 1 -ErrorAction Stop; if ($e) { @{ at = $e.TimeCreated.ToString('o'); id = $e.Id; text = ($e.Message -split "`n")[0].Trim() } } } catch { $null } }

$disks = @(Get-PhysicalDisk | ForEach-Object {
    $r = $null; try { $r = $_ | Get-StorageReliabilityCounter -ErrorAction Stop } catch {}
    [ordered]@{
        name = $_.FriendlyName; media = [string]$_.MediaType; bus = [string]$_.BusType
        size_gb = [math]::Round($_.Size / 1GB); health = [string]$_.HealthStatus
        status = [string](($_.OperationalStatus) -join ',')
        wear_pct = $r.Wear; temp_c = $r.Temperature; temp_max_c = $r.TemperatureMax
        read_errors = $r.ReadErrorsUncorrected; write_errors = $r.WriteErrorsUncorrected
        power_on_hours = $r.PowerOnHours; start_stops = $r.StartStopCycleCount
    }
})
$volumes = @(Get-Volume | Where-Object { $_.DriveLetter -and $_.Size -gt 0 } | ForEach-Object {
    [ordered]@{ letter = [string]$_.DriveLetter; free_gb = [math]::Round($_.SizeRemaining / 1GB, 1); size_gb = [math]::Round($_.Size / 1GB, 1); health = [string]$_.HealthStatus }
})
$whea = @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since }
$crash = @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since }
$bugcheck = @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001; StartTime = $since }
$diskErr = @{ LogName = 'System'; ProviderName = 'disk', 'Ntfs', 'stornvme', 'storahci'; Level = 1, 2; StartTime = $since }
$memDiag = @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-MemoryDiagnostics-Results' }
$gpu = @()
$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) {
    $gpu = @(& $smi.Source --query-gpu=name,temperature.gpu,memory.used,memory.total,ecc.errors.uncorrected.volatile.total --format=csv,noheader,nounits 2>$null | ForEach-Object {
        $p = $_ -split ',\s*'; [ordered]@{ name = $p[0]; temp_c = [int]$p[1]; ecc_uncorrected = $(if ($p[4] -match '^\d+$') { [int]$p[4] } else { $null }) }
    })
}
$cpuTemp = $null
try { $t = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1; if ($t) { $cpuTemp = [math]::Round($t.CurrentTemperature / 10 - 273.15) } } catch {}
$os = Get-CimInstance Win32_OperatingSystem
$out = [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('o'); os = 'windows'; admin = $true
    uptime_h = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1)
    disks = $disks; volumes = $volumes
    hardware_errors_7d = Count-Events $whea; hardware_error_last = Last-Event $whea
    unexpected_restarts_7d = Count-Events $crash; bluescreens_7d = Count-Events $bugcheck; bluescreen_last = Last-Event $bugcheck
    disk_errors_7d = Count-Events $diskErr; disk_error_last = Last-Event $diskErr
    memory_test_last = Last-Event $memDiag
    gpus = $gpu; cpu_temp_c = $cpuTemp
}
$dir = Join-Path $env:ProgramData 'PAN'
New-Item -ItemType Directory -Force $dir | Out-Null
$tmp = Join-Path $dir 'health.json.tmp'
($out | ConvertTo-Json -Depth 5) | Set-Content -Path $tmp -Encoding UTF8
Move-Item -Force $tmp (Join-Path $dir 'health.json')
