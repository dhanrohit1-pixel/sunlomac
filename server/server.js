/**
 * SUN LO (Model ST-1) - High-Fidelity Master Audio Broadcaster & Receiver Engine
 * Multi-Session Isolated Zero-Latency Streaming Server (v2.0.0)
 *
 * Architecture:
 * 1. Multi-Session Isolated Audio Routing (Zero Stream Collision)
 * 2. Instant Session Expiry on Plugin Removal
 * 3. Self-Verifying Global Cloudflare Edge Tunnel Engine:
 *    - Cloudflare Edge (HTTP/2 + auto QUIC fallback)
 *    - Preflight End-to-End Verification (DNS/DoH + HTTPS /health + WSS /ws handshake)
 *      performed BEFORE any public link is advertised, eliminating dead links
 *      and OS DNS negative caching.
 */

const net = require('net');
const http = require('http');
const https = require('https');
const os = require('os');
const express = require('express');
const WebSocket = require('ws');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const dns = require('dns');
const cors = require('cors');

// Prefer IPv4 first on hosts/routers without working IPv6 internet routing
if (typeof dns.setDefaultResultOrder === 'function') {
  try { dns.setDefaultResultOrder('ipv4first'); } catch (_) {}
}
const cfDnsResolver = new dns.promises.Resolver();
cfDnsResolver.setServers(['1.1.1.1', '1.0.0.1']);
const googleDnsResolver = new dns.promises.Resolver();
googleDnsResolver.setServers(['8.8.8.8', '8.8.4.4']);

const SERVER_VERSION = '3.6.1';
const TCP_PORT = parseInt(process.env.TCP_PORT || '9000', 10);
const HTTP_PORT = parseInt(process.env.HTTP_PORT || '3000', 10);
const SAMPLE_RATE = parseInt(process.env.SAMPLE_RATE || '48000', 10);
const CHANNELS = parseInt(process.env.CHANNELS || '2', 10);

// Pure-JS/WASM libopus 1.4 encoder (ZERO FFmpeg pipe buffering, exact 20.0ms frame pacing!)
let OpusScriptLib = null;
try {
  OpusScriptLib = require('opusscript');
  console.log('[Codec Engine] opusscript (libopus 1.4 WASM) loaded — exact 20ms zero-burst Opus ENABLED!');
} catch (_) {
  console.log('[Codec Engine] opusscript not installed — falling back to FFmpeg libopus pipe.');
}

// Optional pure-JS WebRTC engine (werift) for direct P2P / Global TURN UDP streaming
let weriftLib = null;
try {
  weriftLib = require('werift');
  console.log('[WebRTC P2P] werift engine loaded — direct UDP DataChannel ENABLED (auto-fallback to WS relay).');
} catch (_) {
  console.log('[WebRTC P2P] werift not installed — running in WebSocket relay mode.');
}
const MAX_P2P_PEERS = 8;
const DEFAULT_HOST_ICE_SERVERS = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
];
let hostIceCache = { expiresAt: 0, iceServers: DEFAULT_HOST_ICE_SERVERS, turnEnabled: false };

// ---------------------------------------------------------------------------
// Permanent Cloud WebSocket Relay Config (Zero cloudflared / Zero 530 outages!)
// Set SUNLO_RELAY_URL env var or create server/relay_config.json:
//   { "relayUrl": "https://sunlo-relay.onrender.com", "relaySecret": "" }
// ---------------------------------------------------------------------------
let configuredRelayUrl = String(process.env.SUNLO_RELAY_URL || '').trim().replace(/\/+$/, '');
let configuredRelaySecret = String(process.env.SUNLO_RELAY_SECRET || '').trim();
try {
  const relayCfgPath = path.join(__dirname, 'relay_config.json');
  if (fs.existsSync(relayCfgPath)) {
    const rawCfg = JSON.parse(fs.readFileSync(relayCfgPath, 'utf8'));
    if (!configuredRelayUrl && typeof rawCfg.relayUrl === 'string' && /^https?:\/\//i.test(rawCfg.relayUrl.trim())) {
      configuredRelayUrl = rawCfg.relayUrl.trim().replace(/\/+$/, '');
    }
    if (!configuredRelaySecret && typeof rawCfg.relaySecret === 'string') {
      configuredRelaySecret = rawCfg.relaySecret.trim();
    }
  }
} catch (err) {
  console.warn('[Relay Config Warning]', err.message);
}
const relayEnabled = Boolean(configuredRelayUrl);
if (relayEnabled) {
  console.log(`[Relay Mode] Permanent Cloud WebSocket Relay ENABLED: ${configuredRelayUrl}`);
}

let tcpListening = false;
let httpListening = false;
let tcpRetryCount = 0;
let httpRetryCount = 0;

// ---------------------------------------------------------------------------
// Global Self-Verifying Cloudflare Tunnel State (Cloudflare Edge Only)
// ---------------------------------------------------------------------------
let isShuttingDown = false;
let preferredProvider = 'cloudflare';
let configuredPublicUrl = '';
let configuredBackupUrl = '';

const tunnelRoutes = {
  cloudflare: {
    name: 'Cloudflare Edge',
    url: null,
    verified: false,
    status: 'initializing',
    lastError: '',
    protocol: 'http2',
    proc: null,
    failCount: 0,
    restartTimer: null,
    gen: 0
  }
};

const tunnelLocations = process.platform === 'win32'
  ? [
      path.join(__dirname, '..', 'public_tunnel_url.txt'),
      'C:\\Program Files\\Common Files\\VST3\\public_tunnel_url.txt',
      path.join(__dirname, 'public_tunnel_url.txt'),
      path.join(os.homedir(), 'Desktop', 'public_tunnel_url.txt'),
      path.join(os.homedir(), 'Desktop', 'SUN_LO_v2.0_Final', 'public_tunnel_url.txt')
    ]
  : [
      path.join(os.homedir(), 'Library', 'Application Support', 'SUN LO', 'public_tunnel_url.txt'),
      path.join(__dirname, '..', 'public_tunnel_url.txt'),
      path.join(__dirname, 'public_tunnel_url.txt')
    ];

// Clean stale cached tunnel URLs on startup so dead links from prior runs are never advertised
for (const loc of tunnelLocations) {
  try { if (fs.existsSync(loc)) fs.unlinkSync(loc); } catch (_) {}
}

// ---------------------------------------------------------------------------
// Multi-Session Manager (Full Stream Isolation & Lifecycle Expiry)
// ---------------------------------------------------------------------------
const sessions = new Map();

function createSession(sessionId) {
  const id = (sessionId && typeof sessionId === 'string')
    ? sessionId.trim()
    : ('sl_' + Math.random().toString(36).substring(2, 10));

  const s = {
    id,
    createdAt: Date.now(),
    active: true,
    expired: false,
    expiredAt: null,
    tcpSocket: null,
    wsClients: new Set(),
    nextSpeakerId: 2,
    relayUplink: null,
    relayReconnectTimer: null,
    relayBackoffMs: 1000,
    relayStats: { opusEco: 0, opusHq: 0, opusMaster: 0, adpcm: 0, total: 0, p2pActive: 0 },
    p2pPeers: new Map(),
    streamTier: 'realtime',
    broadcastFrequency: 98.5,
    broadcastPeakL: 0,
    broadcastPeakR: 0,
    lastPeakBroadcast: 0,
    disconnectTimer: null,
    pcmRemainder: Buffer.alloc(0),
    wsPcmChunks: [],
    wsPcmBytes: 0,
    wsFlushTimer: null,
    adpcmRemainder: Buffer.alloc(0),
    adpcmBatchChunks: [],
    adpcmBatchBytes: 0,
    adpcmFlushTimer: null,
    totalBytesIngested: 0,
    controlState: {
      lowCut: 20,
      bufferMs: 100,
      airTone: 0,
      pan: 0,
      faderReturn: 0.75,
      monoCheck: false,
      phaseInvert: false,
      swapChannels: false,
      muteL: false,
      muteR: false
    },
    dawMetadata: {
      trackName: 'MASTER BUS // MIXDOWN',
      bpm: 0.0,
      timeSig: '4/4',
      key: 'NO INPUT',
      timecode: '00:00',
      isPlaying: false
    },
    streamTiers: (() => {
      const makeTier = (bitrate, name, maxBufferSize) => ({
        bitrate,
        name,
        listeners: new Set(),
        wsListeners: new Set(),
        recentChunks: [],
        recentBufferSize: 0,
        maxBufferSize,
        ffmpeg: null,
        wsBatchChunks: [],
        wsBatchBytes: 0,
        wsBatchTimer: null
      });
      const makeOpusTier = (bitrate, name) => ({
        bitrate,
        name,
        wsListeners: new Set(),
        ffmpeg: null,
        opusEnc: null,
        opusPcmRem: Buffer.alloc(0),
        oggRemainder: Buffer.alloc(0),
        pageCount: 0,
        packetBatch: [],
        batchTimer: null,
        opusHead: null,
        seq: 0,
        startMs: Date.now()
      });
      return {
        eco: makeTier('128k', 'Fast Eco (128k MP3)', 8 * 1024),
        low: makeTier('192k', 'Auto / Studio Low-Latency (192k MP3)', 12 * 1024),
        hq:  makeTier('320k', 'Studio Fidelity (320k MP3)', 16 * 1024),
        opus_eco:    makeOpusTier('128k', 'Fast Eco Opus (128k Stereo Music)'),
        opus_hq:     makeOpusTier('256k', 'Realtime Master Opus (256k Stereo Music)'),
        opus_master: makeOpusTier('320k', 'Studio Mastering Opus (320k Stereo Music)')
      };
    })()
  };
  sessions.set(id, s);
  console.log(`[Session Manager] Created isolated session: ${id}`);
  return s;
}

function getSession(sessionId) {
  if (!sessionId) return null;
  return sessions.get(sessionId.trim()) || null;
}

function getOrCreateSession(sessionId) {
  let s = getSession(sessionId);
  if (!s) {
    s = createSession(sessionId);
  }
  return s;
}

function resolveListenerSession(requestedId) {
  const cleanId = (requestedId && typeof requestedId === 'string') ? requestedId.trim() : '';
  if (cleanId && cleanId !== 'default') {
    return getSession(cleanId);
  }

  const def = getSession('default');
  if (def && !def.expired && (def.tcpSocket !== null || hasActiveBroadcasterWs(def))) {
    return def;
  }

  let newestActive = null;
  for (const s of sessions.values()) {
    if (s && s.active && !s.expired && (s.tcpSocket !== null || hasActiveBroadcasterWs(s))) {
      newestActive = s;
    }
  }
  return newestActive || def;
}

function hasActiveBroadcasterWs(session) {
  if (!session) return false;
  for (const ws of session.wsClients) {
    if (ws.isBroadcaster && ws.readyState === 1) {
      return true;
    }
  }
  return false;
}

function expireSession(sessionId) {
  if (!sessionId) return;
  const session = sessions.get(sessionId.trim());
  if (!session || session.expired) return;

  console.log(`\n[Session Manager] EXPIRED: Session ${session.id} terminated by host.`);
  session.active = false;
  session.expired = true;
  session.expiredAt = Date.now();

  if (session.disconnectTimer) {
    clearTimeout(session.disconnectTimer);
    session.disconnectTimer = null;
  }
  if (session.wsFlushTimer) {
    clearTimeout(session.wsFlushTimer);
    session.wsFlushTimer = null;
  }
  if (session.adpcmFlushTimer) {
    clearTimeout(session.adpcmFlushTimer);
    session.adpcmFlushTimer = null;
  }
  session.wsPcmChunks = [];
  session.wsPcmBytes = 0;
  session.adpcmBatchChunks = [];
  session.adpcmBatchBytes = 0;
  session.adpcmRemainder = Buffer.alloc(0);

  if (session.relayPingTimer) {
    clearInterval(session.relayPingTimer);
    session.relayPingTimer = null;
  }
  if (session.relayReconnectTimer) {
    clearTimeout(session.relayReconnectTimer);
    session.relayReconnectTimer = null;
  }
  if (session.relayUplink) {
    try {
      if (session.relayUplink.readyState === 1) {
        session.relayUplink.send(JSON.stringify({
          type: 'session_expire',
          sessionId: session.id,
          message: 'This session has expired, please ask the host for a new link'
        }));
      }
      session.relayUplink.close(1000, 'Session Expired');
    } catch (_) {}
    session.relayUplink = null;
  }
  closeAllP2pPeers(session, true);
  session.relayStats = { opusEco: 0, opusHq: 0, opusMaster: 0, adpcm: 0, total: 0, p2pActive: 0 };

  const expirePayload = JSON.stringify({
    type: 'session_expired',
    sessionId: session.id,
    message: 'This session has expired, please ask the host for a new link'
  });

  for (const ws of session.wsClients) {
    if (ws.readyState === 1) {
      try { ws.send(expirePayload); } catch (_) {}
      try { ws.close(1000, 'Session Expired'); } catch (_) {}
    }
  }
  session.wsClients.clear();

  for (const tierKey of Object.keys(session.streamTiers)) {
    const tier = session.streamTiers[tierKey];
    if (tier.ffmpeg) {
      try {
        tier.ffmpeg.stdin.end();
        tier.ffmpeg.kill('SIGTERM');
      } catch (_) {}
      tier.ffmpeg = null;
    }
    if (tier.opusEnc) {
      try { tier.opusEnc.delete(); } catch (_) {}
      tier.opusEnc = null;
    }
    tier.opusPcmRem = Buffer.alloc(0);
    for (const res of (tier.listeners || [])) {
      try {
        if (!res.headersSent) {
          res.writeHead(410, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'This session has expired, please ask the host for a new link' }));
        } else {
          res.end();
        }
      } catch (_) {}
    }
    if (tier.wsBatchTimer) {
      clearTimeout(tier.wsBatchTimer);
      tier.wsBatchTimer = null;
    }
    if (tier.batchTimer) {
      clearTimeout(tier.batchTimer);
      tier.batchTimer = null;
    }
    tier.wsBatchChunks = [];
    tier.wsBatchBytes = 0;
    if (tier.packetBatch) tier.packetBatch = [];
    if (tier.listeners) tier.listeners.clear();
    tier.wsListeners.clear();
    if (tier.recentChunks) tier.recentChunks = [];
    tier.recentBufferSize = 0;
  }

  if (session.tcpSocket) {
    try { session.tcpSocket.destroy(); } catch (_) {}
    session.tcpSocket = null;
  }
}

function findMp3SyncOffset(buf) {
  if (!buf || buf.length < 4) return 0;
  for (let i = 0; i <= buf.length - 4; i++) {
    if (buf[i] === 0xFF && (buf[i + 1] & 0xE0) === 0xE0 && (buf[i + 1] & 0x18) !== 0x08 && (buf[i + 1] & 0x06) !== 0x00) {
      return i;
    }
  }
  return 0;
}

function getAlignedRecentChunks(tier) {
  if (!tier || !tier.recentChunks || tier.recentChunks.length === 0) return [];
  const merged = Buffer.concat(tier.recentChunks);
  const offset = findMp3SyncOffset(merged);
  return offset > 0 ? [merged.subarray(offset)] : [merged];
}

function pushRecentChunk(session, tierKey, chunk) {
  const tier = session.streamTiers[tierKey];
  tier.recentChunks.push(chunk);
  tier.recentBufferSize += chunk.length;

  while (tier.recentBufferSize > tier.maxBufferSize && tier.recentChunks.length > 1) {
    const removed = tier.recentChunks.shift();
    tier.recentBufferSize -= removed.length;
  }
}

const WS_MAGIC_MP3 = Buffer.from('SUNLOMP3', 'ascii');
const WS_MAGIC_ADPCM = Buffer.from('SUNLOADP', 'ascii');
const WS_MAGIC_OPUS = Buffer.from('SUNLOOPU', 'ascii');
const WS_MAGIC_VOICE = Buffer.from('SUNLOVOI', 'ascii');

// Built-in zero-dependency IMA ADPCM encoder (4:1 compression, self-contained packets)
const IMA_STEP_TABLE = new Int32Array([
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
  253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
  11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
  32767
]);
const IMA_INDEX_TABLE = new Int8Array([-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8]);

function imaEncodeSample(sample, state) {
  let predictor = state.pred;
  let index = state.idx;
  let step = IMA_STEP_TABLE[index];
  let diff = sample - predictor;
  let nibble = 0;
  if (diff < 0) {
    nibble = 8;
    diff = -diff;
  }
  let delta = step >> 3;
  if (diff >= step) {
    nibble |= 4;
    diff -= step;
    delta += step;
  }
  if (diff >= (step >> 1)) {
    nibble |= 2;
    diff -= (step >> 1);
    delta += (step >> 1);
  }
  if (diff >= (step >> 2)) {
    nibble |= 1;
    delta += (step >> 2);
  }
  predictor = (nibble & 8) ? (predictor - delta) : (predictor + delta);
  if (predictor > 32767) predictor = 32767;
  else if (predictor < -32768) predictor = -32768;
  index += IMA_INDEX_TABLE[nibble];
  if (index < 0) index = 0;
  else if (index > 88) index = 88;
  state.pred = predictor;
  state.idx = index;
  return nibble;
}

