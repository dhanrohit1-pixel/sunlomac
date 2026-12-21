const net = require('net');
const path = require('path');
const fs = require('fs');
const WebSocket = require(path.join(__dirname, 'server', 'node_modules', 'ws'));

console.log('--- TESTING FULL AUDIO PIPELINE VIA PUBLIC CLOUDFLARE EDGE ---');

const tunnelFile = path.join(__dirname, 'public_tunnel_url.txt');
const activeUrl = fs.readFileSync(tunnelFile, 'utf8').trim();
const wsUrl = activeUrl.replace(/^http/, 'ws') + '/ws';
console.log('Connecting to Edge WebSocket at:', wsUrl);

// 1. Connect WebSocket client
const ws = new WebSocket(wsUrl);
ws.binaryType = 'arraybuffer';

let totalAudioPacketsReceived = 0;
let totalAudioBytesReceived = 0;

ws.on('open', () => {
  console.log('[Test Client] WebSocket connected!');

  // 2. Start TCP audio streaming from simulated VST3
  setTimeout(() => {
    console.log('[Test VST3] Connecting to TCP 9000...');
    const tcp = new net.Socket();
    tcp.connect(9000, '127.0.0.1', () => {
      console.log('[Test VST3] Connected! Streaming 20 chunks of audio PCM...');
      let count = 0;
      const interval = setInterval(() => {
        // 512 frames * 4 bytes = 2048 bytes
        const buf = Buffer.alloc(2048);
        for (let i = 0; i < 512; i++) {
          const val = Math.round(Math.sin(i * 0.1) * 16000);
          buf.writeInt16LE(val, i * 4);
          buf.writeInt16LE(val, i * 4 + 2);
        }
        tcp.write(buf);
        count++;
        if (count >= 20) {
          clearInterval(interval);
          setTimeout(() => {
            tcp.end();
            console.log('[Test VST3] Finished streaming.');
          }, 200);
        }
      }, 15);
    });
  }, 300);
});

ws.on('message', (data, isBinary) => {
  if (isBinary || data instanceof ArrayBuffer) {
    totalAudioPacketsReceived++;
    totalAudioBytesReceived += data.byteLength || data.length;
  } else {
    console.log('[Test Client] Text message:', data.toString());
  }
});

setTimeout(() => {
  console.log(`\n=== TEST RESULTS ===`);
  console.log(`Audio Packets Received: ${totalAudioPacketsReceived}`);
  console.log(`Audio Bytes Received:   ${totalAudioBytesReceived}`);
  if (totalAudioPacketsReceived > 0 && totalAudioBytesReceived > 0) {
    console.log('✅ TEST PASSED: Real-time audio flowed from VST3 -> Server -> WebAudio Client!');
    process.exit(0);
  } else {
    console.error('❌ TEST FAILED: No audio packets reached the client.');
    process.exit(1);
  }
}, 2500);
