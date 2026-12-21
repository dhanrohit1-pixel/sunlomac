$exe = 'C:\Users\Rohit Dhanorkar\Desktop\SUN_LO_Bundle\SUN LO.exe'
$proc = Start-Process -FilePath $exe -PassThru
Start-Sleep -Seconds 4
$info = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
if ($info) {
    Write-Host "Process running: ID=$($info.Id), Responding=$($info.Responding), Mem=$([math]::Round($info.WorkingSet64 / 1MB, 1))MB"
} else {
    Write-Host "Process did not start."
}

# Check WebView2 processes spawned by SUN LO
$webViews = Get-Process -Name 'msedgewebview2' -ErrorAction SilentlyContinue
if ($webViews) {
    Write-Host "Found $($webViews.Count) msedgewebview2 worker processes active!"
}

# Cleanly stop test process
Stop-Process -Id $proc.Id -Force
Write-Host "Test complete."