function getOrCreateAdpcmState(session, profileKey) {
  if (!session.adpcmStates) session.adpcmStates = {};
  if (!session.adpcmStates[profileKey]) {
    session.adpcmStates[profileKey] = {
      l: { pred: 0, idx: 0 },
      r: { pred: 0, idx: 0 }
    };
  }
  return session.adpcmStates[profileKey];
}

/**
 * Encode stereo 48kHz s16le PCM into a self-contained SUNLOADP packet:
 *   [0..7]   "SUNLOADP"
 *   [8..9]   sampleRate / 100 (uint16 LE) -> 480 = 48kHz, 240 = 24kHz
 *   [10]     channels (1 or 2)
 *   [11]     reserved (0)
 *   [12..13] frameCount (uint16 LE)
 *   [14..15] flags (uint16 LE, 0)
 *   [16..]   per-channel initial state: int16 LE predictor + uint8 stepIndex (3 bytes/ch)
 *   [..]     packed 4-bit nibbles (stereo: byte = (nibbleR << 4) | nibbleL; mono: 2 frames/byte)
 */
function encodeAdpcmPacket(session, pcmBuf, profile) {
  const inputFrames = Math.floor(pcmBuf.length / 4);
  if (inputFrames <= 0) return null;

  const isDownsample2 = profile === 'eco_stereo' || profile === 'eco_mono';
  const isMono = profile === 'eco_mono';
  const outRate = isDownsample2 ? Math.round(SAMPLE_RATE / 2) : SAMPLE_RATE;
  const outCh = isMono ? 1 : 2;
  const outFrames = isDownsample2 ? Math.floor(inputFrames / 2) : inputFrames;
  if (outFrames <= 0) return null;

  const st = getOrCreateAdpcmState(session, profile);
  const headerSize = 16 + outCh * 3;
  const payloadBytes = isMono ? Math.ceil(outFrames / 2) : outFrames;
  const out = Buffer.allocUnsafe(headerSize + payloadBytes);

  WS_MAGIC_ADPCM.copy(out, 0);
  out.writeUInt16LE(Math.round(outRate / 100), 8);
  out.writeUInt8(outCh, 10);
  out.writeUInt8(0, 11);
  out.writeUInt16LE(outFrames, 12);
  out.writeUInt16LE(0, 14);

  out.writeInt16LE(st.l.pred, 16);
  out.writeUInt8(st.l.idx, 18);
  if (outCh === 2) {
    out.writeInt16LE(st.r.pred, 19);
    out.writeUInt8(st.r.idx, 21);
  }

  let off = headerSize;
  if (outCh === 2) {
    for (let i = 0; i < outFrames; i++) {
      let sL, sR;
      if (isDownsample2) {
        const b = i * 8;
        sL = (pcmBuf.readInt16LE(b) + pcmBuf.readInt16LE(b + 4)) >> 1;
        sR = (pcmBuf.readInt16LE(b + 2) + pcmBuf.readInt16LE(b + 6)) >> 1;
      } else {
        const b = i * 4;
        sL = pcmBuf.readInt16LE(b);
        sR = pcmBuf.readInt16LE(b + 2);
      }
      const nL = imaEncodeSample(sL, st.l);
      const nR = imaEncodeSample(sR, st.r);
      out[off++] = (nR << 4) | nL;
    }
  } else {
    let i = 0;
    while (i < outFrames) {
      const b0 = i * 8;
      const m0 = (pcmBuf.readInt16LE(b0) + pcmBuf.readInt16LE(b0 + 2) + pcmBuf.readInt16LE(b0 + 4) + pcmBuf.readInt16LE(b0 + 6)) >> 2;
      const n0 = imaEncodeSample(m0, st.l);
      let n1 = 0;
      if (i + 1 < outFrames) {
        const b1 = (i + 1) * 8;
        const m1 = (pcmBuf.readInt16LE(b1) + pcmBuf.readInt16LE(b1 + 2) + pcmBuf.readInt16LE(b1 + 4) + pcmBuf.readInt16LE(b1 + 6)) >> 2;
        n1 = imaEncodeSample(m1, st.l);
      }
      out[off++] = (n1 << 4) | n0;
      i += 2;
    }
  }
  return out;
}

function flushTierWsBatch(tier) {
  if (tier.wsBatchTimer) {
    clearTimeout(tier.wsBatchTimer);
    tier.wsBatchTimer = null;
  }
  if (!tier.wsBatchChunks || tier.wsBatchChunks.length === 0) {
    tier.wsBatchBytes = 0;
    return;
  }
  const chunks = tier.wsBatchChunks;
  tier.wsBatchChunks = [];
  tier.wsBatchBytes = 0;
  if (tier.wsListeners.size === 0) return;
  const framed = Buffer.concat([WS_MAGIC_MP3, ...chunks]);
  for (const ws of tier.wsListeners) {
    if (ws.readyState !== 1) {
      tier.wsListeners.delete(ws);
      continue;
    }
    if (ws.bufferedAmount > 128 * 1024) continue;
    try {
      ws.send(framed, { binary: true });
    } catch (_) {
      tier.wsListeners.delete(ws);
    }
  }
}

function broadcastTier(session, tierKey, chunk) {
  pushRecentChunk(session, tierKey, chunk);
  const tier = session.streamTiers[tierKey];
  for (const client of tier.listeners) {
    if (client.destroyed || client.writableEnded) {
      tier.listeners.delete(client);
      continue;
    }
    try {
      client.write(chunk);
    } catch (_) {
      tier.listeners.delete(client);
    }
  }
  if (tier.wsListeners.size > 0) {
    tier.wsBatchChunks.push(chunk);
    tier.wsBatchBytes += chunk.length;
    const maxBatchBytes = tierKey === 'eco' ? 1400 : 1200;
    const maxBatchDelayMs = tierKey === 'eco' ? 110 : 75;
    if (tier.wsBatchBytes >= maxBatchBytes) {
      flushTierWsBatch(tier);
    } else if (!tier.wsBatchTimer) {
      tier.wsBatchTimer = setTimeout(() => flushTierWsBatch(tier), maxBatchDelayMs);
    }
  }
}

function getFfmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const candidates = process.platform === 'win32'
    ? [
        path.join(__dirname, 'bin', 'ffmpeg.exe'),
        'C:\\Users\\Rohit Dhanorkar\\bin\\ffmpeg.exe',
        path.join(process.env.USERPROFILE || '', 'bin', 'ffmpeg.exe')
      ]
    : [
        path.join(__dirname, 'bin', 'ffmpeg'),
        '/opt/homebrew/bin/ffmpeg',
        '/usr/local/bin/ffmpeg',
        '/usr/bin/ffmpeg'
      ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'ffmpeg';
}

let ffmpegResolvedPath = getFfmpegPath();
let ffmpegAvailable = false;
let opusAvailable = false;

function detectFfmpegAvailability() {
  if (process.env.DISABLE_FFMPEG === '1') {
    ffmpegAvailable = false;
    opusAvailable = false;
    console.log('[Codec Engine] DISABLE_FFMPEG=1 set — using built-in IMA ADPCM (ws_adpcm).');
    return false;
  }
  ffmpegResolvedPath = getFfmpegPath();
  const probePcm = Buffer.alloc(48000 * 0.06 * 4); // 60ms stereo s16le @ 48kHz
  try {
    const out = execFileSync(ffmpegResolvedPath, [
      '-loglevel', 'error',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-i', 'pipe:0',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      '-write_xing', '0',
      '-id3v2_version', '0',
      '-f', 'mp3',
      'pipe:1'
    ], {
      input: probePcm,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 4000,
      windowsHide: true
    });
    if (!out || out.length < 32) {
      throw new Error('empty MP3 probe output');
    }
    ffmpegAvailable = true;
    console.log(`[Codec Engine] FFmpeg MP3 verified (${out.length}B): ${ffmpegResolvedPath}`);
  } catch (err) {
    ffmpegAvailable = false;
    console.log(`[Codec Engine] FFmpeg MP3 unavailable (${err && err.message ? err.message.slice(0, 120) : 'probe failed'}) — using built-in IMA ADPCM (ws_adpcm).`);
  }

  if (process.env.DISABLE_OPUS === '1') {
    opusAvailable = false;
    console.log('[Codec Engine] DISABLE_OPUS=1 set — ws_opus disabled.');
  } else if (OpusScriptLib) {
    try {
      const testEnc = new OpusScriptLib(SAMPLE_RATE, CHANNELS, OpusScriptLib.Application.AUDIO);
      testEnc.setBitrate(256000);
      const outPkt = testEnc.encode(Buffer.alloc(960 * 4), 960);
      testEnc.delete();
      if (outPkt && outPkt.length > 0) {
        opusAvailable = true;
        console.log(`[Codec Engine] opusscript libopus 1.4 verified (${outPkt.length}B) — ZERO-BURST exact 20ms ws_opus ENABLED!`);
      } else {
        throw new Error('empty opusscript output');
      }
    } catch (err) {
      console.warn('[Codec Engine] opusscript probe failed, trying FFmpeg libopus:', err && err.message);
      OpusScriptLib = null;
    }
  }
  if (!opusAvailable && process.env.DISABLE_OPUS !== '1') {
    try {
      const oggOut = execFileSync(ffmpegResolvedPath, [
        '-loglevel', 'error',
        '-f', 's16le',
        '-ar', String(SAMPLE_RATE),
        '-ac', String(CHANNELS),
        '-i', 'pipe:0',
        '-c:a', 'libopus',
        '-b:a', '256k',
        '-vbr', 'on',
        '-application', 'audio',
        '-compression_level', '10',
        '-frame_duration', '20',
        '-page_duration', '20000',
        '-f', 'ogg',
        'pipe:1'
      ], {
        input: probePcm,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 4000,
        windowsHide: true
      });
      if (!oggOut || oggOut.length < 40 || oggOut.toString('ascii', 0, 4) !== 'OggS') {
        throw new Error('invalid Ogg Opus probe output');
      }
      opusAvailable = true;
      console.log(`[Codec Engine] FFmpeg libopus Studio Music verified (${oggOut.length}B) — ws_opus ENABLED (128k/256k/320k stereo, 20ms frames).`);
    } catch (err) {
      opusAvailable = false;
      console.log(`[Codec Engine] FFmpeg libopus unavailable (${err && err.message ? err.message.slice(0, 120) : 'probe failed'}) — falling back to ws_adpcm.`);
    }
  }
  return ffmpegAvailable;
}
detectFfmpegAvailability();

/**
 * Flush batched raw Opus packets to WebSocket listeners using compact wire format:
 *   [0..7]   "SUNLOOPU"
 *   [8]      packetCount (uint8)
 *   [9]      channels (2)
 *   [10..13] timestampMs (uint32 LE)
 *   repeated packetCount times:
 *     [len: uint16 LE][raw Opus packet bytes]
 */
function fetchIceServersForHost() {
  if (!relayEnabled || !configuredRelayUrl) {
    return Promise.resolve(DEFAULT_HOST_ICE_SERVERS);
  }
  const now = Date.now();
  if (hostIceCache.expiresAt > now) {
    return Promise.resolve(hostIceCache.iceServers);
  }
  return new Promise((resolve) => {
    try {
      const target = new URL(`${configuredRelayUrl}/api/ice-servers`);
      const lib = target.protocol === 'https:' ? https : http;
      const req = lib.get(target, { timeout: 4000 }, (res) => {
        let body = '';
        res.on('data', (ch) => { body += ch; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (Array.isArray(parsed.iceServers) && parsed.iceServers.length > 0) {
              // Normalize urls for werift (accepts single string or array)
              const clean = [];
              for (const entry of parsed.iceServers) {
                if (!entry || !entry.urls) continue;
                const urlList = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
                for (const u of urlList) {
                  const obj = { urls: String(u) };
                  if (entry.username) obj.username = String(entry.username);
                  if (entry.credential) obj.credential = String(entry.credential);
                  clean.push(obj);
                }
              }
              if (clean.length > 0) {
                const isTurn = Boolean(parsed.turnEnabled);
                hostIceCache = {
                  expiresAt: Date.now() + (isTurn ? 30 * 60 * 1000 : 30 * 1000),
                  iceServers: clean,
                  turnEnabled: isTurn
                };
                if (isTurn) {
                  console.log(`[WebRTC TURN] Global Cloudflare TURN active (${clean.length} ICE URLs).`);
                }
                return resolve(clean);
              }
            }
          } catch (_) {}
          resolve(DEFAULT_HOST_ICE_SERVERS);
        });
      });
      req.on('error', () => resolve(DEFAULT_HOST_ICE_SERVERS));
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(DEFAULT_HOST_ICE_SERVERS); });
    } catch (_) {
      resolve(DEFAULT_HOST_ICE_SERVERS);
    }
  });
}

function closeP2pPeer(session, peerId, notifyExpired) {
  if (!session || !session.p2pPeers) return;
  const peer = session.p2pPeers.get(peerId);
  if (!peer) return;
  session.p2pPeers.delete(peerId);
  peer.ready = false;
  if (peer.timeoutTimer) { clearTimeout(peer.timeoutTimer); peer.timeoutTimer = null; }
  if (notifyExpired && peer.dc && peer.dc.readyState === 'open') {
    try {
      peer.dc.send(JSON.stringify({
        type: 'session_expired',
        sessionId: session.id,
        message: 'This session has expired, please ask the host for a new link'
      }));
    } catch (_) {}
  }
  try { if (peer.dc) peer.dc.close(); } catch (_) {}
  try { if (peer.pc) peer.pc.close(); } catch (_) {}
}

function closeAllP2pPeers(session, notifyExpired) {
  if (!session || !session.p2pPeers) return;
  for (const peerId of Array.from(session.p2pPeers.keys())) {
    closeP2pPeer(session, peerId, notifyExpired);
  }
}

function broadcastJsonToP2pPeers(session, payload, exceptPeerId) {
  if (!session || !session.p2pPeers || session.p2pPeers.size === 0) return;
  for (const [pid, peer] of session.p2pPeers) {
    if (exceptPeerId && pid === exceptPeerId) continue;
    if (!peer.ready || !peer.dc || peer.dc.readyState !== 'open') continue;
    try { peer.dc.send(payload); } catch (_) {}
  }
}

function getP2pOpusWant(session, tierKey) {
  if (!session || !session.p2pPeers || session.p2pPeers.size === 0) return false;
  for (const peer of session.p2pPeers.values()) {
    if (!peer.ready || peer.transport !== 'ws_opus') continue;
    if (tierKey === 'opus_eco' && peer.requestedTier === '128k') return true;
    if (tierKey === 'opus_master' && peer.requestedTier === '320k') return true;
    if (tierKey === 'opus_hq' && peer.requestedTier !== '128k' && peer.requestedTier !== '320k') return true;
  }
  return false;
}

function getP2pAdpcmWant(session) {
  if (!session || !session.p2pPeers || session.p2pPeers.size === 0) return false;
  for (const peer of session.p2pPeers.values()) {
    if (peer.ready && peer.transport === 'ws_adpcm') return true;
  }
  return false;
}

function ensureOpusTranscoderForP2p(session) {
  if (!opusAvailable || !session || !session.p2pPeers) return;
  if (OpusScriptLib) return; // opusscript runs synchronously per chunk — no FFmpeg spawn needed!
  for (const key of ['opus_eco', 'opus_hq', 'opus_master']) {
    if (getP2pOpusWant(session, key)) {
      const tier = session.streamTiers[key];
      if (tier && !tier.ffmpeg) spawnOpusTranscoder(session, key);
    }
  }
}

function feedOpusScriptChunk(session, tierKey, alignedChunk) {
  const tier = session.streamTiers[tierKey];
  if (!tier || !OpusScriptLib) return;
  if (!tier.opusEnc) {
    try {
      const bps = parseInt(tier.bitrate, 10) * 1000 || 256000;
      const enc = new OpusScriptLib(SAMPLE_RATE, CHANNELS, OpusScriptLib.Application.AUDIO);
      enc.setBitrate(bps);
      tier.opusEnc = enc;
      tier.opusPcmRem = Buffer.alloc(0);
      tier.startMs = Date.now();
    } catch (err) {
      console.error(`[opusscript Init Error - ${session.id} ${tierKey}]`, err && err.message);
      OpusScriptLib = null;
      return;
    }
  }

  const FRAME_BYTES = 960 * 2 * CHANNELS; // 960 frames @ 48kHz stereo s16le = 3840 bytes = exact 20.0ms!
  let buf = tier.opusPcmRem && tier.opusPcmRem.length > 0
    ? Buffer.concat([tier.opusPcmRem, alignedChunk])
    : alignedChunk;
  let off = 0;
  const totalAudience = (session.relayStats && session.relayStats.total) || 0;
  const batchTarget = totalAudience >= 20 ? 2 : 1;

  while (off + FRAME_BYTES <= buf.length) {
    const slice = buf.subarray(off, off + FRAME_BYTES);
    off += FRAME_BYTES;
    try {
      const encoded = tier.opusEnc.encode(slice, 960);
      if (encoded && encoded.length > 0) {
        tier.packetBatch.push(Buffer.from(encoded));
        if (tier.packetBatch.length >= batchTarget) {
          flushOpusBatch(tier, session, tierKey);
        } else if (!tier.batchTimer) {
          tier.batchTimer = setTimeout(() => flushOpusBatch(tier, session, tierKey), 28);
        }
      }
    } catch (err) {
      console.warn(`[opusscript Encode Error - ${session.id} ${tierKey}]`, err && err.message);
      break;
    }
  }
  tier.opusPcmRem = off < buf.length ? Buffer.from(buf.subarray(off)) : Buffer.alloc(0);
}

