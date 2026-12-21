$ErrorActionPreference = 'Stop'

$rootDir = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer'
$builtVst3 = Join-Path $rootDir 'build-vs\plugin\MasterStreamer_artefacts\Release\VST3\SUN LO.vst3'
$builtExe  = Join-Path $rootDir 'build-vs\plugin\MasterStreamer_artefacts\Release\Standalone\SUN LO.exe'
$builtApk  = Join-Path $rootDir 'SUN_LO_Receiver.apk'
$vst3InstallDir = 'C:\Program Files\Common Files\VST3\SUN LO.vst3'
$distDir = Join-Path $rootDir 'dist\SUN_LO_Bundle'

# 0. Cleanly stop any stale background server or tunnel processes before replacing binaries
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*server.js*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

# 1. Update System Program Files VST3 and Server
if (Test-Path $vst3InstallDir) { Remove-Item -Recurse -Force $vst3InstallDir }
Copy-Item -Path $builtVst3 -Destination $vst3InstallDir -Recurse -Force
Write-Host "Updated System VST3 at $vst3InstallDir"

try {
    foreach ($legacyName in @('SUN BHAI.vst3', 'Master Streamer.vst3')) {
        $vst3Legacy = Join-Path 'C:\Program Files\Common Files\VST3' $legacyName
        if (Test-Path $vst3Legacy) { Remove-Item -Recurse -Force $vst3Legacy -ErrorAction SilentlyContinue }
    }
} catch {}

try {
    $vst3ServerDir = 'C:\Program Files\Common Files\VST3\server'
    if (Test-Path $vst3ServerDir) { Remove-Item -Recurse -Force $vst3ServerDir }
    Copy-Item -Path (Join-Path $rootDir 'server') -Destination $vst3ServerDir -Recurse -Force
    Write-Host "Updated System VST3 Server (+ cloudflared.exe) at $vst3ServerDir"
} catch {
    Write-Host "Note: Server folder update notice: $_"
}

# 2. Populate Complete All-in-One Dist Bundle
if (!(Test-Path $distDir)) { New-Item -ItemType Directory -Path $distDir -Force | Out-Null }

$distVst3 = Join-Path $distDir 'SUN LO.vst3'
if (Test-Path $distVst3) { Remove-Item -Recurse -Force $distVst3 }
Copy-Item -Path $builtVst3 -Destination $distVst3 -Recurse -Force
Copy-Item -Path $builtExe -Destination (Join-Path $distDir 'SUN LO.exe') -Force

if (Test-Path $builtApk) {
    Copy-Item -Path $builtApk -Destination (Join-Path $distDir 'SUN_LO_Receiver.apk') -Force
    Copy-Item -Path $builtApk -Destination (Join-Path $distDir 'SUN LO.apk') -Force
}

$distServerDir = Join-Path $distDir 'server'
if (Test-Path $distServerDir) { Remove-Item -Recurse -Force $distServerDir }
Copy-Item -Path (Join-Path $rootDir 'server') -Destination $distServerDir -Recurse -Force

$macSrc = Join-Path $rootDir 'macos'
$macDest = Join-Path $distDir 'macos'
if (Test-Path $macDest) { Remove-Item -Recurse -Force $macDest }
Copy-Item -Path $macSrc -Destination $macDest -Recurse -Force

$iosSrc = Join-Path $rootDir 'ios'
$iosDest = Join-Path $distDir 'ios'
if (Test-Path $iosDest) { Remove-Item -Recurse -Force $iosDest }
Copy-Item -Path $iosSrc -Destination $iosDest -Recurse -Force

$pluginSrc = Join-Path $rootDir 'plugin'
$pluginDest = Join-Path $distDir 'plugin'
if (Test-Path $pluginDest) { Remove-Item -Recurse -Force $pluginDest }
Copy-Item -Path $pluginSrc -Destination $pluginDest -Recurse -Force

Copy-Item -Path (Join-Path $rootDir 'CMakeLists.txt') -Destination (Join-Path $distDir 'CMakeLists.txt') -Force

# Place Mac 1-Click App & Guide at bundle root for instant access
$rootApp = Join-Path $distDir 'Install SUN LO.app'
if (Test-Path $rootApp) { Remove-Item -Recurse -Force $rootApp }
Copy-Item -Path (Join-Path $macSrc 'Install SUN LO.app') -Destination $rootApp -Recurse -Force
Copy-Item -Path (Join-Path $macSrc 'INSTALL_MAC.command') -Destination (Join-Path $distDir 'INSTALL_MAC.command') -Force
Copy-Item -Path (Join-Path $macSrc 'HOW_TO_INSTALL_MAC.txt') -Destination (Join-Path $distDir 'HOW_TO_INSTALL_MAC.txt') -Force

