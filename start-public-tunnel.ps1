$ErrorActionPreference = "Continue"

Write-Host "======================================================================" -ForegroundColor Cyan
Write-Host "       MASTER STREAMER — WORLDWIDE PUBLIC BROADCAST TUNNEL" -ForegroundColor Yellow
Write-Host "======================================================================" -ForegroundColor Cyan
Write-Host ""

# Ensure relay server is running on port 3000
$port3000 = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if (!$port3000) {
    Write-Host "[!] Node.js relay server was not running. Starting it now..." -ForegroundColor Yellow
    $nodeExe = "C:\Users\Rohit Dhanorkar\bin\node\node.exe"
    $serverDir = "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\server"
    Start-Process -FilePath $nodeExe -ArgumentList "server.js" -WorkingDirectory $serverDir -NoNewWindow
    Start-Sleep -Seconds 2
}

$cloudflaredExe = "C:\Users\Rohit Dhanorkar\bin\cloudflared.exe"
if (!(Test-Path $cloudflaredExe)) {
    Write-Host "[ERROR] cloudflared.exe not found at $cloudflaredExe" -ForegroundColor Red
    Pause
    Exit
}

$logFile = "$env:TEMP\cloudflared_active_tunnel.log"
if (Test-Path $logFile) { Remove-Item -Force $logFile }

# Kill any previous cloudflared processes
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Host "Connecting to Cloudflare's Global Edge Network..." -ForegroundColor White
Write-Host "Requesting encrypted worldwide HTTPS URL (zero port forwarding)..." -ForegroundColor White
Write-Host ""

$tunnelProc = Start-Process -FilePath $cloudflaredExe -ArgumentList "tunnel --url http://localhost:3000 --logfile `"$logFile`"" -PassThru -NoNewWindow

$publicUrl = ""
Write-Host "Waiting for tunnel URL to generate" -NoNewline -ForegroundColor Gray
for ($i = 0; $i -lt 25; $i++) {
    Write-Host "." -NoNewline -ForegroundColor Gray
    Start-Sleep -Milliseconds 800
    if (Test-Path $logFile) {
        $logContent = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
        if ($logContent -match '(https://[a-zA-Z0-9-]+\.trycloudflare\.com)') {
            $publicUrl = $matches[1]
            break
        }
    }
}
Write-Host ""
Write-Host ""

if ($publicUrl) {
    # Copy to clipboard
    try { Set-Clipboard -Value $publicUrl } catch { }

    Write-Host "======================================================================" -ForegroundColor Green
    Write-Host "  SUCCESS! YOUR WORLDWIDE PUBLIC STREAM LINK IS READY:" -ForegroundColor Green
    Write-Host ""
    Write-Host "  >>>  $publicUrl  <<<" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "  * URL has been copied to your clipboard!" -ForegroundColor Green
    Write-Host "  * Opening the web player in your browser now..." -ForegroundColor Yellow
    Write-Host "  * Send this link to anyone in the world to listen live at 320 kbps!" -ForegroundColor White
    Write-Host "======================================================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "(Keep this window open while streaming. Press Ctrl+C or close to stop.)" -ForegroundColor Gray

    # Open link in default browser
    Start-Process $publicUrl
} else {
    Write-Host "[ERROR] Failed to retrieve public tunnel URL. Check your internet connection." -ForegroundColor Red
}

# Keep script running while tunnel is active
if ($tunnelProc) {
    $tunnelProc.WaitForExit()
}
