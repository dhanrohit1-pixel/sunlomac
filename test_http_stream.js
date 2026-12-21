const http = require('http');

console.log('Requesting /stream?bitrate=128k ...');
http.get('http://127.0.0.1:3000/stream?bitrate=128k', (res) => {
  console.log('Status:', res.statusCode);
  console.log('Headers:', res.headers);
  let bytes = 0;
  res.on('data', (chunk) => {
    bytes += chunk.length;
    console.log('Received chunk:', chunk.length, 'Total:', bytes);
    if (bytes > 15000) {
      console.log('SUCCESS: Received MP3 audio stream data.');
      process.exit(0);
    }
  });
  setTimeout(() => {
    console.log('Finished waiting. Total bytes:', bytes);
    process.exit(0);
  }, 4000);
}).on('error', (err) => {
  console.error('Request error:', err.message);
  process.exit(1);
});
