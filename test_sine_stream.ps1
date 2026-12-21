$sampleRate = 48000
$duration = 3
$totalSamples = $sampleRate * $duration
$freq = 440.0
$amplitude = 16000

$tcp = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 9000)
$tcpStream = $tcp.GetStream()

$framesPerChunk = 512
$chunkBytes = $framesPerChunk * 4
$chunk = New-Object byte[] $chunkBytes

$sampleIndex = 0
while ($sampleIndex -lt $totalSamples) {
    for ($i = 0; $i -lt $framesPerChunk; $i++) {
        $t = [double]($sampleIndex + $i) / $sampleRate
        $val = [int16]($amplitude * [Math]::Sin(2.0 * [Math]::PI * $freq * $t))
        $b1 = [byte]($val -band 0xFF)
        $b2 = [byte](($val -shr 8) -band 0xFF)
        
        # Left channel
        $chunk[$i * 4 + 0] = $b1
        $chunk[$i * 4 + 1] = $b2
        # Right channel
        $chunk[$i * 4 + 2] = $b1
        $chunk[$i * 4 + 3] = $b2
    }
    $tcpStream.Write($chunk, 0, $chunkBytes)
    $sampleIndex += $framesPerChunk
    Start-Sleep -Milliseconds 10
}

$tcpStream.Close()
$tcp.Close()
Write-Host "Audio test stream completed successfully!"
