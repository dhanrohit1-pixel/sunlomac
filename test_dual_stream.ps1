# test_dual_stream.ps1
$sampleRate = 48000
$durationSec = 2
$freq = 440.0
$totalSamples = $sampleRate * $durationSec

Write-Host "Connecting to TCP ingest at 127.0.0.1:9000..."
$client = New-Object System.Net.Sockets.TcpClient
$client.Connect("127.0.0.1", 9000)
$stream = $client.GetStream()

Write-Host "Streaming $durationSec seconds of audio PCM..."
$chunkSamples = 512
$buffer = New-Object byte[] ($chunkSamples * 4)

$timeStep = 1.0 / $sampleRate
$t = 0.0

$chunks = [int]($totalSamples / $chunkSamples)
for ($i = 0; $i -lt $chunks; $i++) {
    for ($s = 0; $s -lt $chunkSamples; $s++) {
        $val = [int16]([math]::Sin(2.0 * [math]::PI * $freq * $t) * 16000)
        $t += $timeStep
        $bytes = [System.BitConverter]::GetBytes($val)
        # Left channel
        $buffer[$s * 4 + 0] = $bytes[0]
        $buffer[$s * 4 + 1] = $bytes[1]
        # Right channel
        $buffer[$s * 4 + 2] = $bytes[0]
        $buffer[$s * 4 + 3] = $bytes[1]
    }
    $stream.Write($buffer, 0, $buffer.Length)
    Start-Sleep -Milliseconds 10
}

$client.Close()
Write-Host "TCP stream test complete."
