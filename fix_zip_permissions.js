const fs = require('fs');
const path = require('path');

const zipPath = process.argv[2] || path.join(__dirname, 'SUN_LO_v1.0.zip');
if (!fs.existsSync(zipPath)) {
  console.error('ZIP file not found:', zipPath);
  process.exit(1);
}

const buf = fs.readFileSync(zipPath);
let modifiedCount = 0;

// 1. Scan and normalize Local File Headers (0x04034b50)
for (let i = 0; i < buf.length - 30; i++) {
  if (buf[i] === 0x50 && buf[i+1] === 0x4b && buf[i+2] === 0x03 && buf[i+3] === 0x04) {
    const fnLen = buf.readUInt16LE(i + 26);
    for (let j = 0; j < fnLen; j++) {
      if (buf[i + 30 + j] === 0x5c) { // '\' -> '/'
        buf[i + 30 + j] = 0x2f;
      }
    }
  }
}

// 2. Scan and patch Central Directory Headers (0x02014b50)
for (let i = 0; i < buf.length - 46; i++) {
  if (buf[i] === 0x50 && buf[i+1] === 0x4b && buf[i+2] === 0x01 && buf[i+3] === 0x02) {
    const fnLen = buf.readUInt16LE(i + 28);
    for (let j = 0; j < fnLen; j++) {
      if (buf[i + 46 + j] === 0x5c) { // '\' -> '/'
        buf[i + 46 + j] = 0x2f;
      }
    }
    const name = buf.toString('utf8', i + 46, i + 46 + fnLen);

    // Set Host System to Unix (3)
    buf[i + 5] = 3;

    const isDirectory = name.endsWith('/');
    const isExecutable = !isDirectory && (
      name.endsWith('.command') ||
      name.endsWith('.sh') ||
      name.endsWith('launcher') ||
      name.includes('/MacOS/') ||
      name.includes('/bin/')
    );

    if (isDirectory) {
      // 0o040755 << 16 | 0x10 = 0x41ED0010 (directory: drwxr-xr-x)
      buf.writeUInt32LE(0x41ED0010 >>> 0, i + 38);
    } else if (isExecutable) {
      // 0o100755 << 16 = 0x81ED0000 (regular executable file: -rwxr-xr-x)
      buf.writeUInt32LE(0x81ED0000 >>> 0, i + 38);
      console.log('Set 0755 (rwxr-xr-x) executable permissions for:', name);
      modifiedCount++;
    } else {
      // 0o100644 << 16 = 0x81A40000 (regular file: -rw-r--r--)
      buf.writeUInt32LE(0x81A40000 >>> 0, i + 38);
    }
  }
}

fs.writeFileSync(zipPath, buf);
console.log(`Successfully patched ZIP archive (${path.basename(zipPath)}). Marked ${modifiedCount} scripts with Unix executable permissions.`);
