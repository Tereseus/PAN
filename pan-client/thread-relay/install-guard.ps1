# Installs PAN's relay guard on this Windows computer: a task for the signed in person that starts
# guard.vbs at sign in and every 10 minutes (the guard keeps one copy running). No admin needed.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$here\guard.vbs`""
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'PAN Relay Guard' -Action $action -Trigger @($atLogon, $every) -Settings $settings -Principal $principal -Description 'PAN: brings the Claude app back and sends held voice messages to threads (pan-client/thread-relay/RELAY.md)' -Force | Out-Null
Start-ScheduledTask -TaskName 'PAN Relay Guard'
Write-Output 'PAN Relay Guard installed and started'
