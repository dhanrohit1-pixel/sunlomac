const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Precomputed CRC-32 table
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosTimeDate(date) {
  const yr = Math.max(1980, date.getFullYear());
  const dosTime = ((date.getHours() & 0x1f) << 11) |
                  ((date.getMinutes() & 0x3f) << 5) |
                  ((date.getSeconds() >> 1) & 0x1f);
  const dosDate = (((yr - 1980) & 0x7f) << 9) |
                  (((date.getMonth() + 1) & 0x0f) << 5) |
                  (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function isMacScriptOrText(relZipPath) {
  return relZipPath.endsWith('.sh') ||
         relZipPath.endsWith('.command') ||
         relZipPath.endsWith('/launcher') ||
         relZipPath.endsWith('Info.plist') ||
         relZipPath.endsWith('.txt') ||
         relZipPath.endsWith('.md');
}

function isUnixExecutable(relZipPath) {
  return relZipPath.endsWith('.sh') ||
         relZipPath.endsWith('.command') ||
         relZipPath.endsWith('/launcher') ||
         relZipPath.includes('/MacOS/');
}

function buildUnixZip(entries, outPath) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.zipPath, 'utf8');
    const { dosTime, dosDate } = dosTimeDate(entry.mtime || new Date());
    const flags = 0x0800; // UTF-8 filename

    let method = 0;
    let compressed = Buffer.alloc(0);
    let uncompSize = 0;
    let crc = 0;

    if (!entry.isDir) {
      const raw = entry.data;
      uncompSize = raw.length;
      crc = crc32(raw);
      const def = zlib.deflateRawSync(raw, { level: 6 });
      if (def.length < raw.length) {
        method = 8;
        compressed = def;
      } else {
        method = 0;
        compressed = raw;
      }
    }

    const compSize = compressed.length;

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed: 2.0
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compSize, 18);
    lfh.writeUInt32LE(uncompSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    // Central Directory Header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4); // version made by: Unix (3), spec 3.0
    cd.writeUInt16LE(20, 6);     // version needed: 2.0
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compSize, 20);
    cd.writeUInt32LE(uncompSize, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    const extAttr = entry.isDir
      ? (0x41ed0010 >>> 0) // drwxr-xr-x + DOS dir bit
      : (entry.exec ? (0x81ed0000 >>> 0) : (0x81a40000 >>> 0)); // -rwxr-xr-x or -rw-r--r--
    cd.writeUInt32LE(extAttr, 38);
    cd.writeUInt32LE(offset >>> 0, 42);

    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + compSize;
  }

  const cdStart = offset;
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length >>> 0, 12);
  eocd.writeUInt32LE(cdStart >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outPath, Buffer.concat([...localParts, cdBuf, eocd]));
}

function collectDir(fsDir, zipPrefix, entries, filterFn) {
  entries.push({ zipPath: zipPrefix, isDir: true, mtime: fs.statSync(fsDir).mtime });
  const items = fs.readdirSync(fsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    const full = path.join(fsDir, item.name);
    const zPath = zipPrefix + item.name + (item.isDirectory() ? '/' : '');
    if (filterFn && !filterFn(full, zPath, item.isDirectory())) continue;
    if (item.isDirectory()) {
      collectDir(full, zPath, entries, filterFn);
    } else {
      let data = fs.readFileSync(full);
      if (isMacScriptOrText(zPath)) {
        data = Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
      }
      entries.push({
        zipPath: zPath,
        isDir: false,
        exec: isUnixExecutable(zPath),
        mtime: fs.statSync(full).mtime,
        data
      });
    }
  }
}

function main() {
  const rootDir = __dirname;
  const outZip = process.argv[2] || path.join(rootDir, 'SUN_LO_macOS.zip');
  const top = 'SUN_LO_macOS/';
  const entries = [{ zipPath: top, isDir: true, mtime: new Date() }];

  // Root conveniences for 1-click macOS access
  collectDir(path.join(rootDir, 'macos', 'Install SUN LO.app'), top + 'Install SUN LO.app/', entries);
  for (const f of ['INSTALL_MAC.command', 'HOW_TO_INSTALL_MAC.txt']) {
    const full = path.join(rootDir, 'macos', f);
    const data = Buffer.from(fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
    entries.push({
      zipPath: top + f,
      isDir: false,
      exec: isUnixExecutable(top + f),
      mtime: fs.statSync(full).mtime,
      data
    });
  }

  // Root CMakeLists.txt
  const cmakeFull = path.join(rootDir, 'CMakeLists.txt');
  entries.push({
    zipPath: top + 'CMakeLists.txt',
    isDir: false,
    exec: false,
    mtime: fs.statSync(cmakeFull).mtime,
    data: Buffer.from(fs.readFileSync(cmakeFull, 'utf8').replace(/\r\n/g, '\n'), 'utf8')
  });

  // macos/, plugin/, server/ (excluding Windows binaries & transient files)
  collectDir(path.join(rootDir, 'macos'), top + 'macos/', entries, (full) => {
    const base = path.basename(full);
    if (base === '.DS_Store' || base.startsWith('._')) return false;
    return true;
  });
  collectDir(path.join(rootDir, 'plugin'), top + 'plugin/', entries, (full, zPath, isDir) => {
    const base = path.basename(full).toLowerCase();
    if (isDir && (base === 'build' || base === 'build-vs' || base === 'build-macos')) return false;
    return true;
  });
  collectDir(path.join(rootDir, 'server'), top + 'server/', entries, (full, zPath) => {
    const base = path.basename(full).toLowerCase();
    if (base.endsWith('.exe') || base === 'public_tunnel_url.txt' || base === '.ds_store' || base.startsWith('._')) return false;
    return true;
  });

  buildUnixZip(entries, outZip);
  const stat = fs.statSync(outZip);
  console.log(`Built clean Mac-only ZIP: ${outZip} (${(stat.size / (1024 * 1024)).toFixed(2)} MB, ${entries.length} entries)`);
}

main();
