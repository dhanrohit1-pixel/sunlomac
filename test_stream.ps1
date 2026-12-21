$client = New-Object System.Net.WebClient
$stream = $client.OpenRead('http://127.0.0.1:3000/stream')
$buf = New-Object byte[] 4096
$total = 0
$start = [DateTime]::Now
while (([DateTime]::Now - $start).TotalSeconds -lt 5) {
    $read = $stream.Read($buf, 0, $buf.Length)
    if ($read -gt 0) { $total += $read } else { break }
}
$stream.Close()
Write-Host "Total bytes in 5s: $total ($([Math]::Round($total / 5 / 1024, 1)) KB/s)"