async function startHostP2pPeer(session, joinMsg) {
  if (!weriftLib || !session || session.expired || isShuttingDown) return;
  const peerId = String((joinMsg && joinMsg.peerId) || '').trim();
  if (!peerId) return;
  if (session.p2pPeers.has(peerId)) closeP2pPeer(session, peerId, false);
  if (session.p2pPeers.size >= MAX_P2P_PEERS) return;

  const iceServers = await fetchIceServersForHost();
  if (session.expired || isShuttingDown || !session.relayUplink || session.relayUplink.readyState !== 1) return;

  let pc;
  let dc;
  try {
    pc = new weriftLib.RTCPeerConnection({ iceServers });
    // Strict in-order + 0 retries (SCTP partial reliability):
    // prevents out-of-order Opus/ADPCM packet glitches while avoiding TCP head-of-line lag!
    dc = pc.createDataChannel('sunlo', { ordered: true, maxRetransmits: 0 });
  } catch (err) {
    console.warn(`[WebRTC P2P] Failed to create peer ${peerId}:`, err && err.message);
    return;
  }

  const peer = {
    peerId,
    speakerId: Number(joinMsg.speakerId) || 2,
    transport: (joinMsg.transport === 'ws_adpcm' || !opusAvailable) ? 'ws_adpcm' : 'ws_opus',
    requestedTier: joinMsg.tier || session.streamTier || 'realtime',
    pc,
    dc,
    ready: false,
    offerSent: false,
    earlyIce: [],
    remoteDescSet: false,
    pendingRemoteIce: [],
    rxIceCount: 0,
    txIceCount: 0,
    timeoutTimer: null
  };
  session.p2pPeers.set(peerId, peer);

  // Clean up if ICE never completes within 12s (listener stays seamlessly on WS relay)
  peer.timeoutTimer = setTimeout(() => {
    if (!peer.ready && session.p2pPeers.get(peerId) === peer) {
      console.log(`[WebRTC P2P] Peer ${peerId} timed out (ice=${pc.iceConnectionState} conn=${pc.connectionState} ans=${peer.remoteDescSet} txIce=${peer.txIceCount} rxIce=${peer.rxIceCount}) — staying on WS relay.`);
      closeP2pPeer(session, peerId, false);
    }
  }, 12000);

  pc.onIceCandidate.subscribe((candidate) => {
    if (!candidate) return;
    const candJson = typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate;
    if (!peer.offerSent) {
      peer.earlyIce.push(candJson);
      return;
    }
    if (!session.relayUplink || session.relayUplink.readyState !== 1) return;
    try {
      peer.txIceCount++;
      session.relayUplink.send(JSON.stringify({
        type: 'rtc_ice',
        sessionId: session.id,
        peerId,
        candidate: candJson
      }));
    } catch (_) {}
  });

  pc.connectionStateChange.subscribe((state) => {
    if (state === 'failed' || state === 'closed') {
      closeP2pPeer(session, peerId, false);
    } else if (state === 'disconnected') {
      setTimeout(() => {
        if (session.p2pPeers.get(peerId) === peer && pc.connectionState === 'disconnected') {
          closeP2pPeer(session, peerId, false);
        }
      }, 4000);
    }
  });

  dc.stateChanged.subscribe((state) => {
    if (state === 'open') {
      peer.ready = true;
      if (peer.timeoutTimer) { clearTimeout(peer.timeoutTimer); peer.timeoutTimer = null; }
      console.log(`[WebRTC P2P] Direct UDP DataChannel OPEN: session=${session.id} peer=${peerId} tier=${peer.requestedTier}`);
      ensureOpusTranscoderForP2p(session);
      try {
        dc.send(JSON.stringify({
          type: 'p2p_ready',
          sessionId: session.id,
          peerId,
          transport: peer.transport,
          tier: peer.requestedTier
        }));
      } catch (_) {}
    } else if (state === 'closed') {
      closeP2pPeer(session, peerId, false);
    }
  });

  dc.onMessage.subscribe((msg) => {
    if (Buffer.isBuffer(msg) || msg instanceof Uint8Array) {
      const buf = Buffer.isBuffer(msg) ? msg : Buffer.from(msg);
      if (buf.length >= 18 && buf.length <= 4096 && buf.subarray(0, 8).equals(WS_MAGIC_VOICE)) {
        const stamped = Buffer.from(buf);
        stamped[9] = peer.speakerId & 0xFF;
        // 1. Local broadcaster WebView
        for (const c of session.wsClients) {
          if (c.readyState !== 1 || c.bufferedAmount > 96 * 1024) continue;
          try { c.send(stamped, { binary: true }); } catch (_) {}
        }
        // 2. Other direct P2P peers
        for (const [otherPid, other] of session.p2pPeers) {
          if (otherPid === peerId || !other.ready || !other.dc || other.dc.readyState !== 'open') continue;
          if ((other.dc.bufferedAmount || 0) > 64 * 1024) continue;
          try { other.dc.send(stamped); } catch (_) {}
        }
        // 3. Non-P2P relay listeners (relay.js skips peers with rtcActive=true!)
        if (session.relayUplink && session.relayUplink.readyState === 1 && session.relayUplink.bufferedAmount < 96 * 1024) {
          try { session.relayUplink.send(stamped, { binary: true }); } catch (_) {}
        }
      }
      return;
    }

    if (typeof msg === 'string') {
      try {
        const data = JSON.parse(msg);
        if (data.type === 'ping') {
          try {
            dc.send(JSON.stringify({
              type: 'pong',
              clientTime: data.clientTime,
              serverTime: Date.now(),
              viaP2p: true
            }));
          } catch (_) {}
        } else if (data.type === 'register_client') {
          if (typeof data.transport === 'string') {
            peer.transport = (data.transport === 'ws_opus' && opusAvailable) ? 'ws_opus' : 'ws_adpcm';
          }
          if (typeof data.tier === 'string') peer.requestedTier = data.tier;
          ensureOpusTranscoderForP2p(session);
        } else if (data.type === 'set_tier' && ['realtime', '320k', '128k'].includes(data.tier)) {
          session.streamTier = data.tier;
          peer.requestedTier = data.tier;
          for (const p of session.p2pPeers.values()) p.requestedTier = data.tier;
          const tb = JSON.stringify({
            type: 'tier_update',
            sessionId: session.id,
            tier: data.tier,
            opusBitrate: data.tier === '320k' ? 320 : (data.tier === '128k' ? 128 : 256),
            tierLabel: data.tier === 'realtime'
              ? '48.0 kHz | 24-BIT LOSSLESS'
              : (data.tier === '320k' ? '48.0 kHz | 320 KBPS STUDIO HQ' : '48.0 kHz | 128 KBPS FAST ECO'),
            fromClient: true
          });
          broadcastJsonToP2pPeers(session, tb);
          for (const c of session.wsClients) { if (c.readyState === 1) { try { c.send(tb); } catch (_) {} } }
          ensureOpusTranscoderForP2p(session);
        } else if (data.type === 'voice_state') {
          const vs = JSON.stringify({
            type: 'voice_state',
            sessionId: session.id,
            active: Boolean(data.active),
            sender: 'listener',
            speakerId: peer.speakerId
          });
          for (const c of session.wsClients) { if (c.readyState === 1) { try { c.send(vs); } catch (_) {} } }
          broadcastJsonToP2pPeers(session, vs, peerId);
          if (session.relayUplink && session.relayUplink.readyState === 1) { try { session.relayUplink.send(vs); } catch (_) {} }
        } else if (data.type === 'param_change') {
          // Keep listener EQ/pan/mute/buffer controls strictly local (never hijack host or other listeners!)
          return;
        }
      } catch (_) {}
    }
  });

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    // In werift, candidates gather during setLocalDescription() BEFORE it returns!
    // Send pc.localDescription (with gathered host/srflx/relay candidates embedded) FIRST,
    // then flush only any remaining trickle candidates not already present in the SDP.
    const localSdp = pc.localDescription || offer;
    const localSdpText = (localSdp && localSdp.sdp) || '';
    if (session.relayUplink && session.relayUplink.readyState === 1) {
      session.relayUplink.send(JSON.stringify({
        type: 'rtc_offer',
        sessionId: session.id,
        peerId,
        sdp: { type: localSdp.type || 'offer', sdp: localSdpText }
      }));
      peer.offerSent = true;
      const queued = peer.earlyIce.splice(0);
      for (const candJson of queued) {
        const line = (candJson && candJson.candidate) || '';
        if (!line || localSdpText.includes(line)) continue;
        try {
          peer.txIceCount++;
          session.relayUplink.send(JSON.stringify({
            type: 'rtc_ice',
            sessionId: session.id,
            peerId,
            candidate: candJson
          }));
        } catch (_) {}
      }
      if (peer.txIceCount === 0) {
        const embedded = (localSdpText.match(/a=candidate:/g) || []).length;
        peer.txIceCount = embedded;
      }
    }
  } catch (err) {
    console.warn(`[WebRTC P2P] Offer failed for ${peerId}:`, err && err.message);
    closeP2pPeer(session, peerId, false);
  }
}

