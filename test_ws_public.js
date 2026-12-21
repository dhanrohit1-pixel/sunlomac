const fs = require('fs');
const path = require('path');
const WebSocket = require(path.join(__dirname, 'server', 'node_modules', 'ws'));

const tunnelFile = path.join(__dirname, 'public_tunnel_url.txt');
const activeUrl = fs.readFileSync(tunnelFile, 'utf8').trim();
const wsUrl = activeUrl.replace(/^http/, 'ws') + '/ws';
console.log('Testing connection to:', wsUrl);

const ws = new WebSocket(wsUrl);

ws.on('open', () => {
  console.log('WS OPENED successfully!');
  ws.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
});

ws.on('message', (data) => {
  console.log('WS MESSAGE received:', data.toString());
});

ws.on('close', (code, reason) => {
  console.log(`WS CLOSED: code=${code}, reason=${reason.toString()}`);
});

ws.on('error', (err) => {
  console.error('WS ERROR:', err.message);
});

setTimeout(() => {
  console.log('Done test.');
  process.exit(0);
}, 4000);