# Ensure no stale dist\SUN_LO_macOS split folder or old zips remain
$staleMacDist = Join-Path $rootDir 'dist\SUN_LO_macOS'
if (Test-Path $staleMacDist) { Remove-Item -Recurse -Force $staleMacDist }
foreach ($oldRootZip in @('SUN_LO_v1.0.zip', 'SUN_LO_macOS_v1.0.zip', 'SUN_BHAI_v1.0.zip', 'macos.zip')) {
    $p = Join-Path $rootDir $oldRootZip
    if (Test-Path $p) { Remove-Item -Force $p }
}

# 3. Create ONE SINGLE ALL-IN-ONE FINAL ZIP FILE
$finalZipName = 'SUN_LO_v2.0_Final.zip'
$tempZip = Join-Path $rootDir $finalZipName
if (Test-Path $tempZip) { Remove-Item -Force $tempZip }

$filesToZip = Get-ChildItem -Path $distDir
Compress-Archive -Path $filesToZip.FullName -DestinationPath $tempZip -Force

# Patch ZIP Central Directory for Unix POSIX executable attributes (0755) and forward slashes for macOS
$nodeExe = 'node'
if (Test-Path 'C:\Program Files\nodejs\node.exe') { $nodeExe = 'C:\Program Files\nodejs\node.exe' }
& $nodeExe (Join-Path $rootDir 'fix_zip_permissions.js') $tempZip

$zipItem = Get-Item $tempZip
Write-Host "Created SINGLE ALL-IN-ONE ZIP: $finalZipName ($([math]::Round($zipItem.Length / 1MB, 2)) MB)"

# 4. Deploy clean final files to Desktop & OneDrive Desktop (remove old duplicate zips)
$destDirs = @(
    'C:\Users\Rohit Dhanorkar\Desktop',
    'C:\Users\Rohit Dhanorkar\OneDrive\Desktop'
)

foreach ($targetDir in $destDirs) {
    if (Test-Path $targetDir) {
        # Remove previous fragmented/legacy zip files so ONLY ONE single zip exists
        foreach ($staleName in @('SUN_LO_v1.0.zip', 'SUN_LO_macOS_v1.0.zip', 'SUN_BHAI_v1.0.zip', 'SUN_LO_Final.zip')) {
            $stalePath = Join-Path $targetDir $staleName
            if (Test-Path $stalePath) { Remove-Item -Force $stalePath }
        }
        $staleMacDirDesktop = Join-Path $targetDir 'SUN_LO_macOS'
        if (Test-Path $staleMacDirDesktop) { Remove-Item -Recurse -Force $staleMacDirDesktop }

        # Copy the SINGLE final zip containing everything
        Copy-Item -Path $tempZip -Destination (Join-Path $targetDir $finalZipName) -Force

        # Update local Standalone EXE + server right on Desktop
        Copy-Item -Path $builtExe -Destination (Join-Path $targetDir 'SUN LO.exe') -Force
        $desktopServerDir = Join-Path $targetDir 'server'
        if (Test-Path $desktopServerDir) { Remove-Item -Recurse -Force $desktopServerDir }
        Copy-Item -Path (Join-Path $rootDir 'server') -Destination $desktopServerDir -Recurse -Force

        # Update unzipped bundle folder
        $destFolder = Join-Path $targetDir 'SUN_LO_Bundle'
        if (Test-Path $destFolder) { Remove-Item -Recurse -Force $destFolder }
        Copy-Item -Path $distDir -Destination $destFolder -Recurse -Force

        $extractedFinal = Join-Path $targetDir 'SUN_LO_v2.0_Final'
        if (Test-Path $extractedFinal) {
            $extractedServer = Join-Path $extractedFinal 'server'
            if (Test-Path $extractedServer) { Remove-Item -Recurse -Force $extractedServer }
            Copy-Item -Path (Join-Path $rootDir 'server') -Destination $extractedServer -Recurse -Force
        }

        Write-Host "Deployed SINGLE FINAL ZIP ($finalZipName) + Standalone + SUN_LO_Bundle to: $targetDir"
    }
}

Write-Host "ALL DEPLOYMENTS COMPLETED SUCCESSFULLY!"