function ensureRelayUplink(session) {
  if (!relayEnabled || !session || session.expired || isShuttingDown) return;
  if (session.relayUplink && (session.relayUplink.readyState === 0 || session.relayUplink.readyState === 1)) return;
  if (session.relayReconnectTimer) return;

  const wsBase = configuredRelayUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  const secretParam = configuredRelaySecret ? `&secret=${encodeURIComponent(configuredRelaySecret)}` : '';
  const uplinkUrl = `${wsBase}/ws?role=uplink&session=${encodeURIComponent(session.id)}${secretParam}`;

  let ws;
  try {
    ws = new WebSocket(uplinkUrl, { perMessageDeflate: false });
  } catch (err) {
    console.warn(`[Relay Uplink] Create failed (${session.id}):`, err.message);
    return;
  }
  session.relayUplink = ws;
  ws.isAlive = true;
  ws.missedPongs = 0;

  ws.on('pong', () => { ws.isAlive = true; ws.missedPongs = 0; });
  ws.on('ping', () => { ws.isAlive = true; ws.missedPongs = 0; });

  if (session.relayPingTimer) clearInterval(session.relayPingTimer);
  session.relayPingTimer = setInterval(() => {
    if (session.relayUplink !== ws || ws.readyState !== 1) return;
    if (ws.isAlive === false) {
      ws.missedPongs = (ws.missedPongs || 0) + 1;
      if (ws.missedPongs >= 4) {
        console.warn(`[Relay Uplink] Zombie socket detected (${session.id}) — forcing clean reconnect.`);
        try { ws.terminate(); } catch (_) {}
        return;
      }
    } else {
      ws.missedPongs = 0;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }, 15000);

  ws.on('open', () => {
    ws.isAlive = true;
    ws.missedPongs = 0;
    session.relayBackoffMs = 500;
    console.log(`[Relay Uplink] Connected session=${session.id} -> ${configuredRelayUrl}`);
    try {
      ws.send(JSON.stringify({
        type: 'uplink_hello',
        sessionId: session.id,
        opusAvailable,
        ffmpegAvailable,
        tier: session.streamTier,
        controlState: session.controlState,
        daw: session.dawMetadata
      }));
    } catch (_) {}
  });

  ws.on('message', (msg, isBinary) => {
    ws.isAlive = true;
    ws.missedPongs = 0;
    if (isBinary) {
      // Remote listener two-way Talkback voice ("SUNLOVOI") -> forward to local broadcaster WebView!
      if (Buffer.isBuffer(msg) && msg.length >= 18 && msg.length <= 4096 &&
          msg.subarray(0, 8).equals(WS_MAGIC_VOICE)) {
        for (const c of session.wsClients) {
          if (c.readyState !== 1 || c.bufferedAmount > 96 * 1024) continue;
          try { c.send(msg, { binary: true }); } catch (_) {}
        }
      }
      return;
    }
    try {
      const data = JSON.parse(msg.toString());
      if (data.type === 'relay_listeners') {
        session.relayStats = {
          opusEco: Number(data.opusEco) || 0,
          opusHq: Number(data.opusHq) || 0,
          opusMaster: Number(data.opusMaster) || 0,
          adpcm: Number(data.adpcm) || 0,
          total: Number(data.total) || 0,
          p2pActive: Number(data.p2pActive) || 0
        };
        const localCount = Array.from(session.wsClients).filter(c => !c.isBroadcaster).length
          + session.streamTiers.low.listeners.size + session.streamTiers.hq.listeners.size;
        const countMsg = JSON.stringify({ type: 'listeners_count', listenersCount: localCount + session.relayStats.total });
        for (const c of session.wsClients) {
          if (c.readyState === 1) { try { c.send(countMsg); } catch (_) {} }
        }
      } else if (data.type === 'rtc_peer_join') {
        startHostP2pPeer(session, data);
      } else if (data.type === 'rtc_peer_leave') {
        closeP2pPeer(session, String(data.peerId || ''), false);
      } else if (data.type === 'rtc_answer') {
        const peer = session.p2pPeers && session.p2pPeers.get(String(data.peerId || ''));
        if (peer && peer.pc && data.sdp) {
          peer.pc.setRemoteDescription(data.sdp).then(() => {
            peer.remoteDescSet = true;
            const pending = peer.pendingRemoteIce.splice(0);
            for (const c of pending) {
              peer.pc.addIceCandidate(c).catch((e) => {
                console.warn(`[WebRTC P2P] pending addIceCandidate failed for ${peer.peerId}:`, e && e.message);
              });
            }
          }).catch((e) => {
            console.warn(`[WebRTC P2P] setRemoteDescription failed for ${peer.peerId}:`, e && e.message);
          });
        }
      } else if (data.type === 'rtc_ice') {
        const peer = session.p2pPeers && session.p2pPeers.get(String(data.peerId || ''));
        if (peer && peer.pc && data.candidate && data.candidate.candidate) {
          peer.rxIceCount++;
          if (!peer.remoteDescSet) {
            peer.pendingRemoteIce.push(data.candidate);
          } else {
            peer.pc.addIceCandidate(data.candidate).catch((e) => {
              console.warn(`[WebRTC P2P] addIceCandidate failed for ${peer.peerId}:`, e && e.message);
            });
          }
        }
      } else if (data.type === 'voice_state') {
        const out = JSON.stringify({
          type: 'voice_state',
          sessionId: session.id,
          active: Boolean(data.active),
          sender: 'listener',
          speakerId: Number(data.speakerId) || 2
        });
        for (const c of session.wsClients) {
          if (c.readyState === 1) { try { c.send(out); } catch (_) {} }
        }
      } else if (data.type === 'param_change') {
        // Ignore remote listener param_change from relay (prevents accidental panning/muting on host!)
        return;
      } else if (data.type === 'set_tier' && ['realtime', '320k', '128k'].includes(data.tier)) {
        session.streamTier = data.tier;
        const tb = JSON.stringify({
          type: 'tier_update',
          sessionId: session.id,
          tier: data.tier,
          opusBitrate: data.tier === '320k' ? 320 : (data.tier === '128k' ? 128 : 256),
          tierLabel: data.tier === 'realtime'
            ? '48.0 kHz | 24-BIT LOSSLESS'
            : (data.tier === '320k' ? '48.0 kHz | 320 KBPS STUDIO HQ' : '48.0 kHz | 128 KBPS FAST ECO'),
          fromClient: true
        });
        for (const c of session.wsClients) {
          if (c.readyState === 1) { try { c.send(tb); } catch (_) {} }
        }
      }
    } catch (_) {}
  });

  ws.on('close', () => {
    if (session.relayPingTimer) {
      clearInterval(session.relayPingTimer);
      session.relayPingTimer = null;
    }
    if (session.relayUplink === ws) session.relayUplink = null;
    if (session.expired || isShuttingDown) return;
    const delay = Math.min(4000, session.relayBackoffMs || 500);
    session.relayBackoffMs = Math.min(4000, Math.round(delay * 1.5));
    session.relayReconnectTimer = setTimeout(() => {
      session.relayReconnectTimer = null;
      ensureRelayUplink(session);
    }, delay);
  });

  ws.on('error', () => {});
}

function getRelayOpusWant(session, tierKey) {
  if (!session || !session.relayStats) return false;
  if (tierKey === 'opus_eco') return session.relayStats.opusEco > 0;
  if (tierKey === 'opus_hq') return session.relayStats.opusHq > 0;
  if (tierKey === 'opus_master') return session.relayStats.opusMaster > 0;
  return false;
}

function flushOpusBatch(tier, session, tierKey) {
  const wantRelayWs = getRelayOpusWant(session, tierKey);
  const wantP2p = getP2pOpusWant(session, tierKey);
  if (tier.wsListeners.size === 0 && !wantRelayWs && !wantP2p) {
    if (tier.batchTimer) { clearTimeout(tier.batchTimer); tier.batchTimer = null; }
    tier.packetBatch = [];
    return;
  }
  if (tier.batchTimer) {
    clearTimeout(tier.batchTimer);
    tier.batchTimer = null;
  }
  const pkts = tier.packetBatch;
  if (!pkts || pkts.length === 0) return;
  tier.packetBatch = [];

  let bodyBytes = 0;
  for (const p of pkts) bodyBytes += 2 + p.length;
  const frame = Buffer.allocUnsafe(14 + bodyBytes);
  WS_MAGIC_OPUS.copy(frame, 0);
  tier.seq = ((tier.seq || 0) + 1) >>> 0;
  frame.writeUInt8(pkts.length, 8);
  frame.writeUInt8(CHANNELS, 9);
  frame.writeUInt32LE(tier.seq, 10);
  let off = 14;
  for (const p of pkts) {
    frame.writeUInt16LE(p.length, off);
    off += 2;
    p.copy(frame, off);
    off += p.length;
  }

  for (const ws of tier.wsListeners) {
    if (ws.readyState !== 1) {
      tier.wsListeners.delete(ws);
      continue;
    }
    // Anti-bufferbloat cap: 80KB (~2.0s max @ 320kbps, ~2.5s @ 256kbps) — never drop studio packets prematurely!
    if (ws.bufferedAmount > 80 * 1024) continue;
    try {
      ws.send(frame, { binary: true });
    } catch (_) {
      tier.wsListeners.delete(ws);
    }
  }
  if (session && session.p2pPeers && wantP2p) {
    for (const peer of session.p2pPeers.values()) {
      if (!peer.ready || !peer.dc || peer.dc.readyState !== 'open' || peer.transport !== 'ws_opus') continue;
      const matches = (tierKey === 'opus_eco' && peer.requestedTier === '128k')
        || (tierKey === 'opus_master' && peer.requestedTier === '320k')
        || (tierKey === 'opus_hq' && peer.requestedTier !== '128k' && peer.requestedTier !== '320k');
      if (!matches || (peer.dc.bufferedAmount || 0) > 64 * 1024) continue;
      try { peer.dc.send(frame); } catch (_) {}
    }
  }
  if (session && session.relayUplink && session.relayUplink.readyState === 1 && wantRelayWs) {
    if (session.relayUplink.bufferedAmount < 128 * 1024) {
      try { session.relayUplink.send(frame, { binary: true }); } catch (_) {}
    }
  }
}

function handleOggOpusChunk(session, tierKey, chunk) {
  const tier = session.streamTiers[tierKey];
  if (!tier) return;
  let buf = tier.oggRemainder.length > 0 ? Buffer.concat([tier.oggRemainder, chunk]) : chunk;
  let off = 0;

  while (off + 27 <= buf.length) {
    if (buf[off] !== 0x4F || buf[off + 1] !== 0x67 || buf[off + 2] !== 0x67 || buf[off + 3] !== 0x53) {
      const nextSync = buf.indexOf(Buffer.from('OggS'), off + 1);
      if (nextSync === -1) {
        buf = Buffer.alloc(0);
        off = 0;
        break;
      }
      off = nextSync;
      continue;
    }
    const nSeg = buf[off + 26];
    if (off + 27 + nSeg > buf.length) break;
    let bodyLen = 0;
    for (let i = 0; i < nSeg; i++) bodyLen += buf[off + 27 + i];
    const pageEnd = off + 27 + nSeg + bodyLen;
    if (pageEnd > buf.length) break;

    const segTable = buf.subarray(off + 27, off + 27 + nSeg);
    const body = buf.subarray(off + 27 + nSeg, pageEnd);

    // Split Ogg lacing table into discrete Opus packets
    let bOff = 0;
    let pktParts = [];
    for (let i = 0; i < nSeg; i++) {
      const lace = segTable[i];
      if (lace > 0) {
        pktParts.push(body.subarray(bOff, bOff + lace));
        bOff += lace;
      }
      if (lace < 255) {
        const pkt = pktParts.length === 1 ? Buffer.from(pktParts[0]) : Buffer.concat(pktParts);
        pktParts = [];
        if (pkt.length > 0) {
          const isHead = pkt.length >= 8 && pkt.toString('ascii', 0, 8) === 'OpusHead';
          const isTags = pkt.length >= 8 && pkt.toString('ascii', 0, 8) === 'OpusTags';
          if (isHead) {
            tier.opusHead = pkt;
          } else if (!isTags) {
            tier.packetBatch.push(pkt);
            // Adaptive batching: 1 frame (20ms) for ultra-low latency (<20 listeners);
            // 2 frames (40ms) when 20+ listeners join — cuts Render CPU/syscalls in half!
            const totalAudience = (session.relayStats && session.relayStats.total) || 0;
            const batchTarget = totalAudience >= 20 ? 2 : 1;
            if (tier.packetBatch.length >= batchTarget) {
              flushOpusBatch(tier, session, tierKey);
            } else if (!tier.batchTimer) {
              tier.batchTimer = setTimeout(() => flushOpusBatch(tier, session, tierKey), 28);
            }
          }
        }
      }
    }
    off = pageEnd;
  }

  tier.oggRemainder = off < buf.length ? Buffer.from(buf.subarray(off)) : Buffer.alloc(0);
}

function transitionOpusTierToAdpcm(session, reason) {
  if (!session) return;
  const fallbackMsg = JSON.stringify({
    type: 'transport_fallback',
    transport: 'ws_adpcm',
    codec: 'adpcm',
    reason: reason || 'opus_unavailable',
    opusAvailable: false,
    ffmpegAvailable
  });
  for (const key of ['opus_eco', 'opus_hq', 'opus_master']) {
    const tier = session.streamTiers[key];
    if (!tier) continue;
    if (tier.batchTimer) { clearTimeout(tier.batchTimer); tier.batchTimer = null; }
    tier.packetBatch = [];
    for (const c of tier.wsListeners) {
      c.transport = 'ws_adpcm';
      if (c.readyState === 1) {
        try { c.send(fallbackMsg); } catch (_) {}
      }
    }
    tier.wsListeners.clear();
  }
}

function spawnOpusTranscoder(session, tierKey) {
  if (!opusAvailable) {
    transitionOpusTierToAdpcm(session, 'opus_unavailable');
    return;
  }
  const tier = session.streamTiers[tierKey];
  if (!tier) return;
  tier.oggRemainder = Buffer.alloc(0);
  tier.packetBatch = [];
  tier.startMs = Date.now();

  const opusArgs = [
    '-loglevel', 'error',
    '-f', 's16le',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-probesize', '32',
    '-analyzeduration', '0',
    '-fflags', 'nobuffer',
    '-i', 'pipe:0',
    '-c:a', 'libopus',
    '-b:a', tier.bitrate,
    '-vbr', 'on',
    '-application', 'audio',
    '-compression_level', '5',
    '-frame_duration', '20',
    '-page_duration', '20000',
    '-flush_packets', '1',
    '-f', 'ogg',
    'pipe:1'
  ];

  let ff;
  try {
    ff = spawn(ffmpegResolvedPath, opusArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
  } catch (err) {
    console.error(`[Opus Spawn Error - ${session.id} ${tierKey}]`, err.message);
    opusAvailable = false;
    for (const s of sessions.values()) transitionOpusTierToAdpcm(s, 'opus_spawn_error');
    return;
  }

  tier.ffmpeg = ff;
  let producedBytes = 0;
  let zeroByteTimer = setTimeout(() => {
    if (tier.ffmpeg === ff && producedBytes === 0 && tier.wsListeners.size > 0) {
      console.warn(`[Opus Watchdog - ${session.id} ${tierKey}] 0 bytes after 1.5s — switching to ws_adpcm.`);
      opusAvailable = false;
      try { ff.kill('SIGTERM'); } catch (_) {}
      if (tier.ffmpeg === ff) tier.ffmpeg = null;
      for (const s of sessions.values()) transitionOpusTierToAdpcm(s, 'opus_zero_output');
    }
  }, 1500);

  if (ff.stderr) {
    let logged = false;
    ff.stderr.on('data', d => {
      if (!logged) {
        logged = true;
        console.warn(`[Opus stderr - ${session.id} ${tierKey}]`, d.toString().trim().slice(0, 240));
      }
    });
  }
  if (ff.stdin) ff.stdin.on('error', () => {});

  ff.on('error', err => {
    if (zeroByteTimer) { clearTimeout(zeroByteTimer); zeroByteTimer = null; }
    if (tier.ffmpeg === ff) tier.ffmpeg = null;
    opusAvailable = false;
    for (const s of sessions.values()) transitionOpusTierToAdpcm(s, err && err.code ? err.code : 'opus_error');
  });

  ff.stdout.on('data', chunk => {
    producedBytes += chunk.length;
    if (zeroByteTimer) { clearTimeout(zeroByteTimer); zeroByteTimer = null; }
    handleOggOpusChunk(session, tierKey, chunk);
  });

  ff.on('close', code => {
    if (zeroByteTimer) { clearTimeout(zeroByteTimer); zeroByteTimer = null; }
    if (tier.ffmpeg === ff) tier.ffmpeg = null;
    if (code !== 0 && code !== null && !isShuttingDown && producedBytes === 0) {
      opusAvailable = false;
      for (const s of sessions.values()) transitionOpusTierToAdpcm(s, `opus_exit_${code}`);
    }
  });
}

function transitionSessionToAdpcmFallback(session, reason) {
  if (!session) return;
  const fallbackMsg = JSON.stringify({
    type: 'transport_fallback',
    transport: 'ws_adpcm',
    codec: 'adpcm',
    reason: reason || 'ffmpeg_unavailable',
    ffmpegAvailable: false
  });

  for (const tierKey of Object.keys(session.streamTiers)) {
    const tier = session.streamTiers[tierKey];
    if (tier.wsBatchTimer) {
      clearTimeout(tier.wsBatchTimer);
      tier.wsBatchTimer = null;
    }
    tier.wsBatchChunks = [];
    tier.wsBatchBytes = 0;

    for (const c of tier.wsListeners) {
      c.transport = 'ws_adpcm';
      if (c.readyState === 1) {
        try { c.send(fallbackMsg); } catch (_) {}
      }
    }
    tier.wsListeners.clear();

    for (const res of tier.listeners) {
      try {
        if (!res.headersSent) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mp3_unavailable', fallback: 'ws_adpcm' }));
        } else {
          res.end();
        }
      } catch (_) {}
    }
    tier.listeners.clear();
  }
}

function spawnTranscoder(session, tierKey) {
  if (!ffmpegAvailable) {
    transitionSessionToAdpcmFallback(session, 'ffmpeg_unavailable');
    return;
  }
  const tier = session.streamTiers[tierKey];
  const ffmpegArgs = [
    '-loglevel', 'error',
    '-f', 's16le',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-probesize', '32',
    '-analyzeduration', '0',
    '-fflags', 'nobuffer',
    '-i', 'pipe:0',
    '-c:a', 'libmp3lame',
    '-b:a', tier.bitrate,
    '-compression_level', '0',
    '-write_xing', '0',
    '-id3v2_version', '0',
    '-reservoir', '0',
    '-flush_packets', '1',
    '-f', 'mp3',
    'pipe:1'
  ];

  let ff;
  try {
    ff = spawn(ffmpegResolvedPath, ffmpegArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
  } catch (err) {
    console.error(`[FFmpeg Spawn Error - Session ${session.id} ${tierKey}]`, err.message);
    ffmpegAvailable = false;
    transitionSessionToAdpcmFallback(session, 'ffmpeg_spawn_error');
    return;
  }

  tier.ffmpeg = ff;
  const startedAt = Date.now();
  let producedBytes = 0;
  let zeroByteTimer = setTimeout(() => {
    if (tier.ffmpeg === ff && producedBytes === 0 && ((tier.wsListeners && tier.wsListeners.size > 0) || (tier.listeners && tier.listeners.size > 0))) {
      console.warn(`[FFmpeg Watchdog - Session ${session.id} ${tierKey}] 0 MP3 bytes after 1.5s — switching all clients to built-in IMA ADPCM.`);
      ffmpegAvailable = false;
      try { ff.kill('SIGTERM'); } catch (_) {}
      if (tier.ffmpeg === ff) tier.ffmpeg = null;
      for (const s of sessions.values()) {
        transitionSessionToAdpcmFallback(s, 'ffmpeg_zero_output');
      }
    }
  }, 1500);

  // Always drain stderr so FFmpeg never deadlocks on a full 64KB OS pipe buffer
  if (ff.stderr) {
    let loggedErr = false;
    ff.stderr.on('data', (d) => {
      if (!loggedErr) {
        loggedErr = true;
        console.warn(`[FFmpeg stderr - Session ${session.id} ${tierKey}]`, d.toString().trim().slice(0, 240));
      }
    });
  }
  if (ff.stdin) {
    ff.stdin.on('error', () => {});
  }

  ff.on('error', (err) => {
    clearTimeout(zeroByteTimer);
    console.error(`[FFmpeg Error - Session ${session.id} ${tierKey}]`, err.message);
    if (tier.ffmpeg === ff) tier.ffmpeg = null;
    ffmpegAvailable = false;
    for (const s of sessions.values()) {
      transitionSessionToAdpcmFallback(s, err && err.code ? err.code : 'ffmpeg_error');
    }
  });

  ff.stdout.on('data', (chunk) => {
    producedBytes += chunk.length;
    if (zeroByteTimer) { clearTimeout(zeroByteTimer); zeroByteTimer = null; }
    broadcastTier(session, tierKey, chunk);
  });

  ff.on('close', (code) => {
    if (zeroByteTimer) { clearTimeout(zeroByteTimer); zeroByteTimer = null; }
    if (tier.ffmpeg === ff) tier.ffmpeg = null;
    if (code !== 0 && code !== null && !isShuttingDown && producedBytes === 0 && (Date.now() - startedAt) < 10000) {
      console.warn(`[FFmpeg Exited ${code} - Session ${session.id} ${tierKey}] Produced 0 bytes — falling back to built-in IMA ADPCM.`);
      ffmpegAvailable = false;
      for (const s of sessions.values()) {
        transitionSessionToAdpcmFallback(s, `ffmpeg_exit_${code}`);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 1. TCP Server (Multi-Session Audio Ingest from SUN LO VST3 / AU)
// ---------------------------------------------------------------------------
const tcpServer = net.createServer((socket) => {
  socket.setNoDelay(true);

  const remoteAddress = `${socket.remoteAddress}:${socket.remotePort}`;
  console.log(`\n[TCP Ingest] Connection initiated from ${remoteAddress}`);

  let boundSession = null;
  let handshakeDone = false;
  let headerBuffer = Buffer.alloc(0);

  socket.on('data', (incoming) => {
    if (!handshakeDone) {
      headerBuffer = Buffer.concat([headerBuffer, incoming]);
      const newlineIdx = headerBuffer.indexOf(0x0A);

      if (newlineIdx !== -1) {
        const line = headerBuffer.subarray(0, newlineIdx).toString('utf8').trim();
        const leftover = headerBuffer.subarray(newlineIdx + 1);
        headerBuffer = Buffer.alloc(0);

        if (line.startsWith('SUNLO EXPIRE ')) {
          const sessId = line.substring(13).trim();
          console.log(`[TCP Ingest] Received explicit EXPIRE for session: ${sessId}`);
          expireSession(sessId);
          socket.destroy();
          return;
        } else if (line.startsWith('SUNLO SESSION ')) {
          const sessId = line.substring(14).trim();
          boundSession = getOrCreateSession(sessId);
          console.log(`[TCP Ingest] Bound connection to Session: ${boundSession.id}`);
        } else {
          boundSession = getOrCreateSession('default');
          console.log(`[TCP Ingest] Legacy connection bound to default session`);
        }

        handshakeDone = true;
        boundSession.active = true;
        boundSession.expired = false;

        if (boundSession.disconnectTimer) {
          clearTimeout(boundSession.disconnectTimer);
          boundSession.disconnectTimer = null;
        }

        if (boundSession.tcpSocket && boundSession.tcpSocket !== socket) {
          try { boundSession.tcpSocket.destroy(); } catch (_) {}
        }
        boundSession.tcpSocket = socket;
        if (relayEnabled) ensureRelayUplink(boundSession);

        if (leftover.length > 0) {
          processAudioChunk(boundSession, leftover);
        }
        return;
      }

      if (headerBuffer.length >= 256) {
        boundSession = getOrCreateSession('default');
        handshakeDone = true;
        boundSession.active = true;
        boundSession.expired = false;
        if (boundSession.disconnectTimer) {
          clearTimeout(boundSession.disconnectTimer);
          boundSession.disconnectTimer = null;
        }
        boundSession.tcpSocket = socket;
        if (relayEnabled) ensureRelayUplink(boundSession);
        const chunk = headerBuffer;
        headerBuffer = Buffer.alloc(0);
        processAudioChunk(boundSession, chunk);
      }
      return;
    }

    if (boundSession && !boundSession.expired) {
      const expMarker = Buffer.from('SUNLO EXPIRE ');
      const expIdx = incoming.indexOf(expMarker);
      if (expIdx !== -1) {
        if (expIdx > 0) {
          processAudioChunk(boundSession, incoming.subarray(0, expIdx));
        }
        const tail = incoming.subarray(expIdx + expMarker.length).toString('utf8');
        const nl = tail.indexOf('\n');
        const sessId = (nl !== -1 ? tail.substring(0, nl) : tail).trim() || boundSession.id;
        console.log(`[TCP Ingest] Received inline EXPIRE for session: ${sessId}`);
        expireSession(sessId);
        socket.destroy();
        return;
      }
      processAudioChunk(boundSession, incoming);
    }
  });

  function resolveWsMp3TierKey(ws) {
    const reqTier = ws.requestedTier || 'realtime';
    const hostHdr = String(ws.clientHost || '');
    const isLhr = hostHdr.includes('.lhr.') || hostHdr.includes('localhost.run');
    if (reqTier === '320k' && !isLhr) return 'hq';
    if (reqTier === '128k' || !isLhr) return (reqTier === 'realtime' ? 'low' : 'low');
    return 'eco'; // 96 kbps fits comfortably under localhost.run ~125-155 kbps SSH tunnel ceiling
  }

  function flushWsAudio(session) {
    if (!session || session.wsPcmBytes <= 0) return;
    if (session.wsFlushTimer) {
      clearTimeout(session.wsFlushTimer);
      session.wsFlushTimer = null;
    }
    const payload = session.wsPcmChunks.length === 1
      ? session.wsPcmChunks[0]
      : Buffer.concat(session.wsPcmChunks, session.wsPcmBytes);
    session.wsPcmChunks = [];
    session.wsPcmBytes = 0;

    if (session.wsClients.size > 0) {
      for (const ws of session.wsClients) {
        if (ws.isBroadcaster) continue;
        if (ws.readyState !== 1) continue;
        // Raw PCM only — ws_adpcm and ws_opus have their own low-latency batchers
        if (ws.transport === 'ws_mp3' || ws.transport === 'http_mp3' || ws.transport === 'ws_adpcm' || ws.transport === 'ws_opus') continue;
        if (ws.bufferedAmount > 64 * 1024) continue;
        try {
          ws.send(payload, { binary: true });
        } catch (_) {
          session.wsClients.delete(ws);
        }
      }
    }
  }

  function flushAdpcmAudio(session) {
    if (!session || session.adpcmBatchBytes <= 0) return;
    if (session.adpcmFlushTimer) {
      clearTimeout(session.adpcmFlushTimer);
      session.adpcmFlushTimer = null;
    }
    let hasAdpcmClient = getP2pAdpcmWant(session)
      || Boolean(session.relayStats && session.relayStats.adpcm > 0 && session.relayUplink && session.relayUplink.readyState === 1);
    if (!hasAdpcmClient) {
      for (const ws of session.wsClients) {
        if (!ws.isBroadcaster && ws.readyState === 1 && ws.transport === 'ws_adpcm') {
          hasAdpcmClient = true;
          break;
        }
      }
    }

    let raw = session.adpcmBatchChunks.length === 1
      ? session.adpcmBatchChunks[0]
      : Buffer.concat(session.adpcmBatchChunks, session.adpcmBatchBytes);
    session.adpcmBatchChunks = [];
    session.adpcmBatchBytes = 0;

    if (!hasAdpcmClient) {
      session.adpcmRemainder = Buffer.alloc(0);
      return;
    }

    if (session.adpcmRemainder && session.adpcmRemainder.length > 0) {
      raw = Buffer.concat([session.adpcmRemainder, raw]);
      session.adpcmRemainder = Buffer.alloc(0);
    }

    // Keep strict 8-byte (2 stereo frame) alignment so 2:1 downsampling (24kHz) never drops odd samples
    const aligned8 = raw.length - (raw.length % 8);
    if (aligned8 <= 0) {
      session.adpcmRemainder = raw;
      return;
    }
    if (raw.length > aligned8) {
      session.adpcmRemainder = Buffer.from(raw.subarray(aligned8));
      raw = raw.subarray(0, aligned8);
    }

    let cachedAdpcmHq = null;
    let cachedAdpcmEcoStereo = null;
    let cachedAdpcmEcoMono = null;

    for (const ws of session.wsClients) {
      if (ws.isBroadcaster || ws.readyState !== 1 || ws.transport !== 'ws_adpcm') continue;
      // Anti-bufferbloat cap: 96KB (~2.0s max @ 48kHz stereo ADPCM)
      if (ws.bufferedAmount > 96 * 1024) continue;
      const hostHdr = String(ws.clientHost || '');
      const isLhr = hostHdr.includes('.lhr.') || hostHdr.includes('localhost.run');
      let packet = null;
      if (isLhr) {
        if (!cachedAdpcmEcoMono) cachedAdpcmEcoMono = encodeAdpcmPacket(session, raw, 'eco_mono');
        packet = cachedAdpcmEcoMono;
      } else if (ws.requestedTier === '128k') {
        if (!cachedAdpcmEcoStereo) cachedAdpcmEcoStereo = encodeAdpcmPacket(session, raw, 'eco_stereo');
        packet = cachedAdpcmEcoStereo;
      } else {
        // Default REALTIME & 320K ADPCM fallback preserves full 48kHz stereo bandwidth (no 24kHz lo-fi cutoff!)
        if (!cachedAdpcmHq) cachedAdpcmHq = encodeAdpcmPacket(session, raw, 'hq_stereo');
        packet = cachedAdpcmHq;
      }
      if (packet) {
        try {
          ws.send(packet, { binary: true });
        } catch (_) {
          session.wsClients.delete(ws);
        }
      }
    }

    if (session.p2pPeers && getP2pAdpcmWant(session)) {
      for (const peer of session.p2pPeers.values()) {
        if (!peer.ready || !peer.dc || peer.dc.readyState !== 'open' || peer.transport !== 'ws_adpcm') continue;
        if ((peer.dc.bufferedAmount || 0) > 64 * 1024) continue;
        const p2pPacket = (peer.requestedTier === '128k')
          ? (cachedAdpcmEcoStereo || (cachedAdpcmEcoStereo = encodeAdpcmPacket(session, raw, 'eco_stereo')))
          : (cachedAdpcmHq || (cachedAdpcmHq = encodeAdpcmPacket(session, raw, 'hq_stereo')));
        if (p2pPacket) { try { peer.dc.send(p2pPacket); } catch (_) {} }
      }
    }
    if (session.relayStats && session.relayStats.adpcm > 0 && session.relayUplink && session.relayUplink.readyState === 1 && session.relayUplink.bufferedAmount < 128 * 1024) {
      const relayPacket = (session.streamTier === '128k')
        ? (cachedAdpcmEcoStereo || (cachedAdpcmEcoStereo = encodeAdpcmPacket(session, raw, 'eco_stereo')))
        : (cachedAdpcmHq || (cachedAdpcmHq = encodeAdpcmPacket(session, raw, 'hq_stereo')));
      if (relayPacket) {
        try { session.relayUplink.send(relayPacket, { binary: true }); } catch (_) {}
      }
    }
  }

  function processAudioChunk(session, incoming) {
    session.totalBytesIngested += incoming.length;

    let chunk = incoming;
    if (session.pcmRemainder.length > 0) {
      chunk = Buffer.concat([session.pcmRemainder, incoming]);
      session.pcmRemainder = Buffer.alloc(0);
    }

    const alignedLength = chunk.length - (chunk.length % 4);
    if (alignedLength === 0) {
      session.pcmRemainder = chunk;
      return;
    }

    const alignedChunk = chunk.subarray(0, alignedLength);
    if (chunk.length > alignedLength) {
      session.pcmRemainder = chunk.subarray(alignedLength);
    }

    const numSamples = alignedLength / 2;
    for (let i = 0; i < numSamples; i += 2) {
      const sL = Math.abs(alignedChunk.readInt16LE(i * 2)) / 32768.0;
      const sR = Math.abs(alignedChunk.readInt16LE((i + 1) * 2)) / 32768.0;
      if (sL > session.broadcastPeakL) session.broadcastPeakL = sL;
      if (sR > session.broadcastPeakR) session.broadcastPeakR = sR;
    }

    // 1a. LOCAL LAN RAW PCM PATH: ~20ms (3840 bytes) frames
    session.wsPcmChunks.push(Buffer.from(alignedChunk));
    session.wsPcmBytes += alignedChunk.length;
    if (session.wsPcmBytes >= 3840) {
      flushWsAudio(session);
    } else if (!session.wsFlushTimer) {
      session.wsFlushTimer = setTimeout(() => {
        flushWsAudio(session);
      }, 20);
    }

    // 1b. REMOTE ADPCM PATH: Steady 40ms (7680 bytes = 1920 stereo frames) pacing cuts WAN frame rate in half
    session.adpcmBatchChunks.push(Buffer.from(alignedChunk));
    session.adpcmBatchBytes += alignedChunk.length;
    if (session.adpcmBatchBytes >= 3840) {
      flushAdpcmAudio(session);
    } else if (!session.adpcmFlushTimer) {
      session.adpcmFlushTimer = setTimeout(() => {
        flushAdpcmAudio(session);
      }, 40);
    }

    // 2. High-Frequency DAW Telemetry & VU Peak Broadcast (30 FPS)
    const now = Date.now();
    if (now - session.lastPeakBroadcast > 33) {
      session.lastPeakBroadcast = now;
      const telemPayload = JSON.stringify({
        type: 'daw_telemetry',
        sessionId: session.id,
        peakL: session.broadcastPeakL,
        peakR: session.broadcastPeakR,
        trackName: session.dawMetadata.trackName,
        bpm: session.dawMetadata.bpm,
        timeSig: session.dawMetadata.timeSig,
        key: session.dawMetadata.key,
        timecode: session.dawMetadata.timecode,
        isPlaying: session.dawMetadata.isPlaying
      });

      for (const ws of session.wsClients) {
        if (ws.readyState === 1) {
          try { ws.send(telemPayload); } catch (_) {}
        }
      }
      broadcastJsonToP2pPeers(session, telemPayload);
      if (session.relayUplink && session.relayUplink.readyState === 1 && session.relayStats && session.relayStats.total > 0) {
        try { session.relayUplink.send(telemPayload); } catch (_) {}
      }
      session.broadcastPeakL = 0;
      session.broadcastPeakR = 0;
    }

    // 3. HTTP & WebSocket Compressed MP3 & Low-Latency Opus PATH
    if (ffmpegAvailable) {
      for (const key of ['eco', 'low', 'hq']) {
        const tier = session.streamTiers[key];
        if (tier && ((tier.listeners && tier.listeners.size > 0) || (tier.wsListeners && tier.wsListeners.size > 0))) {
          if (!tier.ffmpeg) spawnTranscoder(session, key);
          if (tier.ffmpeg && tier.ffmpeg.stdin && !tier.ffmpeg.stdin.destroyed) {
            try { tier.ffmpeg.stdin.write(alignedChunk); } catch (_) {}
          }
        }
      }
    }
    if (opusAvailable) {
      for (const key of ['opus_eco', 'opus_hq', 'opus_master']) {
        const tier = session.streamTiers[key];
        const needed = tier && ((tier.wsListeners && tier.wsListeners.size > 0) || getRelayOpusWant(session, key) || getP2pOpusWant(session, key));
        if (needed) {
          if (OpusScriptLib) {
            feedOpusScriptChunk(session, key, alignedChunk);
          } else {
            if (!tier.ffmpeg) spawnOpusTranscoder(session, key);
            if (tier.ffmpeg && tier.ffmpeg.stdin && !tier.ffmpeg.stdin.destroyed) {
              try { tier.ffmpeg.stdin.write(alignedChunk); } catch (_) {}
            }
          }
        } else if (tier && tier.opusEnc) {
          // Free WASM encoder cleanly when nobody is listening to this tier
          try { tier.opusEnc.delete(); } catch (_) {}
          tier.opusEnc = null;
          tier.opusPcmRem = Buffer.alloc(0);
        }
      }
    }
  }

  socket.on('close', () => {
    console.log(`[TCP Ingest] Socket closed (${remoteAddress})`);
    if (boundSession && boundSession.tcpSocket === socket) {
      boundSession.tcpSocket = null;

      clearTimeout(boundSession.disconnectTimer);
      boundSession.disconnectTimer = setTimeout(() => {
        // Only auto-expire if BOTH TCP audio socket AND broadcaster UI WebSocket are gone for 2 full minutes
        if (!boundSession.tcpSocket && boundSession.active && !hasActiveBroadcasterWs(boundSession)) {
          console.log(`[TCP Ingest] Session ${boundSession.id} idle timeout reached (120s). Expiring session.`);
          expireSession(boundSession.id);
        }
      }, 120000);
    }
  });

  socket.on('error', (err) => {
    console.error(`[TCP Ingest] Socket error (${remoteAddress}):`, err.message);
    socket.destroy();
  });
});

tcpServer.on('error', (err) => {
  tcpListening = false;
  console.error('[TCP Server Error]', err.message);
  if (err && err.code === 'EADDRINUSE' && !isShuttingDown && tcpRetryCount < 20) {
    tcpRetryCount++;
    setTimeout(() => {
      if (!isShuttingDown && !tcpListening) {
        try { tcpServer.listen(TCP_PORT, '0.0.0.0'); } catch (_) {}
      }
    }, 250);
    return;
  }
  console.error('[FATAL] TCP audio ingest port unavailable. Exiting cleanly so host can respawn.');
  shutdown();
});

// ---------------------------------------------------------------------------
// 2. HTTP & WebSocket Server Setup
// ---------------------------------------------------------------------------
const app = express();
app.use(cors());

const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};
const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.webmanifest', '.svg']);
const IMAGE_CACHE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.svg', '.ico', '.webp']);
const staticAssetCache = new Map();

function getCachedStaticAsset(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return null;

  const existing = staticAssetCache.get(filePath);
  if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
    return existing;
  }

  const raw = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    ext,
    contentType: STATIC_MIME_TYPES[ext] || 'application/octet-stream',
    etag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
    raw,
    gzip: null,
    br: null
  };

  if (COMPRESSIBLE_EXTS.has(ext) && raw.length >= 256) {
    entry.gzip = zlib.gzipSync(raw, { level: 9 });
    entry.br = zlib.brotliCompressSync(raw, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 }
    });
  }
  staticAssetCache.set(filePath, entry);
  return entry;
}

function sendCompressedAsset(req, res, filePath) {
  try {
    const asset = getCachedStaticAsset(filePath);
    if (!asset) return false;

    const ifNoneMatch = req.headers['if-none-match'];
    const cacheControl = IMAGE_CACHE_EXTS.has(asset.ext)
      ? 'public, max-age=86400'
      : 'no-cache';

    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('ETag', asset.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', cacheControl);

    if (ifNoneMatch && ifNoneMatch === asset.etag) {
      res.status(304).end();
      return true;
    }

    const ae = String(req.headers['accept-encoding'] || '');
    let payload = asset.raw;
    if (asset.br && /\bbr\b/i.test(ae)) {
      res.setHeader('Content-Encoding', 'br');
      payload = asset.br;
    } else if (asset.gzip && /\bgzip\b/i.test(ae)) {
      res.setHeader('Content-Encoding', 'gzip');
      payload = asset.gzip;
    }

    res.setHeader('Content-Length', payload.length);
    if (req.method === 'HEAD') {
      res.status(200).end();
    } else {
      res.status(200).end(payload);
    }
    return true;
  } catch (_) {
    return false;
  }
}

// Pre-warm static assets on startup so remote clients never wait for synchronous compression
try {
  for (const name of fs.readdirSync(PUBLIC_DIR)) {
    const full = path.join(PUBLIC_DIR, name);
    try { getCachedStaticAsset(full); } catch (_) {}
  }
} catch (_) {}

let bundledReceiverTemplateCache = null;
const bundledReceiverCompressedCache = new Map();

function getBundledReceiverTemplate() {
  const htmlPath = path.join(PUBLIC_DIR, 'receiver.html');
  const cssPath = path.join(PUBLIC_DIR, 'style.css');
  const voiceJsPath = path.join(PUBLIC_DIR, 'voice-chat.js');
  const jsPath = path.join(PUBLIC_DIR, 'receiver.js');

  const sHtml = fs.statSync(htmlPath);
  const sCss = fs.statSync(cssPath);
  const sVoice = fs.existsSync(voiceJsPath) ? fs.statSync(voiceJsPath) : { mtimeMs: 0 };
  const sJs = fs.statSync(jsPath);
  const key = `${sHtml.mtimeMs}|${sCss.mtimeMs}|${sVoice.mtimeMs}|${sJs.mtimeMs}`;

  if (bundledReceiverTemplateCache && bundledReceiverTemplateCache.key === key) {
    return bundledReceiverTemplateCache;
  }

  let html = fs.readFileSync(htmlPath, 'utf8');
  let css = fs.readFileSync(cssPath, 'utf8')
    .replace(/url\(['"]?brushed_metal\.jpg['"]?\)/gi,
      'linear-gradient(135deg, rgba(255,255,255,0.08) 0%, rgba(0,0,0,0.06) 50%, rgba(255,255,255,0.06) 100%)');
  const voiceJs = fs.existsSync(voiceJsPath)
    ? fs.readFileSync(voiceJsPath, 'utf8').replace(/<\/script>/gi, '<\\/script>')
    : '';
  const js = fs.readFileSync(jsPath, 'utf8').replace(/<\/script>/gi, '<\\/script>');

  const inlineIcon = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\'%3E%3Crect width=\'16\' height=\'16\' rx=\'4\' fill=\'%23141519\'/%3E%3Ccircle cx=\'8\' cy=\'8\' r=\'5\' fill=\'%23f59e0b\'/%3E%3C/svg%3E">';
  const deferredFonts = `<script>setTimeout(function(){try{var l=document.createElement('link');l.rel='stylesheet';l.href='https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700;800;900&family=Barlow+Semi+Condensed:wght@600;700;800&family=Michroma&family=Share+Tech+Mono&display=swap';document.head.appendChild(l);}catch(_){}},1800);</script>`;

  html = html
    .replace(/<link[^>]*rel="apple-touch-icon"[^>]*>\s*/i, '')
    .replace(/<link[^>]*rel="manifest"[^>]*>\s*/i, '')
    .replace(/<link[^>]*rel="icon"[^>]*>\s*/i, inlineIcon + '\n')
    .replace(/<link[^>]*rel="stylesheet"[^>]*href="style\.css"[^>]*>\s*/i, '')
    .replace(/<link[^>]*rel="preload"[^>]*href="receiver\.js"[^>]*>\s*/i, '')
    .replace(/<script\s+src="voice-chat\.js"><\/script>\s*/i, '')
    .replace(/<link[^>]*fonts\.googleapis\.com[^>]*>\s*/gi, '')
    .replace(/<link[^>]*fonts\.gstatic\.com[^>]*>\s*/gi, '')
    .replace(/<noscript>[\s\S]*?<\/noscript>\s*/gi, '')
    .replace('</head>', `<!--SUNLO_BOOT_SCRIPT-->\n<style>${css}</style>\n</head>`)
    .replace(/<script\s+src="receiver\.js"><\/script>/i, `<script>${voiceJs}</script>\n<script>${js}</script>\n${deferredFonts}`);

  bundledReceiverCompressedCache.clear();
  bundledReceiverTemplateCache = { key, html };
  return bundledReceiverTemplateCache;
}

function sendBundledReceiverHtml(req, res) {
  try {
    const reqSessionParam = (typeof req.query.session === 'string' && req.query.session.trim())
      ? req.query.session.trim()
      : ((typeof req.query.id === 'string' && req.query.id.trim()) ? req.query.id.trim() : '');

    let bootStatus = null;
    if (reqSessionParam) {
      const s = resolveListenerSession(reqSessionParam);
      if (!s || s.expired) {
        bootStatus = {
          success: false,
          sessionId: reqSessionParam,
          expired: true,
          active: false,
          ffmpegAvailable,
          opusAvailable,
          message: 'This session has expired, please ask the host for a new link'
        };
      } else {
        bootStatus = {
          success: true,
          sessionId: s.id,
          active: s.active && (s.tcpSocket !== null || hasActiveBroadcasterWs(s)),
          expired: false,
          ffmpegAvailable,
          opusAvailable,
          tier: s.streamTier,
          daw: s.dawMetadata
        };
      }
    } else {
      const live = resolveListenerSession('default');
      if (live && live.active && !live.expired) {
        bootStatus = {
          success: true,
          sessionId: live.id,
          active: live.active && (live.tcpSocket !== null || hasActiveBroadcasterWs(live)),
          expired: false,
          ffmpegAvailable,
          opusAvailable,
          tier: live.streamTier,
          daw: live.dawMetadata
        };
      }
    }

    const tpl = getBundledReceiverTemplate();
    const bootJson = JSON.stringify(bootStatus);
    const cacheKey = `${tpl.key}|${bootJson}`;
    let entry = bundledReceiverCompressedCache.get(cacheKey);
    if (!entry) {
      const bootScript = `<script>window.__SUNLO_BOOT_STATUS__=${bootJson};</script>`;
      const raw = Buffer.from(tpl.html.replace('<!--SUNLO_BOOT_SCRIPT-->', bootScript), 'utf8');
      entry = {
        raw,
        gzip: zlib.gzipSync(raw, { level: 6 }),
        br: zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
        })
      };
      if (bundledReceiverCompressedCache.size > 32) {
        const oldestKey = bundledReceiverCompressedCache.keys().next().value;
        bundledReceiverCompressedCache.delete(oldestKey);
      }
      bundledReceiverCompressedCache.set(cacheKey, entry);
    }

    const ae = String(req.headers['accept-encoding'] || '');
    let payload = entry.raw;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');

    if (/\bbr\b/i.test(ae)) {
      res.setHeader('Content-Encoding', 'br');
      payload = entry.br;
    } else if (/\bgzip\b/i.test(ae)) {
      res.setHeader('Content-Encoding', 'gzip');
      payload = entry.gzip;
    }

    res.setHeader('Content-Length', payload.length);
    if (req.method === 'HEAD') {
      res.status(200).end();
    } else {
      res.status(200).end(payload);
    }
    return true;
  } catch (err) {
    console.warn('[Receiver Bundle Fallback]', err.message);
    return false;
  }
}

app.use((req, res, next) => {
  if ((req.method === 'GET' || req.method === 'HEAD') && !req.query.split) {
    if (req.path === '/receiver.html' || req.path === '/receiver' || req.path === '/listen') {
      if (sendBundledReceiverHtml(req, res)) return;
    }
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    let relPath = req.path === '/' ? 'index.html' : req.path.replace(/^\/+/, '');
    if (relPath === 'receiver' || relPath === 'listen') relPath = 'receiver.html';
    const candidate = path.resolve(PUBLIC_DIR, relPath);
    if (candidate.startsWith(PUBLIC_DIR + path.sep) && sendCompressedAsset(req, res, candidate)) {
      return;
    }
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  next();
});

app.use(express.static(PUBLIC_DIR, {
  setHeaders: (res, filepath) => {
    if (filepath.endsWith('.json') || filepath.endsWith('.webmanifest')) {
      res.setHeader('Content-Type', 'application/manifest+json');
    }
  }
}));

app.get('/receiver', (req, res) => {
  if (!sendCompressedAsset(req, res, path.join(PUBLIC_DIR, 'receiver.html'))) {
    res.sendFile(path.join(PUBLIC_DIR, 'receiver.html'));
  }
});
app.get('/listen', (req, res) => {
  if (!sendCompressedAsset(req, res, path.join(PUBLIC_DIR, 'receiver.html'))) {
    res.sendFile(path.join(PUBLIC_DIR, 'receiver.html'));
  }
});

// ---------------------------------------------------------------------------
// Session Lifecycle API
// ---------------------------------------------------------------------------
app.get('/api/session/status', (req, res) => {
  const requestedId = req.query.session || req.query.id;
  if (!requestedId) {
    const live = resolveListenerSession('default');
    if (live && live.active && !live.expired) {
      return res.json({
        success: true,
        sessionId: live.id,
        active: live.active && (live.tcpSocket !== null || hasActiveBroadcasterWs(live)),
        expired: false,
        listenersCount: live.wsClients.size + live.streamTiers.low.listeners.size + live.streamTiers.hq.listeners.size,
        tier: live.streamTier,
        daw: live.dawMetadata
      });
    }
    return res.json({ success: false, error: 'No session specified' });
  }

  const session = resolveListenerSession(requestedId);
  if (!session || session.expired) {
    return res.json({
      success: false,
      sessionId: requestedId,
      expired: true,
      active: false,
      message: 'This session has expired, please ask the host for a new link'
    });
  }

  res.json({
    success: true,
    sessionId: session.id,
    active: session.active && (session.tcpSocket !== null || hasActiveBroadcasterWs(session)),
    expired: false,
    listenersCount: session.wsClients.size + session.streamTiers.low.listeners.size + session.streamTiers.hq.listeners.size,
    tier: session.streamTier,
    daw: session.dawMetadata
  });
});

app.all('/api/session/expire', express.json(), (req, res) => {
  const sessionId = req.query.session || (req.body && req.body.session);
  if (sessionId) {
    expireSession(sessionId);
    return res.json({ success: true, sessionId, expired: true });
  }
  res.json({ success: false, error: 'No session specified' });
});

app.get('/api/tier', (req, res) => {
  const sessionId = req.query.session || 'default';
  const session = resolveListenerSession(sessionId) || getOrCreateSession(sessionId);
  res.json({ tier: session.streamTier });
});

app.post('/api/tier', express.json(), (req, res) => {
  const { tier, session: sessId } = req.body || {};
  const validTiers = ['realtime', '320k', '128k'];
  const session = getOrCreateSession(sessId || req.query.session || 'default');

  if (validTiers.includes(tier)) {
    session.streamTier = tier;
    console.log(`[Stream Tier] Session ${session.id} tier set to: ${tier.toUpperCase()}`);

    const tierBroadcast = JSON.stringify({
      type: 'tier_update',
      sessionId: session.id,
      tier: session.streamTier,
      tierLabel: session.streamTier === 'realtime'
        ? '48.0 kHz | 24-BIT LOSSLESS'
        : (session.streamTier === '320k' ? '48.0 kHz | 320 KBPS STUDIO HQ' : '48.0 kHz | 128 KBPS FAST ECO')
    });

    for (const client of session.wsClients) {
      if (client.readyState === 1) {
        try { client.send(tierBroadcast); } catch (_) {}
      }
    }
    return res.json({ success: true, tier: session.streamTier });
  }
  res.status(400).json({ error: 'Invalid tier', valid: validTiers });
});

// Create HTTP & WebSocket Servers (with edge keep-alive tuning for Cloudflare / reverse proxies)
const httpServer = http.createServer(app);
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 66000;
httpServer.requestTimeout = 30000;

const wss = new WebSocket.Server({
  server: httpServer,
  path: '/ws',
  perMessageDeflate: false
});

wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url, 'http://127.0.0.1:3000');
  const sessionId = reqUrl.searchParams.get('session') || 'default';
  const roleParam = reqUrl.searchParams.get('role');
  const isProbe = roleParam === 'probe';
  const isBroadcaster = roleParam === 'broadcaster' || reqUrl.searchParams.get('client') === 'plugin';

  // For tunnel preflight probe sockets, respond cleanly without mutating real studio sessions
  if (isProbe) {
    ws.send(JSON.stringify({ type: 'handshake', probe: true, version: SERVER_VERSION }));
    ws.on('message', () => {});
    return;
  }

  const session = (!isBroadcaster && sessionId === 'default')
    ? (resolveListenerSession('default') || getOrCreateSession(sessionId))
    : getOrCreateSession(sessionId);

  if (isBroadcaster && relayEnabled) {
    ensureRelayUplink(session);
  }

  if (session.expired) {
    ws.send(JSON.stringify({
      type: 'session_expired',
      sessionId: session.id,
      message: 'This session has expired, please ask the host for a new link'
    }));
    try { ws.close(1000, 'Session Expired'); } catch (_) {}
    return;
  }

  const hostHdr = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  const isLocalHostHeader = /^(127\.0\.0\.1|localhost|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)(:\d+)?$/i.test(hostHdr);
  const urlTransport = reqUrl.searchParams.get('transport');
  const urlTier = reqUrl.searchParams.get('tier');

  ws.sessionId = session.id;
  ws.session = session;
  ws.isBroadcaster = isBroadcaster;
  ws.isAlive = true;
  ws.missedPongs = 0;
  ws.clientHost = hostHdr;
  ws.transport = isBroadcaster
    ? 'broadcaster'
    : (urlTransport || (isLocalHostHeader ? 'ws_pcm' : (opusAvailable ? 'ws_opus' : 'ws_adpcm')));
  if (!isBroadcaster && !opusAvailable && ws.transport === 'ws_opus') {
    ws.transport = 'ws_adpcm';
  }
  if (!isBroadcaster && !ffmpegAvailable && (ws.transport === 'ws_mp3' || ws.transport === 'http_mp3')) {
    ws.transport = opusAvailable ? 'ws_opus' : 'ws_adpcm';
  }
  ws.requestedTier = urlTier || session.streamTier || 'realtime';
  session.wsClients.add(ws);

  ws.assignWsMp3Subscription = () => {
    for (const key of Object.keys(session.streamTiers)) {
      session.streamTiers[key].wsListeners.delete(ws);
    }
    if (!ws.isBroadcaster && ws.transport === 'ws_opus') {
      if (!opusAvailable) {
        ws.transport = 'ws_adpcm';
        if (ws.readyState === 1) {
          try {
            ws.send(JSON.stringify({
              type: 'transport_fallback',
              transport: 'ws_adpcm',
              codec: 'adpcm',
              reason: 'opus_unavailable',
              opusAvailable: false,
              ffmpegAvailable
            }));
          } catch (_) {}
        }
        return;
      }
      const isLhr = ws.clientHost.includes('.lhr.') || ws.clientHost.includes('localhost.run');
      const targetKey = (isLhr || ws.requestedTier === '128k')
        ? 'opus_eco'
        : (ws.requestedTier === '320k' ? 'opus_master' : 'opus_hq');
      ws.opusBitrate = targetKey === 'opus_master' ? 320 : (targetKey === 'opus_hq' ? 256 : 128);
      const tier = session.streamTiers[targetKey];
      if (tier) {
        tier.wsListeners.add(ws);
      }
      return;
    }
    if (!ws.isBroadcaster && (ws.transport === 'ws_mp3' || ws.transport === 'http_mp3') && !ffmpegAvailable) {
      ws.transport = 'ws_adpcm';
      if (ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({
            type: 'transport_fallback',
            transport: 'ws_adpcm',
            codec: 'adpcm',
            reason: 'ffmpeg_unavailable',
            ffmpegAvailable: false,
            opusAvailable
          }));
        } catch (_) {}
      }
      return;
    }
    if (!ws.isBroadcaster && ws.transport === 'ws_mp3') {
      const targetKey = (ws.clientHost.includes('.lhr.') || ws.clientHost.includes('localhost.run'))
        ? 'eco'
        : (ws.requestedTier === '320k' ? 'hq' : 'low');
      const tier = session.streamTiers[targetKey];
      if (tier) {
        tier.wsListeners.add(ws);
        const aligned = getAlignedRecentChunks(tier);
        if (aligned.length > 0) {
          try { ws.send(Buffer.concat([WS_MAGIC_MP3, ...aligned]), { binary: true }); } catch (_) {}
        }
      }
    }
  };
  const assignWsMp3Subscription = ws.assignWsMp3Subscription;
  assignWsMp3Subscription();

  const listenerCount = Array.from(session.wsClients).filter(c => !c.isBroadcaster).length
    + session.streamTiers.low.listeners.size + session.streamTiers.hq.listeners.size;

  console.log(`[WebSocket] ${isBroadcaster ? 'Broadcaster' : 'Listener'} joined Session ${session.id} (transport=${ws.transport}, opus=${opusAvailable}, ffmpeg=${ffmpegAvailable}). Listeners: ${listenerCount}`);

  ws.send(JSON.stringify({
    type: 'handshake',
    sessionId: session.id,
    rate: SAMPLE_RATE,
    channels: CHANNELS,
    format: 's16le',
    ffmpegAvailable,
    opusAvailable,
    cfStatus: tunnelRoutes.cloudflare.status,
    cfError: tunnelRoutes.cloudflare.lastError || '',
    effectiveTransport: ws.transport,
    opusBitrate: ws.opusBitrate || 256,
    tier: session.streamTier,
    tierLabel: session.streamTier === 'realtime'
      ? '48.0 kHz | 24-BIT LOSSLESS'
      : (session.streamTier === '320k' ? '48.0 kHz | 320 KBPS STUDIO HQ' : '48.0 kHz | 128 KBPS FAST ECO'),
    live: session.active && session.tcpSocket !== null,
    frequency: session.broadcastFrequency,
    daw: session.dawMetadata,
    controlState: session.controlState,
    publicUrl: configuredPublicUrl,
    backupUrl: configuredBackupUrl,
    listenersCount: Math.max(0, listenerCount)
  }));

  // Notify session peers of updated listener count
  const countMsg = JSON.stringify({ type: 'listeners_count', listenersCount: listenerCount });
  for (const c of session.wsClients) {
    if (c.readyState === 1) {
      try { c.send(countMsg); } catch (_) {}
    }
  }

  ws.on('pong', () => { ws.isAlive = true; ws.missedPongs = 0; });
  ws.on('ping', () => { ws.isAlive = true; ws.missedPongs = 0; });

  ws.on('message', (message, isBinary) => {
    ws.isAlive = true;
    ws.missedPongs = 0;
    if (isBinary) {
      // Dedicated low-latency two-way Talkback voice relay ("SUNLOVOI", ~67 kbps mono ADPCM per speaker)
      if (Buffer.isBuffer(message) && message.length >= 18 && message.length <= 4096 &&
          message.subarray(0, 8).equals(WS_MAGIC_VOICE)) {
        if (!ws.speakerId) {
          if (ws.isBroadcaster) {
            ws.speakerId = 1;
          } else {
            const used = new Set([1]);
            for (const c of session.wsClients) { if (c.speakerId) used.add(c.speakerId); }
            let cid = session.nextSpeakerId || 2;
            for (let i = 0; i < 253 && used.has(cid); i++) cid = cid >= 254 ? 2 : cid + 1;
            session.nextSpeakerId = cid >= 254 ? 2 : cid + 1;
            ws.speakerId = cid;
          }
        }
        const stamped = Buffer.from(message);
        stamped[9] = ws.speakerId & 0xFF;
        for (const client of session.wsClients) {
          if (client === ws || client.readyState !== 1) continue;
          if (client.bufferedAmount > 96 * 1024) continue;
          try {
            client.send(stamped, { binary: true });
          } catch (_) {
            session.wsClients.delete(client);
          }
        }
        broadcastJsonToP2pPeers(session, stamped);
        if (session.relayUplink && session.relayUplink.readyState === 1 && session.relayUplink.bufferedAmount < 96 * 1024) {
          try { session.relayUplink.send(stamped, { binary: true }); } catch (_) {}
        }
      }
      return;
    }
    if (!isBinary) {
      try {
        const data = JSON.parse(message.toString());
        if (data.type === 'ping') {
          ws.send(JSON.stringify({
            type: 'pong',
            clientTime: data.clientTime,
            serverTime: Date.now(),
            listenersCount: Array.from(session.wsClients).filter(c => !c.isBroadcaster).length
          }));
        } else if (data.type === 'register_broadcaster' || data.role === 'broadcaster' || data.role === 'plugin') {
          ws.isBroadcaster = true;
          ws.transport = 'broadcaster';
          for (const key of Object.keys(session.streamTiers)) {
            session.streamTiers[key].wsListeners.delete(ws);
          }
          console.log(`[WebSocket] Client registered as BROADCASTER for Session ${session.id}.`);
        } else if (data.type === 'register_client' || data.role === 'client') {
          ws.isBroadcaster = false;
          if (typeof data.transport === 'string') {
            if (data.transport === 'ws_opus' && !opusAvailable) {
              ws.transport = 'ws_adpcm';
            } else if ((data.transport === 'ws_mp3' || data.transport === 'http_mp3') && !ffmpegAvailable) {
              ws.transport = opusAvailable ? 'ws_opus' : 'ws_adpcm';
            } else {
              ws.transport = data.transport;
            }
          }
          if (typeof data.tier === 'string') ws.requestedTier = data.tier;
          assignWsMp3Subscription();
        } else if (data.type === 'set_tier' || data.type === 'request_tier' || data.type === 'client_set_tier') {
          const validTiers = ['realtime', '320k', '128k'];
          if (validTiers.includes(data.tier)) {
            session.streamTier = data.tier;
            ws.tier = data.tier;
            ws.requestedTier = data.tier;
            for (const c of session.wsClients) {
              if (!c.isBroadcaster) {
                c.requestedTier = data.tier;
              }
            }
            console.log(`[WebSocket] Session ${session.id} tier set to: ${session.streamTier.toUpperCase()} (by ${ws.isBroadcaster ? 'broadcaster' : 'client'})`);

            const tierBroadcast = JSON.stringify({
              type: 'tier_update',
              sessionId: session.id,
              tier: session.streamTier,
              opusBitrate: session.streamTier === '320k' ? 320 : (session.streamTier === '128k' ? 128 : 256),
              tierLabel: session.streamTier === 'realtime'
                ? '48.0 kHz | 24-BIT LOSSLESS'
                : (session.streamTier === '320k' ? '48.0 kHz | 320 KBPS STUDIO HQ' : '48.0 kHz | 128 KBPS FAST ECO'),
              fromClient: !ws.isBroadcaster
            });
            for (const client of session.wsClients) {
              if (!client.isBroadcaster && client.assignWsMp3Subscription) {
                client.assignWsMp3Subscription();
              }
              if (client.readyState === 1) {
                try { client.send(tierBroadcast); } catch (_) {}
              }
            }
            broadcastJsonToP2pPeers(session, tierBroadcast);
            if (session.relayUplink && session.relayUplink.readyState === 1) {
              try { session.relayUplink.send(tierBroadcast); } catch (_) {}
            }
          }
        } else if (data.type === 'voice_state') {
          const voiceStateMsg = JSON.stringify({
            type: 'voice_state',
            sessionId: session.id,
            active: Boolean(data.active),
            sender: ws.isBroadcaster ? 'host' : 'listener',
            speakerId: ws.isBroadcaster ? 1 : (ws.speakerId || Number(data.speakerId) || 2)
          });
          for (const client of session.wsClients) {
            if (client !== ws && client.readyState === 1) {
              try { client.send(voiceStateMsg); } catch (_) {}
            }
          }
          broadcastJsonToP2pPeers(session, voiceStateMsg);
          if (session.relayUplink && session.relayUplink.readyState === 1) {
            try { session.relayUplink.send(voiceStateMsg); } catch (_) {}
          }
        } else if (data.type === 'param_change') {
          // Only host broadcaster updates session state; remote listeners keep EQ/pan/mute/buffer local!
          if (!ws.isBroadcaster) return;
          if (data.id && Object.prototype.hasOwnProperty.call(session.controlState, data.id)) {
            session.controlState[data.id] = data.value;
          }
          const paramMsg = JSON.stringify({
            type: 'param_change',
            sessionId: session.id,
            id: data.id,
            value: data.value,
            sender: ws.isBroadcaster ? 'broadcaster' : 'client'
          });
          for (const client of session.wsClients) {
            if (client !== ws && client.readyState === 1) {
              try { client.send(paramMsg); } catch (_) {}
            }
          }
          broadcastJsonToP2pPeers(session, paramMsg);
          if (session.relayUplink && session.relayUplink.readyState === 1) {
            try { session.relayUplink.send(paramMsg); } catch (_) {}
          }
        }
      } catch (_) {}
    }
  });

  ws.on('close', () => {
    session.wsClients.delete(ws);
    for (const key of Object.keys(session.streamTiers)) {
      session.streamTiers[key].wsListeners.delete(ws);
    }
    const remainingListeners = Array.from(session.wsClients).filter(c => !c.isBroadcaster).length
      + session.streamTiers.low.listeners.size + session.streamTiers.hq.listeners.size;
    console.log(`[WebSocket] Client left Session ${session.id}. Listeners: ${remainingListeners}`);
    const msg = JSON.stringify({ type: 'listeners_count', listenersCount: remainingListeners });
    for (const c of session.wsClients) {
      if (c.readyState === 1) {
        try { c.send(msg); } catch (_) {}
      }
    }
  });

  ws.on('error', () => {
    session.wsClients.delete(ws);
  });
});

