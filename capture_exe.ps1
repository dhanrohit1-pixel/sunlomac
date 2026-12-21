Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$exePath = 'C:\Users\Rohit Dhanorkar\Desktop\SUN_LO_Bundle\SUN LO.exe'
$proc = Start-Process -FilePath $exePath -PassThru
Start-Sleep -Seconds 3

$screen = [System.Windows.Forms.Screen]::PrimaryScreen
$bounds = $screen.Bounds
$bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)

$outPath = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\brain\3875924e-5d8f-4202-9fc6-21e25fd34b76\sun_lo_opengl_desktop_capture.png'
$bitmap.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bitmap.Dispose()

Write-Host "Process ID: $($proc.Id), Responding: $($proc.Responding)"
Stop-Process -Id $proc.Id -Force
Write-Host "Captured screenshot to $outPath"
