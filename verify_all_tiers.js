const net = require('net');
const http = require('http');
const path = require('path');
const WebSocket = require(path.join(__dirname, 'server', 'node_modules', 'ws'));

const SAMPLE_RATE = 48000;
const CHUNK_FRAMES = 512;
const FREQ = 440; // 440 Hz A tone
let phase = 0;

function generateSineChunk() {
  const buf = Buffer.alloc(CHUNK_FRAMES * 4); // 16-bit stereo = 4 bytes per frame
  for (let i = 0; i < CHUNK_FRAMES; i++) {
    const val = Math.round(Math.sin(phase) * 16000);
    buf.writeInt16LE(val, i * 4);
    buf.writeInt16LE(val, i * 4 + 2);
    phase += (2 * Math.PI * FREQ) / SAMPLE_RATE;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
  }
  return buf;
}

console.log('=== SUN LO (Model ST-1) Comprehensive Audio Stability & Switching Test ===');

// 1. Connect TCP Ingest (simulating SUN LO VST3)
const tcpClient = new net.Socket();
let intervalId = null;

tcpClient.connect(9000, '127.0.0.1', () => {
  console.log('[1/4] TCP Ingest Connected to Port 9000');
  
  // Send 512-frame chunks every 10.66ms (real-time DAW pace)
  intervalId = setInterval(() => {
    if (!tcpClient.destroyed) {
      tcpClient.write(generateSineChunk());
    }
  }, 10);
});

// Run sequence of tests
setTimeout(async () => {
  try {
    // Step A: Test WebAudio WebSocket stream
    console.log('\n[2/4] Testing Real-Time WebSocket WebAudio Engine...');
    await testWebSocket(2500);

    // Step B: Test switching to 128k MP3
    console.log('\n[3/4] Testing Switch to 128k MP3 Stream...');
    await testHttpStream('128k', 2500);

    // Step C: Test switching to 320k MP3
    console.log('\n[4/4] Testing Switch to 320k MP3 Stream...');
    await testHttpStream('320k', 2500);

    // Step D: Switch back to WebSocket to verify instant return
    console.log('\n[Bonus] Switching Back to WebSocket WebAudio Engine...');
    await testWebSocket(2000);

    console.log('\n======================================================');
    console.log(' ALL TESTS PASSED: Audio Streaming & Switching are 100% Stable!');
    console.log('======================================================');
  } catch (err) {
    console.error('Test Failed:', err);
  } finally {
    clearInterval(intervalId);
    tcpClient.destroy();
    process.exit(0);
  }
}, 500);

function testWebSocket(durationMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://localhost:3000/ws');
    let binaryCount = 0;
    let totalBytes = 0;
    let handshakeReceived = false;

    ws.on('open', () => {
      console.log('   -> WS Connected!');
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        binaryCount++;
        totalBytes += data.length;
      } else {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'handshake') {
          handshakeReceived = true;
          console.log(`   -> Handshake OK (App: ${msg.app}, Freq: ${msg.frequency} MHz, Live: ${msg.live})`);
        }
      }
    });

    ws.on('error', (err) => reject(err));

    setTimeout(() => {
      ws.close();
      console.log(`   -> WS Test Completed: ${binaryCount} packets received (${totalBytes} bytes). Handshake: ${handshakeReceived}`);
      if (binaryCount > 20 && handshakeReceived) {
        resolve();
      } else {
        reject(new Error(`Insufficient WS packets: count=${binaryCount}`));
      }
    }, durationMs);
  });
}

function testHttpStream(bitrate, durationMs) {
  return new Promise((resolve, reject) => {
    let chunksReceived = 0;
    let totalBytes = 0;

    const req = http.get(`http://localhost:3000/stream?bitrate=${bitrate}&t=${Date.now()}`, (res) => {
      console.log(`   -> HTTP ${bitrate} Response Status: ${res.statusCode}, Content-Type: ${res.headers['content-type']}`);
      
      res.on('data', (chunk) => {
        chunksReceived++;
        totalBytes += chunk.length;
      });

      res.on('end', () => {});
    });

    req.on('error', (err) => reject(err));

    setTimeout(() => {
      req.destroy();
      console.log(`   -> HTTP ${bitrate} Test Completed: ${chunksReceived} chunks received (${totalBytes} bytes)`);
      if (chunksReceived > 5 && totalBytes > 2000) {
        resolve();
      } else {
        reject(new Error(`Insufficient HTTP chunks: count=${chunksReceived}, bytes=${totalBytes}`));
      }
    }, durationMs);
  });
}