// Tolerant keepalive ping (25s interval, terminates ONLY after 4 missed pongs = 100s!)
// Prevents DAW plugin WKWebView/WebView2 throttling from disconnecting the host broadcaster!
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.missedPongs = (ws.missedPongs || 0) + 1;
      if (ws.missedPongs >= 4) {
        try { ws.terminate(); } catch (_) {}
        continue;
      }
    } else {
      ws.missedPongs = 0;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 25000);

// Live MP3 Stream Endpoint with Session Isolation (HTTP Fallback)
app.get('/stream', (req, res) => {
  const sessionId = req.query.session || 'default';
  const session = resolveListenerSession(sessionId);

  if (!session || session.expired) {
    res.writeHead(410, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'This session has expired, please ask the host for a new link' }));
  }

  if (res.socket) {
    res.socket.setNoDelay(true);
  }

  const requestedQuality = req.query.bitrate || req.query.quality || 'auto';
  const tierKey = (requestedQuality === '320k' || requestedQuality === 'hq')
    ? 'hq'
    : ((requestedQuality === '96k' || requestedQuality === 'eco') ? 'eco' : 'low');
  const tier = session.streamTiers[tierKey];

  if (!ffmpegAvailable) {
    res.writeHead(503, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0'
    });
    return res.end(JSON.stringify({ error: 'mp3_unavailable', fallback: 'ws_adpcm' }));
  }

  res.writeHead(200, {
    'Content-Type': 'audio/mpeg',
    'Transfer-Encoding': 'chunked',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Audio-Bitrate': tier.bitrate,
    'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Access-Control-Allow-Origin': '*'
  });

  const aligned = getAlignedRecentChunks(tier);
  if (aligned.length > 0) {
    for (const chunk of aligned) {
      try { res.write(chunk); } catch (_) { return; }
    }
  }

  tier.listeners.add(res);
  console.log(`[HTTP Broadcast] Listener joined Session ${session.id} [${tierKey.toUpperCase()}].`);

  req.on('close', () => {
    tier.listeners.delete(res);
    try { res.end(); } catch (_) {}
  });
});

