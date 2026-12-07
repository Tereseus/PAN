# Builds PAN's public app: the release build, package com.thepanproject.pan, signed with PAN's
# release key (the owner, Dec 7 2026). Debug builds (dev.pan.app, the owner's own phones and their
# OTA updates) are built as before and need none of this.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File android\build-release.ps1 [gradle task]
#
# The key is %LOCALAPPDATA%\PAN\signing\pan-release.jks (alias pan-release). Its password is in
# pan-release.pass.dpapi beside it, encrypted with Windows DPAPI for this Windows user only. This
# script decrypts it into the environment of the gradle process alone (PAN_RELEASE_KEYSTORE and
# PAN_RELEASE_PASS, read by app/build.gradle.kts), never prints it and never writes it anywhere,
# and takes both out of the environment again when gradle ends.
#
# The task is assembleRelease unless another is named. The APK lands in
# android\app\build\outputs\apk\release\app-release.apk. Nothing is published or installed.
param([string]$Task = 'assembleRelease')
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dir = if ($env:PAN_SIGNING_DIR) { $env:PAN_SIGNING_DIR } else { Join-Path $env:LOCALAPPDATA 'PAN\signing' }
$jks = Join-Path $dir 'pan-release.jks'
$passFile = Join-Path $dir 'pan-release.pass.dpapi'
foreach ($f in @($jks, $passFile)) {
    if (-not (Test-Path $f)) { throw "No $f. The release key and its encrypted password must be there (see the top of this script)." }
}
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }

$secure = Get-Content -Raw $passFile | ConvertTo-SecureString
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = Join-Path $here 'gradlew.bat'
# No daemon and the Kotlin compiler in process: no Gradle or Kotlin daemon is left running afterwards
# with the password in its environment.
$psi.Arguments = "-p `"$here`" :app:$Task --no-daemon -Pkotlin.compiler.execution.strategy=in-process --console=plain"
$psi.WorkingDirectory = $here
$psi.UseShellExecute = $false
# Only the gradle process (and what it starts) gets the key's place and password.
$psi.EnvironmentVariables['PAN_RELEASE_KEYSTORE'] = $jks
$psi.EnvironmentVariables['PAN_RELEASE_PASS'] = [System.Net.NetworkCredential]::new('', $secure).Password
$psi.EnvironmentVariables['JAVA_HOME'] = $env:JAVA_HOME
$p = [System.Diagnostics.Process]::Start($psi)
$psi.EnvironmentVariables.Remove('PAN_RELEASE_PASS')
$p.WaitForExit()
$code = $p.ExitCode
if ($code -ne 0) { Write-Host "gradle :app:$Task failed ($code)"; exit $code }

$apk = Join-Path $here 'app\build\outputs\apk\release\app-release.apk'
if ($Task -eq 'assembleRelease' -and (Test-Path $apk)) {
    Write-Host ("Release build: {0} ({1:N1} MB)" -f $apk, ((Get-Item $apk).Length / 1MB))
}
