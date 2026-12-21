const path = require('path');
const WebSocket = require(path.join(__dirname, 'server', 'node_modules', 'ws'));

const ws = new WebSocket('ws://127.0.0.1:3000/ws');

ws.on('open', () => {
  console.log('WS connected successfully!');
  ws.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
});

ws.on('message', (data) => {
  console.log('WS received message:', data.toString());
  ws.close();
  process.exit(0);
});

ws.on('error', (err) => {
  console.error('WS error:', err.message);
  process.exit(1);
});

setTimeout(() => {
  console.error('WS test timed out');
  process.exit(1);
}, 3000);