// Live Status API
app.get('/api/status', (req, res) => {
  const sessionId = req.query.session || 'default';
  const session = resolveListenerSession(sessionId);

  if (!session || session.expired) {
    return res.json({
      status: 'expired',
      expired: true,
      message: 'This session has expired, please ask the host for a new link'
    });
  }

  const totalListeners = Array.from(session.wsClients).filter(c => !c.isBroadcaster).length
    + session.streamTiers.low.listeners.size + session.streamTiers.hq.listeners.size;
  res.json({
    status: (session.tcpSocket || hasActiveBroadcasterWs(session)) ? 'live' : 'standby',
    sessionId: session.id,
    expired: false,
    frequency: session.broadcastFrequency,
    daw: session.dawMetadata,
    listenersCount: totalListeners,
    wsListeners: session.wsClients.size,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS
  });
});

// Live DAW Session Telemetry Push Endpoint (immediately propagates TIMECODE/BPM changes to listeners)
app.all('/api/daw', express.json(), (req, res) => {
  const sessionId = req.query.session || (req.body && req.body.session) || 'default';
  const session = getOrCreateSession(sessionId);

  if (req.method === 'POST' || req.query.track || req.query.bpm || (req.body && req.body.timecode)) {
    const meta = {
      trackName: req.query.track || (req.body && (req.body.trackName || req.body.track)),
      bpm: req.query.bpm !== undefined ? req.query.bpm : (req.body && req.body.bpm),
      timeSig: req.query.timeSig || (req.body && req.body.timeSig),
      key: req.query.key || (req.body && req.body.key),
      timecode: req.query.timecode || (req.body && req.body.timecode),
      isPlaying: req.query.playing !== undefined
        ? req.query.playing === 'true'
        : (req.body && (req.body.isPlaying !== undefined ? req.body.isPlaying : req.body.playing))
    };

    let changed = false;
    if (meta.trackName !== undefined && String(meta.trackName) !== session.dawMetadata.trackName) {
      session.dawMetadata.trackName = String(meta.trackName);
      changed = true;
    }
    if (meta.bpm !== undefined) {
      const b = parseFloat(meta.bpm);
      if (!isNaN(b) && b !== session.dawMetadata.bpm) {
        session.dawMetadata.bpm = b;
        changed = true;
      }
    }
    if (meta.timeSig !== undefined && String(meta.timeSig) !== session.dawMetadata.timeSig) {
      session.dawMetadata.timeSig = String(meta.timeSig);
      changed = true;
    }
    if (meta.key !== undefined && String(meta.key) !== session.dawMetadata.key) {
      session.dawMetadata.key = String(meta.key);
      changed = true;
    }
    if (meta.timecode !== undefined && String(meta.timecode) !== session.dawMetadata.timecode) {
      session.dawMetadata.timecode = String(meta.timecode);
      changed = true;
    }
    if (meta.isPlaying !== undefined && Boolean(meta.isPlaying) !== session.dawMetadata.isPlaying) {
      session.dawMetadata.isPlaying = Boolean(meta.isPlaying);
      changed = true;
    }

    if (changed) {
      const dawBroadcast = JSON.stringify({
        type: 'daw_update',
        sessionId: session.id,
        daw: session.dawMetadata
      });
      for (const client of session.wsClients) {
        if (!client.isBroadcaster && client.readyState === 1) {
          try { client.send(dawBroadcast); } catch (_) {}
        }
      }
    }

    return res.json({ success: true, sessionId: session.id, daw: session.dawMetadata });
  }
  res.json(session.dawMetadata);
});

