# Music Scale Changer - companion app installer (per user, no admin rights needed).
# Installs to %LOCALAPPDATA%\MusicScaleChanger and registers it with Chrome and Edge,
# which then start it automatically whenever the extension needs it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar on
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$HostName    = '__HOST_NAME__'
$ExtensionId = '__EXTENSION_ID__'
$InstallDir  = Join-Path $env:LOCALAPPDATA 'MusicScaleChanger'
$BinDir      = Join-Path $InstallDir 'bin'
$Exe         = Join-Path $InstallDir 'msc-helper.exe'
$Manifest    = Join-Path $InstallDir "$HostName.json"

function Step($text) { Write-Host "`n> $text" -ForegroundColor Cyan }

Write-Host 'Music Scale Changer - companion app setup' -ForegroundColor Green

Step 'Copying the companion app'
Get-Process msc-helper -ErrorAction SilentlyContinue | Stop-Process -Force
New-Item -ItemType Directory -Force $BinDir | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'msc-helper.exe') $Exe -Force
Copy-Item (Join-Path $PSScriptRoot 'uninstall.ps1') (Join-Path $InstallDir 'uninstall.ps1') -Force
Copy-Item (Join-Path $PSScriptRoot 'Uninstall.cmd') (Join-Path $InstallDir 'Uninstall.cmd') -Force
Get-ChildItem $InstallDir -Recurse -File | Unblock-File

Step 'Downloading yt-dlp (fetches the video from YouTube)'
Invoke-WebRequest 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile (Join-Path $BinDir 'yt-dlp.exe')
Set-Content -Path (Join-Path $BinDir '.yt-dlp-last-update') -Value ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) -NoNewline

if ((Test-Path (Join-Path $BinDir 'ffmpeg.exe')) -and (Test-Path (Join-Path $BinDir 'ffprobe.exe'))) {
  Step 'ffmpeg already installed - skipping'
} else {
  Step 'Downloading ffmpeg (changes the pitch; about 100 MB, this can take a minute)'
  $zip = Join-Path $env:TEMP 'msc-ffmpeg.zip'
  $unzipDir = Join-Path $env:TEMP 'msc-ffmpeg'
  Invoke-WebRequest 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip
  if (Test-Path $unzipDir) { Remove-Item $unzipDir -Recurse -Force }
  Expand-Archive $zip $unzipDir -Force
  foreach ($tool in 'ffmpeg.exe', 'ffprobe.exe') {
    $found = Get-ChildItem $unzipDir -Recurse -Filter $tool | Select-Object -First 1
    if (-not $found) { throw "$tool was not found in the ffmpeg download." }
    Copy-Item $found.FullName (Join-Path $BinDir $tool) -Force
  }
  Remove-Item $zip, $unzipDir -Recurse -Force -ErrorAction SilentlyContinue
}

Step 'Registering with Chrome and Edge'
$manifestJson = [ordered]@{
  name            = $HostName
  description     = 'Music Scale Changer companion (fast downloads)'
  path            = $Exe
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($Manifest, $manifestJson)   # UTF-8 without BOM

foreach ($browserKey in 'HKCU:\Software\Google\Chrome\NativeMessagingHosts', 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts') {
  New-Item -Path "$browserKey\$HostName" -Value $Manifest -Force | Out-Null
}

Write-Host "`nDone! Fast mode is ready." -ForegroundColor Green
Write-Host 'Open a YouTube video and click the Music Scale Changer icon - it now says "Fast mode".'
Write-Host "To remove it later, run Uninstall.cmd in $InstallDir"
