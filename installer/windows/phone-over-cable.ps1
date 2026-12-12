# The phone over the cable, during PAN Setup (board 1338, the owner Dec 9 2026: "PAN Setup does it on
# the cable"). When a phone is plugged into this computer and its USB debugging is already on, Setup
# puts the PAN app on it (from this computer's PAN), lets the app manage wireless debugging itself
# (WRITE_SECURE_SETTINGS) and starts PAN's shell server once, with no pairing code to type. It never
# asks anyone to turn debugging on; a phone without it is simply skipped (the QR page still pairs it).
# The shell runs until the phone restarts; then the app starts it again by itself (shell/ShellStarter.kt).
#
#   . .\phone-over-cable.ps1
#   Set-PhoneOverCable -Adb <adb.exe> -Apk <file or http address> [-Package dev.pan.app] [-Serial <id>]

function Get-AdbPhones($adb) {
    $out = & $adb devices 2>$null
    $rows = @($out | Select-Object -Skip 1 | Where-Object { $_ -match '\S' } | ForEach-Object { $p = ($_ -split '\s+'); [pscustomobject]@{ serial = $p[0]; state = $p[1] } })
    return $rows
}

# The line that starts the shell server (the same as shell/ShellStart.kt, kept in step with it).
function Get-ShellStartLine([string]$apkPath, [int]$uid) {
    if ($apkPath -notmatch '^/[A-Za-z0-9._/=+~-]+\.apk$') { throw "unexpected apk path" }
    if ($uid -lt 10000 -or $uid -gt 19999) { throw "not an app uid" }
    return "CLASSPATH=$apkPath setsid app_process /system/bin dev.pan.app.shell.ShellServer $uid </dev/null >/data/local/tmp/pan-shell.log 2>&1 &"
}

function Set-PhoneOverCable {
    param([string]$Adb, [string]$Apk, [string]$Package = 'dev.pan.app', [string]$Serial = '', [switch]$SkipInstall)
    $r = [ordered]@{ phone = $null; installed = $false; secure = $false; shell = $false; note = '' }
    if (-not $Adb -or -not (Test-Path $Adb)) { $r.note = 'no adb'; return $r }
    $phones = @(Get-AdbPhones $Adb)
    if ($Serial) { $phones = @($phones | Where-Object { $_.serial -eq $Serial }) }
    if (-not $phones.Count) { $r.note = 'no phone with USB debugging on this computer'; return $r }
    $ready = @($phones | Where-Object { $_.state -eq 'device' })
    if (-not $ready.Count) { $r.note = 'a phone is plugged in but has not allowed this computer yet: tap Allow on the phone, then run Setup again'; return $r }
    $s = $ready[0].serial; $r.phone = $s
    function Sh([string]$c) { (& $Adb -s $s shell $c 2>&1 | Out-String).Trim() }
    if (-not $SkipInstall) {
        $file = $Apk
        if ($Apk -match '^https?://') { $file = Join-Path $env:TEMP 'pan-app.apk'; Invoke-WebRequest -UseBasicParsing -Uri $Apk -OutFile $file -TimeoutSec 600 }
        if (-not (Test-Path $file)) { $r.note = 'no app file'; return $r }
        $o = (& $Adb -s $s install -r $file 2>&1 | Out-String)
        $r.installed = $o -match 'Success'
        if (-not $r.installed) { $r.note = "the app did not install: $($o.Trim())"; return $r }
    }
    $uidLine = Sh "pm list packages -U $Package"
    if ($uidLine -notmatch 'uid:(\d+)') { $r.note = 'the app is not on the phone'; return $r }
    $uid = [int]$Matches[1]
    Sh "pm grant $Package android.permission.WRITE_SECURE_SETTINGS" | Out-Null
    $r.secure = (Sh "dumpsys package $Package | grep -c 'WRITE_SECURE_SETTINGS: granted=true'") -match '^[1-9]'
    $path = (Sh "pm path $Package") -replace '^package:', ''
    $path = ($path -split "`n")[0].Trim()
    $running = (Sh "ps -A -o ARGS | grep -c '[S]hellServer'") -match '^[1-9]'
    if (-not $running) {
        & $Adb -s $s shell (Get-ShellStartLine $path $uid) 2>&1 | Out-Null
        Start-Sleep -Seconds 2
        $running = (Sh "ps -A -o ARGS | grep -c '[S]hellServer'") -match '^[1-9]'
    }
    $r.shell = $running
    if (-not $running) { $r.note = "the shell did not start: " + (Sh 'tail -n 3 /data/local/tmp/pan-shell.log') }
    return $r
}