app.all('/api/tune', express.json(), (req, res) => {
  const sessionId = req.query.session || (req.body && req.body.session) || 'default';
  const session = getOrCreateSession(sessionId);
  const freq = req.query.freq || (req.body && req.body.freq);

  if (freq) {
    const num = parseFloat(freq);
    if (!isNaN(num) && num >= 87.5 && num <= 108.0) {
      session.broadcastFrequency = Math.round(num * 10) / 10;
    }
    return res.json({ success: true, sessionId: session.id, frequency: session.broadcastFrequency });
  }
  res.json({ frequency: session.broadcastFrequency });
});

// ---------------------------------------------------------------------------
// 3. Rock-Solid Dual-Provider Self-Verifying Tunnel Engine
// ---------------------------------------------------------------------------
function resolveViaDoh(dohIp, dohHost, pathPrefix, hostname, timeoutMs = 2500) {
  return new Promise((resolve) => {
    try {
      const req = https.get({
        hostname: dohIp,
        port: 443,
        path: `${pathPrefix}${encodeURIComponent(hostname)}&type=A`,
        servername: dohHost,
        headers: { Host: dohHost, Accept: 'application/dns-json' },
        timeout: timeoutMs
      }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            if (json && Array.isArray(json.Answer)) {
              for (const ans of json.Answer) {
                if (ans && ans.type === 1 && typeof ans.data === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(ans.data)) {
                  return resolve(ans.data);
                }
              }
            }
          } catch (_) {}
          resolve(null);
        });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(null); });
      req.on('error', () => resolve(null));
    } catch (_) {
      resolve(null);
    }
  });
}

// Resolve tunnel hostname via:
//   1. Direct UDP DNS (1.1.1.1, 8.8.8.8) — avoids negative caching
//   2. OS DNS resolver
//   3. DNS-over-HTTPS over TCP/443 (1.1.1.1/dns-query, 8.8.8.8/resolve) — bypasses ISP UDP/53 blocks!
async function resolveTunnelIpv4Direct(hostname) {
  try {
    const cfIps = await cfDnsResolver.resolve4(hostname);
    if (cfIps && cfIps.length > 0) return cfIps[0];
  } catch (_) {}
  try {
    const gIps = await googleDnsResolver.resolve4(hostname);
    if (gIps && gIps.length > 0) return gIps[0];
  } catch (_) {}
  try {
    const res = await dns.promises.lookup(hostname, { family: 4 });
    if (res && res.address) return res.address;
  } catch (_) {}
  // DoH bypasses ISPs/routers/macOS networks that block or hijack plain UDP/53 DNS
  const dohCf = await resolveViaDoh('1.1.1.1', 'cloudflare-dns.com', '/dns-query?name=', hostname, 2500);
  if (dohCf) return dohCf;
  const dohGoogle = await resolveViaDoh('8.8.8.8', 'dns.google', '/resolve?name=', hostname, 2500);
  if (dohGoogle) return dohGoogle;
  return null;
}

function httpGetJson(targetUrl, timeoutMs = 5000, directIp = null) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(targetUrl);
      const reqOpts = directIp
        ? {
            hostname: directIp,
            port: parsed.port || 443,
            path: parsed.pathname + parsed.search,
            servername: parsed.hostname,
            headers: { Host: parsed.hostname },
            timeout: timeoutMs
          }
        : {
            hostname: parsed.hostname,
            port: parsed.port || 443,
            path: parsed.pathname + parsed.search,
            family: 4,
            timeout: timeoutMs
          };
      const req = https.get(reqOpts, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            resolve({ ok: res.statusCode === 200, statusCode: res.statusCode, json });
          } catch (_) {
            resolve({ ok: false, statusCode: res.statusCode, json: null });
          }
        });
      });
      req.on('timeout', () => {
        try { req.destroy(); } catch (_) {}
        resolve({ ok: false, statusCode: 0, error: 'timeout' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, statusCode: 0, error: err.message });
      });
    } catch (e) {
      resolve({ ok: false, statusCode: 0, error: e.message });
    }
  });
}

