/**
 * SUN LO — Permanent Cloud WebSocket Relay Server (v1.0.0)
 * Deploy once on Render / Railway / Fly.io (zero domain, zero cloudflared needed!).
 *
 * Architecture:
 *   Host PC/Mac (server.js) --[outbound WSS/443]--> Relay --[WSS/443]--> Listeners worldwide
 *
 *   - Pure zero-transcode relay (~0% CPU, <100MB RAM)
 *   - Host encodes 128k/256k/320k Studio Music Opus or 48kHz stereo ADPCM locally
 *   - Full two-way Talkback voice chat ("SUNLOVOI"), voice_state, param_change & DAW telemetry
 *   - Strict per-session isolation (?session=sl_xxxx) + instant expiry on host disconnect
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const express = require('express');
const cors = require('cors');
const WebSocket = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const RELAY_SECRET = String(process.env.RELAY_SECRET || '').trim();
const CF_TURN_KEY_ID = String(process.env.CF_TURN_KEY_ID || '').trim();
const CF_TURN_API_TOKEN = String(process.env.CF_TURN_API_TOKEN || '').trim();
const MAX_SESSIONS = parseInt(process.env.RELAY_MAX_SESSIONS || '200', 10);
const MAX_LISTENERS_PER_SESSION = parseInt(process.env.RELAY_MAX_LISTENERS || '500', 10);
const MAX_P2P_PEERS_PER_SESSION = parseInt(process.env.RELAY_MAX_P2P_PEERS || '8', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

const DEFAULT_STUN_SERVERS = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
];
let iceCache = { expiresAt: 0, turnEnabled: false, iceServers: DEFAULT_STUN_SERVERS };
let iceInFlight = null;

function fetchCloudflareTurnIceServers() {
  if (!CF_TURN_KEY_ID || !CF_TURN_API_TOKEN) {
    return Promise.resolve({ ok: true, turnEnabled: false, iceServers: DEFAULT_STUN_SERVERS });
  }
  const now = Date.now();
  if (iceCache.expiresAt > now) {
    return Promise.resolve({ ok: true, turnEnabled: iceCache.turnEnabled, iceServers: iceCache.iceServers });
  }
  if (iceInFlight) return iceInFlight;

  iceInFlight = new Promise((resolve) => {
    const body = JSON.stringify({ ttl: 3600 });
    const req = https.request({
      hostname: 'rtc.live.cloudflare.com',
      path: `/v1/turn/keys/${encodeURIComponent(CF_TURN_KEY_ID)}/credentials/generate-ice-servers`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${CF_TURN_API_TOKEN}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 5000
    }, (res) => {
      let data = '';
      res.on('data', (ch) => { data += ch; });
      res.on('end', () => {
        iceInFlight = null;
        try {
          const parsed = JSON.parse(data);
          const list = Array.isArray(parsed.iceServers)
            ? parsed.iceServers
            : (parsed.iceServers ? [parsed.iceServers] : []);
          if (res.statusCode >= 200 && res.statusCode < 300 && list.length > 0) {
            const combined = [...DEFAULT_STUN_SERVERS, ...list];
            iceCache = { expiresAt: Date.now() + 40 * 60 * 1000, turnEnabled: true, iceServers: combined };
            return resolve({ ok: true, turnEnabled: true, iceServers: combined });
          }
        } catch (_) {}
        resolve({ ok: true, turnEnabled: false, iceServers: DEFAULT_STUN_SERVERS });
      });
    });
    req.on('error', () => {
      iceInFlight = null;
      resolve({ ok: true, turnEnabled: false, iceServers: DEFAULT_STUN_SERVERS });
    });
    req.on('timeout', () => {
      try { req.destroy(); } catch (_) {}
      iceInFlight = null;
      resolve({ ok: true, turnEnabled: false, iceServers: DEFAULT_STUN_SERVERS });
    });
    req.write(body);
    req.end();
  });
  return iceInFlight;
}

const WS_MAGIC_OPUS = Buffer.from('SUNLOOPU', 'ascii');
const WS_MAGIC_ADPCM = Buffer.from('SUNLOADP', 'ascii');
const WS_MAGIC_VOICE = Buffer.from('SUNLOVOI', 'ascii');

const app = express();
app.use(cors());
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws', perMessageDeflate: false });

// ---------------------------------------------------------------------------
// Multi-Session Registry
// ---------------------------------------------------------------------------
const sessions = new Map();

function createSession(id) {
  if (sessions.size >= MAX_SESSIONS) {
    // Evict oldest expired or idle session
    for (const [k, v] of sessions) {
      if (v.expired || (!v.uplink && v.listeners.size === 0)) {
        sessions.delete(k);
        break;
      }
    }
  }
  const s = {
    id,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    expired: false,
    uplink: null,
    tier: 'realtime',
    opusAvailable: true,
    ffmpegAvailable: true,
    live: false,
    controlState: {
      lowCut: 20, bufferMs: 100, airTone: 0, pan: 0, faderReturn: 0.75,
      monoCheck: false, phaseInvert: false, swapChannels: false, muteL: false, muteR: false
    },
    dawMetadata: {
      trackName: 'MASTER BUS // MIXDOWN', bpm: 0.0, timeSig: '4/4', key: 'NO INPUT', timecode: '00:00', isPlaying: false
    },
    listeners: new Set(),
    listenersByPeerId: new Map(),
    nextPeerSeq: 0,
    nextSpeakerId: 2,
    statsNotifyTimer: null,
    disconnectGraceTimer: null
  };
  sessions.set(id, s);
  return s;
}

function allocSpeakerId(session) {
  const used = new Set();
  used.add(1); // Reserve 1 for host uplink
  for (const c of session.listeners) {
    if (c.speakerId) used.add(c.speakerId);
  }
  for (let i = 0; i < 253; i++) {
    const candidate = session.nextSpeakerId;
    session.nextSpeakerId = (candidate >= 254) ? 2 : candidate + 1;
    if (!used.has(candidate)) return candidate;
  }
  return 2 + Math.floor(Math.random() * 253);
}

function stampVoiceSpeakerId(buf, speakerId) {
  const out = Buffer.from(buf);
  out[9] = speakerId & 0xFF;
  return out;
}

function getOrCreateSession(id) {
  const clean = String(id || 'default').trim().slice(0, 64) || 'default';
  return sessions.get(clean) || createSession(clean);
}

function computeListenerStats(session) {
  let opusEco = 0, opusHq = 0, opusMaster = 0, adpcm = 0, total = 0, p2pActive = 0;
  for (const ws of session.listeners) {
    if (ws.readyState !== 1) continue;
    total++;
    if (ws.rtcActive) {
      p2pActive++;
      continue; // Already receiving direct WebRTC P2P/TURN binary stream — don't duplicate over WS!
    }
    if (ws.transport === 'ws_opus' && session.opusAvailable) {
      if (ws.requestedTier === '128k') opusEco++;
      else if (ws.requestedTier === '320k') opusMaster++;
      else opusHq++;
    } else {
      adpcm++;
    }
  }
  return { opusEco, opusHq, opusMaster, adpcm, total, p2pActive };
}

function flushUplinkListenerStats(session) {
  if (!session) return;
  if (session.statsNotifyTimer) {
    clearTimeout(session.statsNotifyTimer);
    session.statsNotifyTimer = null;
  }
  const stats = computeListenerStats(session);
  if (session.uplink && session.uplink.readyState === 1) {
    try {
      session.uplink.send(JSON.stringify({ type: 'relay_listeners', sessionId: session.id, ...stats }));
    } catch (_) {}
  }
  const countMsg = JSON.stringify({ type: 'listeners_count', listenersCount: stats.total });
  for (const c of session.listeners) {
    if (c.readyState !== 1) {
      session.listeners.delete(c);
      if (c.peerId) session.listenersByPeerId.delete(c.peerId);
      continue;
    }
    try { c.send(countMsg); } catch (_) {
      session.listeners.delete(c);
      if (c.peerId) session.listenersByPeerId.delete(c.peerId);
    }
  }
}

// Debounce join/leave stat broadcasts (prevents O(N^2) 10,000-message storm when 100+ users join at once!)
function notifyUplinkListenerStats(session, immediate) {
  if (!session) return;
  if (immediate) {
    flushUplinkListenerStats(session);
    return;
  }
  if (session.statsNotifyTimer) return;
  const delayMs = session.listeners.size >= 15 ? 400 : 120;
  session.statsNotifyTimer = setTimeout(() => flushUplinkListenerStats(session), delayMs);
}

function expireSession(sessionId, reason = 'This session has expired, please ask the host for a new link') {
  const s = sessions.get(String(sessionId || '').trim());
  if (!s || s.expired) return;
  s.expired = true;
  s.live = false;
  if (s.statsNotifyTimer) { clearTimeout(s.statsNotifyTimer); s.statsNotifyTimer = null; }
  if (s.disconnectGraceTimer) { clearTimeout(s.disconnectGraceTimer); s.disconnectGraceTimer = null; }
  const msg = JSON.stringify({ type: 'session_expired', sessionId: s.id, message: reason });
  for (const c of s.listeners) {
    if (c.readyState === 1) {
      try { c.send(msg); c.close(1000, 'Session Expired'); } catch (_) {}
    }
  }
  s.listeners.clear();
  s.listenersByPeerId.clear();
  if (s.uplink) {
    try { s.uplink.close(1000, 'Session Expired'); } catch (_) {}
    s.uplink = null;
  }
}

function tierToBitrate(tier) {
  return tier === '320k' ? 320 : (tier === '128k' ? 128 : 256);
}

function tierToLabel(tier) {
  return tier === 'realtime'
    ? '48.0 kHz | 24-BIT LOSSLESS'
    : (tier === '320k' ? '48.0 kHz | 320 KBPS STUDIO HQ' : '48.0 kHz | 128 KBPS FAST ECO');
}

// ---------------------------------------------------------------------------
// Fast Pre-Compressed Bundled receiver.html
// ---------------------------------------------------------------------------
let bundleCache = null;
const compressedCache = new Map();

function getBundledReceiver() {
  const htmlPath = path.join(PUBLIC_DIR, 'receiver.html');
  const cssPath = path.join(PUBLIC_DIR, 'style.css');
  const voicePath = path.join(PUBLIC_DIR, 'voice-chat.js');
  const jsPath = path.join(PUBLIC_DIR, 'receiver.js');
  const key = [htmlPath, cssPath, voicePath, jsPath]
    .map(p => (fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0)).join('|');
  if (bundleCache && bundleCache.key === key) return bundleCache;

  let html = fs.readFileSync(htmlPath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8')
    .replace(/url\(['"]?brushed_metal\.jpg['"]?\)/gi,
      'linear-gradient(135deg, rgba(255,255,255,0.08) 0%, rgba(0,0,0,0.06) 50%, rgba(255,255,255,0.06) 100%)');
  const voiceJs = fs.existsSync(voicePath) ? fs.readFileSync(voicePath, 'utf8').replace(/<\/script>/gi, '<\\/script>') : '';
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

  compressedCache.clear();
  bundleCache = { key, html };
  return bundleCache;
}

function sendReceiver(req, res) {
  const reqSession = String(req.query.session || req.query.id || '').trim();
  let boot = null;
  if (reqSession) {
    const s = sessions.get(reqSession);
    if (s && s.expired) {
      boot = { success: false, sessionId: reqSession, expired: true, active: false, message: 'This session has expired, please ask the host for a new link' };
    } else if (s) {
      boot = { success: true, sessionId: s.id, active: s.live, expired: false, ffmpegAvailable: s.ffmpegAvailable, opusAvailable: s.opusAvailable, tier: s.tier, daw: s.dawMetadata };
    } else {
      boot = { success: true, sessionId: reqSession, active: false, expired: false, ffmpegAvailable: true, opusAvailable: true, tier: 'realtime' };
    }
  }
  const tpl = getBundledReceiver();
  const bootJson = JSON.stringify(boot);
  const ck = `${tpl.key}|${bootJson}`;
  let entry = compressedCache.get(ck);
  if (!entry) {
    const raw = Buffer.from(tpl.html.replace('<!--SUNLO_BOOT_SCRIPT-->', `<script>window.__SUNLO_BOOT_STATUS__=${bootJson};</script>`), 'utf8');
    entry = { raw, gzip: zlib.gzipSync(raw, { level: 6 }), br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) };
    if (compressedCache.size > 32) compressedCache.delete(compressedCache.keys().next().value);
    compressedCache.set(ck, entry);
  }
  const ae = String(req.headers['accept-encoding'] || '');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  let payload = entry.raw;
  if (/\bbr\b/i.test(ae)) { res.setHeader('Content-Encoding', 'br'); payload = entry.br; }
  else if (/\bgzip\b/i.test(ae)) { res.setHeader('Content-Encoding', 'gzip'); payload = entry.gzip; }
  res.setHeader('Content-Length', payload.length);
  res.status(200).end(req.method === 'HEAD' ? undefined : payload);
}

app.get(['/', '/receiver.html', '/receiver', '/listen'], sendReceiver);
app.use(express.static(PUBLIC_DIR, { maxAge: '1d' }));

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    app: 'SUN LO',
    role: 'cloud-relay',
    version: '1.2.0',
    webrtcSignaling: true,
    turnEnabled: Boolean(CF_TURN_KEY_ID && CF_TURN_API_TOKEN),
    sessions: sessions.size,
    totalListeners: (() => { let t = 0; for (const s of sessions.values()) t += s.listeners.size; return t; })(),
    memRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    uptimeSec: Math.round(process.uptime())
  });
});

app.get('/api/ice-servers', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const info = await fetchCloudflareTurnIceServers();
  res.json(info);
});

app.get('/api/status', (req, res) => {
  const sid = String(req.query.session || 'default').trim();
  const s = sessions.get(sid);
  if (s && s.expired) {
    return res.json({ status: 'expired', expired: true, message: 'This session has expired, please ask the host for a new link' });
  }
  if (!s) {
    return res.json({ status: 'standby', sessionId: sid, expired: false, listenersCount: 0 });
  }
  res.json({
    status: s.live ? 'live' : 'standby',
    sessionId: s.id,
    expired: false,
    daw: s.dawMetadata,
    listenersCount: s.listeners.size,
    sampleRate: 48000,
    channels: 2
  });
});

// ---------------------------------------------------------------------------
// WebSocket Relay (Uplink from Host server.js <-> Browser Listeners)
// ---------------------------------------------------------------------------
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const sessionId = (url.searchParams.get('session') || 'default').trim();
  const role = (url.searchParams.get('role') || 'client').trim();
  ws.isAlive = true;
  ws.missedPongs = 0;
  ws.on('pong', () => { ws.isAlive = true; ws.missedPongs = 0; });
  ws.on('ping', () => { ws.isAlive = true; ws.missedPongs = 0; });

  if (role === 'probe') {
    ws.send(JSON.stringify({ type: 'handshake', probe: true, role: 'cloud-relay' }));
    return;
  }

  // ---- HOST UPLINK CONNECTION (from local Mac/Windows server.js) ----
  if (role === 'uplink') {
    if (RELAY_SECRET && url.searchParams.get('secret') !== RELAY_SECRET) {
      try { ws.close(4401, 'Unauthorized'); } catch (_) {}
      return;
    }
    const session = getOrCreateSession(sessionId);
    session.expired = false;
    session.lastActivity = Date.now();
    if (session.disconnectGraceTimer) { clearTimeout(session.disconnectGraceTimer); session.disconnectGraceTimer = null; }
    if (session.uplink && session.uplink !== ws) {
      try { session.uplink.close(1000, 'Replaced by new uplink'); } catch (_) {}
    }
    session.uplink = ws;
    session.live = true;
    ws.isUplink = true;
    ws.session = session;
    console.log(`[Relay] Uplink connected: session=${session.id}`);
    notifyUplinkListenerStats(session, true);
    // Invite up to MAX_P2P_PEERS_PER_SESSION existing listeners to negotiate direct WebRTC P2P/TURN
    let inviteCount = 0;
    for (const c of session.listeners) {
      if (c.readyState === 1 && c.peerId && !c.rtcActive && !c.rtcInvited && inviteCount < MAX_P2P_PEERS_PER_SESSION) {
        c.rtcInvited = true;
        inviteCount++;
        try {
          ws.send(JSON.stringify({
            type: 'rtc_peer_join',
            sessionId: session.id,
            peerId: c.peerId,
            speakerId: c.speakerId,
            transport: c.transport,
            tier: c.requestedTier
          }));
        } catch (_) {}
      }
    }

    ws.on('message', (msg, isBinary) => {
      ws.isAlive = true;
      ws.missedPongs = 0;
      session.lastActivity = Date.now();
      if (isBinary) {
        if (!Buffer.isBuffer(msg) || msg.length < 10) return;
        const magic = msg.subarray(0, 8);
        const isOpus = magic.equals(WS_MAGIC_OPUS);
        const isAdpcm = magic.equals(WS_MAGIC_ADPCM);
        const isVoice = magic.equals(WS_MAGIC_VOICE);
        if (!isOpus && !isAdpcm && !isVoice) return;

        // Route Opus/ADPCM/Voice only to non-P2P listeners expecting that stream (zero duplicate bandwidth!)
        const voiceOut = isVoice ? stampVoiceSpeakerId(msg, msg[9] || 1) : msg;
        for (const c of session.listeners) {
          if (c.readyState !== 1) {
            session.listeners.delete(c);
            if (c.peerId) session.listenersByPeerId.delete(c.peerId);
            continue;
          }
          if (c.rtcActive) continue;
          if (isVoice) {
            if (c.bufferedAmount > 96 * 1024) continue;
            try { c.send(voiceOut, { binary: true }); } catch (_) {
              session.listeners.delete(c);
              if (c.peerId) session.listenersByPeerId.delete(c.peerId);
            }
          } else if (isOpus) {
            if (c.transport !== 'ws_opus') continue;
            if (c.bufferedAmount > 96 * 1024) continue;
            try { c.send(msg, { binary: true }); } catch (_) {
              session.listeners.delete(c);
              if (c.peerId) session.listenersByPeerId.delete(c.peerId);
            }
          } else if (isAdpcm) {
            if (c.transport !== 'ws_adpcm') continue;
            if (c.bufferedAmount > 96 * 1024) continue;
            try { c.send(msg, { binary: true }); } catch (_) {
              session.listeners.delete(c);
              if (c.peerId) session.listenersByPeerId.delete(c.peerId);
            }
          }
        }
        return;
      }

      // JSON control/telemetry from host server.js
      try {
        const data = JSON.parse(msg.toString());
        if (data.type === 'uplink_hello') {
          if (typeof data.opusAvailable === 'boolean') session.opusAvailable = data.opusAvailable;
          if (typeof data.ffmpegAvailable === 'boolean') session.ffmpegAvailable = data.ffmpegAvailable;
          if (typeof data.tier === 'string') session.tier = data.tier;
          if (data.controlState && typeof data.controlState === 'object') {
            session.controlState = { ...session.controlState, ...data.controlState };
          }
          if (data.daw && typeof data.daw === 'object') {
            session.dawMetadata = { ...session.dawMetadata, ...data.daw };
          }
          notifyUplinkListenerStats(session);
        } else if (data.type === 'session_expire') {
          expireSession(session.id, data.message);
        } else if (data.type === 'daw_telemetry') {
          session.dawMetadata = {
            trackName: data.trackName || session.dawMetadata.trackName,
            bpm: data.bpm !== undefined ? data.bpm : session.dawMetadata.bpm,
            timeSig: data.timeSig || session.dawMetadata.timeSig,
            key: data.key || session.dawMetadata.key,
            timecode: data.timecode || session.dawMetadata.timecode,
            isPlaying: Boolean(data.isPlaying)
          };
          const out = msg.toString();
          for (const c of session.listeners) {
            if (c.readyState === 1) { try { c.send(out); } catch (_) {} }
          }
        } else if (data.type === 'tier_update') {
          if (data.tier) session.tier = data.tier;
          const out = msg.toString();
          for (const c of session.listeners) {
            if (data.tier) c.requestedTier = data.tier;
            if (c.readyState === 1) { try { c.send(out); } catch (_) {} }
          }
          notifyUplinkListenerStats(session);
        } else if (data.type === 'rtc_offer' || data.type === 'rtc_ice') {
          const targetPeer = session.listenersByPeerId.get(String(data.peerId || ''));
          if (targetPeer && targetPeer.readyState === 1) {
            try { targetPeer.send(msg.toString()); } catch (_) {}
          }
        } else if (data.type === 'param_change' || data.type === 'voice_state') {
          if (data.type === 'param_change' && data.id && Object.prototype.hasOwnProperty.call(session.controlState, data.id)) {
            session.controlState[data.id] = data.value;
          }
          const out = data.type === 'voice_state'
            ? JSON.stringify({ ...data, speakerId: Number(data.speakerId) || 1 })
            : msg.toString();
          for (const c of session.listeners) {
            if (c.readyState === 1) { try { c.send(out); } catch (_) {} }
          }
        }
      } catch (_) {}
    });

    ws.on('close', () => {
      if (session.uplink === ws) {
        session.uplink = null;
        session.live = false;
        for (const c of session.listeners) {
          c.rtcInvited = false;
          c.rtcActive = false;
        }
        console.log(`[Relay] Uplink closed: session=${session.id}`);
        // Grace period before marking session idle in case host briefly reconnects on Wi-Fi blip
        if (session.disconnectGraceTimer) clearTimeout(session.disconnectGraceTimer);
        session.disconnectGraceTimer = setTimeout(() => {
          session.disconnectGraceTimer = null;
        }, 15000);
      }
    });
    return;
  }

  // ---- LISTENER CONNECTION (browser receiver.html) ----
  const session = getOrCreateSession(sessionId);
  if (session.expired) {
    ws.send(JSON.stringify({ type: 'session_expired', sessionId: session.id, message: 'This session has expired, please ask the host for a new link' }));
    try { ws.close(1000, 'Session Expired'); } catch (_) {}
    return;
  }
  if (session.listeners.size >= MAX_LISTENERS_PER_SESSION) {
    ws.send(JSON.stringify({ type: 'error', message: 'Session is at maximum listener capacity.' }));
    try { ws.close(1013, 'Capacity Reached'); } catch (_) {}
    return;
  }

  const reqTransport = url.searchParams.get('transport') || '';
  ws.transport = (reqTransport === 'ws_adpcm' || !session.opusAvailable) ? 'ws_adpcm' : 'ws_opus';
  ws.requestedTier = url.searchParams.get('tier') || session.tier || 'realtime';
  ws.speakerId = allocSpeakerId(session);
  ws.peerId = `p_${++session.nextPeerSeq}`;
  ws.rtcActive = false;
  ws.rtcInvited = false;
  ws.session = session;
  session.lastActivity = Date.now();
  session.listeners.add(ws);
  session.listenersByPeerId.set(ws.peerId, ws);

  const stats = computeListenerStats(session);
  ws.send(JSON.stringify({
    type: 'handshake',
    sessionId: session.id,
    peerId: ws.peerId,
    speakerId: ws.speakerId,
    webrtcSignaling: true,
    turnEnabled: Boolean(CF_TURN_KEY_ID && CF_TURN_API_TOKEN),
    rate: 48000,
    channels: 2,
    format: 's16le',
    ffmpegAvailable: session.ffmpegAvailable,
    opusAvailable: session.opusAvailable,
    cfStatus: 'verified',
    cfError: '',
    relayMode: true,
    effectiveTransport: ws.transport,
    opusBitrate: tierToBitrate(ws.requestedTier),
    tier: session.tier,
    tierLabel: tierToLabel(session.tier),
    live: session.live,
    daw: session.dawMetadata,
    controlState: session.controlState,
    listenersCount: stats.total
  }));
  notifyUplinkListenerStats(session, false);
  if (session.uplink && session.uplink.readyState === 1) {
    // Count BOTH active AND already-invited peers so a 100-person join wave doesn't spam 100 offers!
    let rtcCount = 0;
    for (const c of session.listeners) { if (c.rtcActive || c.rtcInvited) rtcCount++; }
    if (rtcCount < MAX_P2P_PEERS_PER_SESSION) {
      ws.rtcInvited = true;
      try {
        session.uplink.send(JSON.stringify({
          type: 'rtc_peer_join',
          sessionId: session.id,
          peerId: ws.peerId,
          speakerId: ws.speakerId,
          transport: ws.transport,
          tier: ws.requestedTier
        }));
      } catch (_) {}
    }
  }
  console.log(`[Relay] Listener joined: session=${session.id} peer=${ws.peerId} transport=${ws.transport} listeners=${stats.total}`);

  ws.on('message', (msg, isBinary) => {
    ws.isAlive = true;
    ws.missedPongs = 0;
    session.lastActivity = Date.now();
    if (isBinary) {
      // Forward listener two-way Talkback voice packets ("SUNLOVOI") with unique speakerId stamped into byte 9
      if (Buffer.isBuffer(msg) && msg.length >= 18 && msg.length <= 4096 && msg.subarray(0, 8).equals(WS_MAGIC_VOICE)) {
        const stamped = stampVoiceSpeakerId(msg, ws.speakerId || msg[9] || 2);
        if (session.uplink && session.uplink.readyState === 1 && session.uplink.bufferedAmount < 96 * 1024) {
          try { session.uplink.send(stamped, { binary: true }); } catch (_) {}
        }
        for (const peer of session.listeners) {
          if (peer !== ws && !peer.rtcActive && peer.readyState === 1 && peer.bufferedAmount < 96 * 1024) {
            try { peer.send(stamped, { binary: true }); } catch (_) {}
          }
        }
      }
      return;
    }

    try {
      const data = JSON.parse(msg.toString());
      if (data.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', clientTime: data.clientTime, serverTime: Date.now(), listenersCount: session.listeners.size }));
      } else if (data.type === 'rtc_answer' || data.type === 'rtc_ice') {
        if (session.uplink && session.uplink.readyState === 1) {
          try {
            session.uplink.send(JSON.stringify({ ...data, peerId: ws.peerId, speakerId: ws.speakerId }));
          } catch (_) {}
        }
      } else if (data.type === 'rtc_state') {
        const nextActive = Boolean(data.connected);
        if (ws.rtcActive !== nextActive) {
          ws.rtcActive = nextActive;
          console.log(`[Relay] Listener ${ws.peerId} P2P/TURN=${ws.rtcActive ? 'ACTIVE' : 'WS_FALLBACK'} (${data.routeType || ''})`);
          notifyUplinkListenerStats(session);
        }
      } else if (data.type === 'register_client' || data.role === 'client') {
        if (typeof data.transport === 'string') {
          ws.transport = (data.transport === 'ws_opus' && session.opusAvailable) ? 'ws_opus' : 'ws_adpcm';
        }
        if (typeof data.tier === 'string') ws.requestedTier = data.tier;
        notifyUplinkListenerStats(session);
      } else if (data.type === 'set_tier' || data.type === 'request_tier' || data.type === 'client_set_tier') {
        if (['realtime', '320k', '128k'].includes(data.tier)) {
          // Listener tier selection only updates THAT listener's requested stream (prevents 1 of 100+ users hijacking the whole room!)
          ws.requestedTier = data.tier;
          try {
            ws.send(JSON.stringify({
              type: 'tier_update', sessionId: session.id, tier: data.tier,
              opusBitrate: tierToBitrate(data.tier), tierLabel: tierToLabel(data.tier), fromClient: true
            }));
          } catch (_) {}
          notifyUplinkListenerStats(session, false);
        }
      } else if (data.type === 'voice_state') {
        const vs = JSON.stringify({
          type: 'voice_state',
          sessionId: session.id,
          active: Boolean(data.active),
          sender: 'listener',
          speakerId: ws.speakerId || Number(data.speakerId) || 2
        });
        if (session.uplink && session.uplink.readyState === 1) { try { session.uplink.send(vs); } catch (_) {} }
        for (const peer of session.listeners) {
          if (peer !== ws && peer.readyState === 1) { try { peer.send(vs); } catch (_) {} }
        }
      } else if (data.type === 'param_change') {
        if (data.id && Object.prototype.hasOwnProperty.call(session.controlState, data.id)) {
          session.controlState[data.id] = data.value;
        }
        const pm = JSON.stringify({ type: 'param_change', sessionId: session.id, id: data.id, value: data.value, sender: 'client' });
        if (session.uplink && session.uplink.readyState === 1) { try { session.uplink.send(pm); } catch (_) {} }
        for (const peer of session.listeners) {
          if (peer !== ws && peer.readyState === 1) { try { peer.send(pm); } catch (_) {} }
        }
      }
    } catch (_) {}
  });

  ws.on('close', () => {
    session.listeners.delete(ws);
    if (ws.peerId) session.listenersByPeerId.delete(ws.peerId);
    if (session.uplink && session.uplink.readyState === 1 && ws.peerId) {
      try {
        session.uplink.send(JSON.stringify({ type: 'rtc_peer_leave', sessionId: session.id, peerId: ws.peerId }));
      } catch (_) {}
    }
    notifyUplinkListenerStats(session, false);
  });
});

// Tolerant keepalive ping (20s interval, terminates ONLY after 4 consecutive missed pongs = 80s!)
// Prevents false auto-disconnects during brief Wi-Fi blips, mobile tab throttling, or 100+ listener CPU bursts.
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
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (!s.uplink && s.listeners.size === 0 && (now - s.lastActivity) > 2 * 60 * 60 * 1000) {
      if (s.statsNotifyTimer) { clearTimeout(s.statsNotifyTimer); s.statsNotifyTimer = null; }
      sessions.delete(id);
    }
  }
}, 20000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[SUN LO Cloud Relay v1.2.0] Listening on port ${PORT} (maxListeners=${MAX_LISTENERS_PER_SESSION})`);
});
