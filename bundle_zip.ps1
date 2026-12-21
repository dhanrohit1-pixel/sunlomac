$src = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\ios'
$dest = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\dist\SUN_BHAI_Bundle\ios'
if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
Copy-Item -Path $src -Destination $dest -Recurse -Force

$bundlePath = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\dist\SUN_BHAI_Bundle'
$zipPath = 'C:\Users\Rohit Dhanorkar\Desktop\SUN_BHAI_v1.0.zip'
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path "$bundlePath\*" -DestinationPath $zipPath -Force

$item = Get-Item $zipPath
Write-Host "SUCCESS: Packaged to $zipPath ($([math]::Round($item.Length / 1MB, 2)) MB)"