function testWssProbe(baseHttpsUrl, timeoutMs = 5000, directIp = null) {
  return new Promise((resolve) => {
    const wsUrl = baseHttpsUrl.replace(/^https:/, 'wss:') + '/ws?role=probe';
    let settled = false;
    let probeWs = null;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { if (probeWs) probeWs.terminate(); } catch (_) {}
        resolve(false);
      }
    }, timeoutMs);

    try {
      const wsOpts = directIp
        ? {
            lookup: (_host, opts, cb) => {
              if (typeof opts === 'function') return opts(null, directIp, 4);
              if (opts && opts.all) return cb(null, [{ address: directIp, family: 4 }]);
              return cb(null, directIp, 4);
            }
          }
        : { family: 4 };
      probeWs = new WebSocket(wsUrl, wsOpts);
      probeWs.on('message', (msg) => {
        try {
          const parsed = JSON.parse(msg.toString());
          if (parsed && parsed.probe) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              try { probeWs.close(); } catch (_) {}
              resolve(true);
            }
          }
        } catch (_) {}
      });
      probeWs.on('open', () => {
        // Fallback pass if open succeeds cleanly even before probe frame
        setTimeout(() => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { probeWs.close(); } catch (_) {}
            resolve(true);
          }
        }, 600);
      });
      probeWs.on('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      });
    } catch (_) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(false);
      }
    }
  });
}

async function verifyAndActivateRoute(routeKey, candidateUrl, gen, initialDelayMs) {
  const route = tunnelRoutes[routeKey];
  if (!route) return;

  route.url = candidateUrl;
  route.verified = false;
  route.resolvedIp = null;
  route.status = 'verifying';
  route.failCount = 0;

  if (initialDelayMs > 0) {
    await new Promise(r => setTimeout(r, initialDelayMs));
  }

  const host = new URL(candidateUrl).hostname;
  let lastStage = 'dns';
  let lastHealth = null;

  const maxAttempts = routeKey === 'cloudflare' ? 45 : 28;
  const cfAnycastFallbackIps = ['104.16.230.132', '104.16.231.132'];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (isShuttingDown || route.gen !== gen) return;

    let directIp = await resolveTunnelIpv4Direct(host);
    if (!directIp && routeKey === 'cloudflare' && attempt >= 4) {
      // Probe Cloudflare's trycloudflare.com Anycast edge directly using SNI when DNS lags or is blocked
      directIp = cfAnycastFallbackIps[attempt % cfAnycastFallbackIps.length];
    }
    if (!directIp) {
      lastStage = 'dns_wait';
      await new Promise(r => setTimeout(r, 600));
      continue;
    }

    const health = await httpGetJson(`${candidateUrl}/health`, 3500, directIp);
    lastHealth = health;
    if (health.ok && health.json && health.json.app === 'SUN LO') {
      const wsOk = await testWssProbe(candidateUrl, 3500, directIp);
      if (isShuttingDown || route.gen !== gen) return;
      if (wsOk) {
        route.verified = true;
        route.resolvedIp = directIp;
        route.status = 'verified';
        route.lastError = '';
        route.failCount = 0;
        console.log(`\n[Tunnel VERIFIED] ${route.name} passed DNS/DoH + HTTPS + WSS check (${directIp}): ${candidateUrl}`);
        recomputeActiveTunnels();
        return;
      }
      lastStage = 'wss_probe_failed';
    } else {
      lastStage = `https_${health.statusCode || health.error || 'err'}`;
    }
    await new Promise(r => setTimeout(r, routeKey === 'cloudflare' ? 750 : 450));
  }

  if (route.gen === gen && !isShuttingDown) {
    console.warn(`[Tunnel Verify Failed] ${route.name} stage=${lastStage} (${candidateUrl}). Restarting route...`);
    route.verified = false;
    route.resolvedIp = null;
    route.lastError = lastStage;
    route.status = 'error';
    recomputeActiveTunnels();
    if (routeKey === 'cloudflare') {
      route.protocol = (route.protocol === 'http2') ? 'auto' : 'http2';
      killAndRestartRoute('cloudflare', 1200);
    }
  }
}

function getTunnelStatusSummary() {
  if (relayEnabled) return 'verified';
  if (configuredPublicUrl) return 'verified';
  const s = tunnelRoutes.cloudflare.status;
  if (s === 'verifying' || s === 'starting' || s === 'initializing') {
    return 'connecting';
  }
  return 'error';
}

function recomputeActiveTunnels() {
  const cfOk = tunnelRoutes.cloudflare.verified && tunnelRoutes.cloudflare.url;

  const nextPrimary = cfOk ? tunnelRoutes.cloudflare.url : '';
  const nextPrimaryProv = cfOk ? 'cloudflare' : null;
  const nextBackup = '';
  const nextBackupProv = null;

  const changed = (nextPrimary !== configuredPublicUrl) || (nextBackup !== configuredBackupUrl);
  configuredPublicUrl = nextPrimary;
  configuredBackupUrl = nextBackup;

  if (configuredPublicUrl) {
    for (const loc of tunnelLocations) {
      try {
        fs.mkdirSync(path.dirname(loc), { recursive: true });
        fs.writeFileSync(loc, configuredPublicUrl, 'utf8');
      } catch (_) {}
    }
    if (changed) {
      console.log(`\n====================================================`);
      console.log(`[SUN LO Global Link] PRIMARY VERIFIED (${nextPrimaryProv}):`);
      console.log(`  >>>  ${configuredPublicUrl}  <<<`);
      console.log(`====================================================\n`);
    }
  }

  if (changed) {
    const payload = JSON.stringify({
      type: 'public_url',
      url: configuredPublicUrl || null,
      backupUrl: configuredBackupUrl || null,
      activeProvider: nextPrimaryProv,
      backupProvider: nextBackupProv,
      tunnelStatus: getTunnelStatusSummary(),
      hasTunnel: Boolean(configuredPublicUrl)
    });
    for (const session of sessions.values()) {
      for (const ws of session.wsClients) {
        if (ws.readyState === 1) {
          try { ws.send(payload); } catch (_) {}
        }
      }
    }
  }
}

function killAndRestartRoute(routeKey, delayMs = 2000) {
  if (isShuttingDown) return;
  const route = tunnelRoutes[routeKey];
  if (!route) return;
  route.gen++;
  route.verified = false;
  route.url = null;
  if (route.restartTimer) {
    clearTimeout(route.restartTimer);
    route.restartTimer = null;
  }
  if (route.proc) {
    try { route.proc.kill('SIGTERM'); } catch (_) {}
    route.proc = null;
  }
  recomputeActiveTunnels();
  route.restartTimer = setTimeout(() => {
    route.restartTimer = null;
    if (routeKey === 'cloudflare') startCloudflareTunnel();
  }, delayMs);
}

function findCloudflaredBinary() {
  const exeName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const cacheBin = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'SUN LO', 'bin', 'cloudflared.exe')
    : path.join(os.homedir(), 'Library', 'Application Support', 'SUN LO', 'bin', 'cloudflared');

  const possiblePaths = [
    path.join(__dirname, 'bin', exeName),
    path.join(__dirname, exeName),
    path.join(__dirname, '..', exeName),
    cacheBin,
    path.join(os.homedir(), 'bin', exeName),
    'C:\\Users\\Rohit Dhanorkar\\bin\\cloudflared.exe',
    '/opt/homebrew/bin/cloudflared',
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared'
  ];

  for (const p of possiblePaths) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function startCloudflareTunnel() {
  if (isShuttingDown) return;
  const route = tunnelRoutes.cloudflare;
  const cfExe = findCloudflaredBinary();

  if (!cfExe) {
    route.status = 'unavailable';
    route.lastError = 'binary_missing';
    console.warn('[Cloudflare Tunnel] Binary not found locally. Using OpenSSH global tunnel.');
    recomputeActiveTunnels();
    return;
  }

  const gen = ++route.gen;
  const startedAtMs = Date.now();
  let sawRateLimit429 = false;
  route.status = 'starting';
  route.url = null;
  route.verified = false;

  const args = ['tunnel', '--no-autoupdate', '--edge-ip-version', '4', '--protocol', route.protocol, '--url', `http://127.0.0.1:${HTTP_PORT}`];
  console.log(`[Cloudflare Tunnel] Spawning edge tunnel (ipv4, protocol=${route.protocol})...`);

  try {
    const cf = spawn(cfExe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    route.proc = cf;

    const handleOutput = (data) => {
      if (route.gen !== gen || isShuttingDown) return;
      const msg = data.toString();
      if (msg.includes('status 429') || msg.includes('429 Too Many')) {
        sawRateLimit429 = true;
      }
      const matches = msg.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/g) || [];
      for (const foundUrl of matches) {
        // Ignore provisioning API host (api.trycloudflare.com) appearing in error logs
        if (/^https:\/\/api\.trycloudflare\.com$/i.test(foundUrl)) continue;
        if (route.url !== foundUrl) {
          console.log(`[Cloudflare Tunnel] Candidate generated: ${foundUrl} — verifying 1.1.1.1+8.8.8.8 DNS & WSS...`);
          verifyAndActivateRoute('cloudflare', foundUrl, gen, 400);
          break;
        }
      }
    };

    cf.stdout.on('data', handleOutput);
    cf.stderr.on('data', handleOutput);

    cf.on('error', (err) => {
      console.warn('[Cloudflare Tunnel Warning]', err.message);
      if (route.gen === gen) {
        route.status = 'error';
        route.lastError = (err && (err.code || err.message)) || 'spawn_error';
        route.proc = null;
        recomputeActiveTunnels();
      }
    });

    cf.on('close', (code) => {
      if (route.proc === cf) route.proc = null;
      if (route.gen !== gen || isShuttingDown) return;
      const fastFail = (Date.now() - startedAtMs) < 15000;
      const delayMs = sawRateLimit429 ? 45000 : (fastFail ? 12000 : 5000);
      if (fastFail && !sawRateLimit429) {
        route.protocol = (route.protocol === 'http2') ? 'auto' : 'http2';
      }
      console.log(`[Cloudflare Tunnel] Exited (${code})${sawRateLimit429 ? ' [429 rate-limit]' : ''}. Reconnecting in ${Math.round(delayMs / 1000)}s...`);
      route.verified = false;
      route.url = null;
      route.lastError = sawRateLimit429 ? 'rate_limit_429' : `exit_${code}`;
      route.status = 'starting';
      recomputeActiveTunnels();
      route.restartTimer = setTimeout(startCloudflareTunnel, delayMs);
    });
  } catch (err) {
    console.warn('[Cloudflare Tunnel Error]', err.message);
    route.status = 'error';
    recomputeActiveTunnels();
    route.restartTimer = setTimeout(startCloudflareTunnel, 6000);
  }
}

// Continuous tunnel liveness watchdog (fast 8s check catches dead/502 tunnels before advertising!)
setInterval(async () => {
  if (isShuttingDown) return;
  const route = tunnelRoutes.cloudflare;
  if (route && route.verified && route.url) {
    const check = await httpGetJson(`${route.url}/health`, 4000, route.resolvedIp || null);
    if (check.ok && check.json && check.json.app === 'SUN LO') {
      route.failCount = 0;
    } else {
      route.failCount++;
      console.warn(`[Tunnel Watchdog] ${route.name} probe failed (${route.failCount}/2)`);
      if (route.failCount >= 2) {
        console.warn(`[Tunnel Watchdog] ${route.name} dead — restarting!`);
        killAndRestartRoute('cloudflare', 600);
      }
    }
  }
}, 8000);

function getLocalIp() {
  try {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const iface of nets[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          return iface.address;
        }
      }
    }
  } catch (_) {}
  return '127.0.0.1';
}

app.get('/api/public-url', (req, res) => {
  const localIp = getLocalIp();
  const sessionId = req.query.session || '';
  const sessionParam = sessionId ? `?session=${encodeURIComponent(sessionId)}` : '';
  if (relayEnabled) {
    return res.json({
      publicUrl: configuredRelayUrl,
      backupUrl: null,
      hasTunnel: true,
      tunnelStatus: 'verified',
      cfStatus: 'verified',
      cfError: '',
      activeProvider: 'relay',
      localLanUrl: `http://${localIp}:${HTTP_PORT}/receiver.html${sessionParam}`,
      sessionUrl: `${configuredRelayUrl}/receiver.html${sessionParam}`,
      backupSessionUrl: null
    });
  }
  const hasTunnel = Boolean(configuredPublicUrl);
  const cleanPrimary = configuredPublicUrl ? configuredPublicUrl.replace(/\/+$/, '') : null;
  const cleanBackup = configuredBackupUrl ? configuredBackupUrl.replace(/\/+$/, '') : null;

  res.json({
    publicUrl: cleanPrimary,
    backupUrl: cleanBackup,
    hasTunnel,
    tunnelStatus: getTunnelStatusSummary(),
    cfStatus: tunnelRoutes.cloudflare.status,
    cfError: tunnelRoutes.cloudflare.lastError || '',
    activeProvider: cleanPrimary ? 'cloudflare' : null,
    localLanUrl: `http://${localIp}:${HTTP_PORT}/receiver.html${sessionParam}`,
    sessionUrl: cleanPrimary ? `${cleanPrimary}/receiver.html${sessionParam}` : null,
    backupSessionUrl: null
  });
});

app.post('/api/tunnel/switch', express.json(), (req, res) => {
  // Cloudflare Edge is the sole tunnel provider; keep endpoint alive for compatibility.
  preferredProvider = 'cloudflare';
  recomputeActiveTunnels();
  res.json({
    success: true,
    preferredProvider,
    publicUrl: configuredPublicUrl || null,
    backupUrl: null,
    tunnelStatus: getTunnelStatusSummary()
  });
});

app.post('/api/tunnel/retry', (req, res) => {
  killAndRestartRoute('cloudflare', 300);
  res.json({ success: true, tunnelStatus: 'connecting' });
});

app.get('/health', (req, res) => {
  res.json({
    status: (tcpListening && httpListening) ? 'ok' : 'degraded',
    app: 'SUN LO',
    version: SERVER_VERSION,
    tcpListening,
    tcpPort: TCP_PORT,
    httpListening,
    httpPort: HTTP_PORT,
    ffmpegAvailable,
    opusAvailable,
    tunnelStatus: getTunnelStatusSummary(),
    cfStatus: relayEnabled ? 'verified' : tunnelRoutes.cloudflare.status,
    cfError: relayEnabled ? '' : (tunnelRoutes.cloudflare.lastError || ''),
    activeProvider: relayEnabled ? 'relay' : (configuredPublicUrl ? 'cloudflare' : null),
    hasTunnel: relayEnabled || Boolean(configuredPublicUrl),
    timestamp: new Date().toISOString()
  });
});

app.get('/api/sessions', (req, res) => {
  const list = [];
  for (const s of sessions.values()) {
    list.push({
      id: s.id,
      active: s.active,
      expired: s.expired,
      tcpConnected: Boolean(s.tcpSocket),
      totalBytesIngested: s.totalBytesIngested,
      wsClients: s.wsClients.size
    });
  }
  res.json({ ok: true, count: list.length, tcpListening, sessions: list });
});

app.all('/api/shutdown', (req, res) => {
  const ip = req.socket.remoteAddress || '';
  if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
    res.json({ success: true, shuttingDown: true });
    setTimeout(shutdown, 50);
  } else {
    res.status(403).json({ error: 'Forbidden' });
  }
});

// ---------------------------------------------------------------------------
// Start Servers
// ---------------------------------------------------------------------------
httpServer.on('error', (err) => {
  httpListening = false;
  console.error('[HTTP Server Error]', err.message);
  if (err && err.code === 'EADDRINUSE' && !isShuttingDown && httpRetryCount < 20) {
    httpRetryCount++;
    setTimeout(() => {
      if (!isShuttingDown && !httpListening) {
        try { httpServer.listen(HTTP_PORT, '0.0.0.0'); } catch (_) {}
      }
    }, 250);
    return;
  }
  console.error('[FATAL] HTTP server port unavailable. Exiting cleanly.');
  shutdown();
});

tcpServer.listen(TCP_PORT, '0.0.0.0', () => {
  tcpListening = true;
  tcpRetryCount = 0;
  console.log('====================================================');
  console.log(`       SUN LO v${SERVER_VERSION} - STUDIO BROADCASTER          `);
  console.log('       Multi-Session Audio Engine (Isolated Streams)');
  console.log('====================================================');
  console.log(` [TCP Ingest]   0.0.0.0:${TCP_PORT} (s16le, ${SAMPLE_RATE} Hz, ${CHANNELS}ch)`);
});

httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
  httpListening = true;
  httpRetryCount = 0;
  console.log(` [Web Console]  http://127.0.0.1:${HTTP_PORT}/`);
  console.log(` [WebSocket]    ws://127.0.0.1:${HTTP_PORT}/ws`);
  console.log(` [Receiver UI]  http://127.0.0.1:${HTTP_PORT}/receiver.html`);
  console.log('====================================================\n');

  if (!relayEnabled) {
    startCloudflareTunnel();
  }
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function shutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log('\n[Server] Shutting down SUN LO gracefully...');
  for (const session of sessions.values()) {
    expireSession(session.id);
  }
  const route = tunnelRoutes.cloudflare;
  if (route) {
    if (route.restartTimer) {
      clearTimeout(route.restartTimer);
      route.restartTimer = null;
    }
    if (route.proc) {
      try { route.proc.kill('SIGTERM'); } catch (_) {}
      route.proc = null;
    }
  }
  try { tcpServer.close(); } catch (_) {}
  try { httpServer.close(); } catch (_) {}
  setTimeout(() => process.exit(0), 200);
}
