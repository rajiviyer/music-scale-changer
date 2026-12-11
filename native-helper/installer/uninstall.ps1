# Music Scale Changer - remove the companion app.
$ErrorActionPreference = 'Continue'
$HostName   = '__HOST_NAME__'
$InstallDir = Join-Path $env:LOCALAPPDATA 'MusicScaleChanger'

Get-Process msc-helper -ErrorAction SilentlyContinue | Stop-Process -Force
foreach ($browserKey in 'HKCU:\Software\Google\Chrome\NativeMessagingHosts', 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts') {
  Remove-Item "$browserKey\$HostName" -Force -ErrorAction SilentlyContinue
}
# Delete the folder after this script exits (it may be running from inside it).
Start-Process cmd.exe -ArgumentList '/c', "timeout /t 2 >nul & rmdir /s /q `"$InstallDir`"" -WindowStyle Hidden
Write-Host 'Companion app removed. The extension keeps working (downloads record while the video plays).' -ForegroundColor Green
