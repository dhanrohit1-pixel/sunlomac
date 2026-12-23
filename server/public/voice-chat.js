// ============================================================================
//   SUN LO — Shared Two-Way Studio Talkback / Voice Chat Engine (v3.1.1)
//   - Dedicated low-latency 16 kHz mono IMA ADPCM ("SUNLOVOI", ~67 kbps)
//   - Discord-like voice DSP: Noise Cancellation (native NS + 85Hz HPF +
//     3.6kHz presence + broadcast compressor) & Smart Adaptive Noise Gate
//   - Selectable mic input with auto permission-unlock & hot-plug refresh
//   - Per-side Voice Output Volume (0%–200% clean boosted limiter) + Mute RX
//   - Latch (toggle) & Hold (push-to-talk) modes + Music Auto-Ducking
// ============================================================================
(function () {
  'use strict';

  const VOICE_RATE = 16000;
  const VOICE_FRAME_SAMPLES = 640; // 40 ms @ 16 kHz (25 pkt/s, 337 B/pkt = ~67 kbps)
  const STORAGE_KEY_INPUT = 'sunlo_voice_input_id';
  const STORAGE_KEY_MODE = 'sunlo_voice_mode';
  const STORAGE_KEY_NC = 'sunlo_voice_nc';
  const STORAGE_KEY_GATE = 'sunlo_voice_gate';
  const STORAGE_KEY_VOL = 'sunlo_voice_rx_vol';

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

  const CAPTURE_WORKLET_CODE = `
    class SunLoVoiceCaptureWorklet extends AudioWorkletProcessor {
      constructor(options) {
        super();
        const opts = (options && options.processorOptions) || {};
        const inRate = (typeof sampleRate === 'number' && sampleRate > 0) ? sampleRate : (Number(opts.inputRate) || 48000);
        this.targetRate = 16000;
        this.ratio = inRate / this.targetRate;
        this.pos = 0.0;
        this.prev = 0.0;
        this.out = new Float32Array(640);
        this.outIdx = 0;
      }
      process(inputs) {
        const input = inputs[0];
        if (!input || !input[0]) return true;
        const ch = input[0];
        const len = ch.length;
        if (len <= 0) return true;
        // Exact fractional-phase linear interpolation resampler (zero pitch drift at any sample rate: 16k/22.05k/24k/44.1k/48k/88.2k/96k)
        while (this.pos < len) {
          const i0 = Math.floor(this.pos);
          const i1 = i0 + 1;
          if (i1 >= len) break;
          const frac = this.pos - i0;
          const s0 = i0 < 0 ? this.prev : ch[i0];
          const s1 = i1 < 0 ? this.prev : ch[i1];
          this.out[this.outIdx++] = s0 + (s1 - s0) * frac;
          if (this.outIdx >= 640) {
            const copy = this.out.slice(0);
            this.port.postMessage(copy.buffer, [copy.buffer]);
            this.outIdx = 0;
          }
          this.pos += this.ratio;
        }
        this.pos -= len;
        this.prev = ch[len - 1];
        return true;
      }
    }
    registerProcessor('sunlo-voice-capture', SunLoVoiceCaptureWorklet);
  `;

  const PLAYBACK_WORKLET_CODE = `
    class SunLoVoicePlaybackWorklet extends AudioWorkletProcessor {
      constructor() {
        super();
        this.cap = 16384; // ~1.0s @ 16 kHz
        this.ring = new Float32Array(this.cap);
        this.readIdx = 0;
        this.writeIdx = 0;
        this.avail = 0;
        this.phase = 0;
        this.inputRate = 16000.0;
        this.stepRatio = this.inputRate / sampleRate;
        this.playing = false;
        this.fadeGain = 0;
        this.lastOut = 0;
        this.port.onmessage = (e) => {
          const d = e.data;
          if (!d) return;
          if (d.type === 'reset') {
            this.readIdx = 0; this.writeIdx = 0; this.avail = 0;
            this.phase = 0; this.playing = false; this.fadeGain = 0; this.lastOut = 0;
            return;
          }
          let buf = null;
          if (d instanceof ArrayBuffer) {
            buf = d;
          } else if (d.type === 'audio' && d.pcm instanceof ArrayBuffer) {
            buf = d.pcm;
            const pktRate = Number(d.sampleRate);
            if (pktRate >= 8000 && pktRate <= 192000 && pktRate !== this.inputRate) {
              this.inputRate = pktRate;
              this.stepRatio = pktRate / sampleRate;
            }
          }
          if (buf) {
            const pcm = new Int16Array(buf);
            const n = pcm.length;
            if (n <= 0) return;
            // Tight anti-lag cap (~360ms max @ 16kHz) so voice stays instantaneous
            const maxAllowed = 5760;
            if (this.avail + n > this.cap - 128 || this.avail > maxAllowed) {
              const drop = Math.max(0, (this.avail + n) - 1600);
              if (drop < this.avail) {
                this.readIdx = (this.readIdx + drop) % this.cap;
                this.avail -= drop;
              } else {
                this.readIdx = this.writeIdx;
                this.avail = 0;
              }
              this.phase = 0;
            }
            for (let i = 0; i < n; i++) {
              this.ring[this.writeIdx] = pcm[i] / 32768.0;
              this.writeIdx = (this.writeIdx + 1) % this.cap;
            }
            this.avail += n;
          }
        };
      }
      process(_inputs, outputs) {
        const out = outputs[0];
        if (!out || out.length === 0) return true;
        const L = out[0];
        const R = out.length > 1 ? out[1] : null;
        if (!this.playing) {
          if (this.avail >= 960) { // 60ms prefill @ 16kHz
            this.playing = true;
            this.fadeGain = 0;
          } else {
            for (let i = 0; i < L.length; i++) {
              this.lastOut *= 0.90;
              L[i] = this.lastOut;
              if (R) R[i] = this.lastOut;
            }
            return true;
          }
        }
        const ratio = this.stepRatio;
        for (let i = 0; i < L.length; i++) {
          if (this.avail <= 2) {
            this.playing = false;
            this.fadeGain = 0;
            for (let j = i; j < L.length; j++) {
              this.lastOut *= 0.88;
              L[j] = this.lastOut;
              if (R) R[j] = this.lastOut;
            }
            return true;
          }
          const i0 = this.readIdx;
          const i1 = (i0 + 1) % this.cap;
          let s = this.ring[i0] + (this.ring[i1] - this.ring[i0]) * this.phase;
          if (this.fadeGain < 1.0) {
            this.fadeGain = Math.min(1.0, this.fadeGain + 0.008);
            s *= this.fadeGain;
          }
          this.lastOut = s;
          L[i] = s;
          if (R) R[i] = s;
          this.phase += ratio;
          const adv = Math.floor(this.phase);
          if (adv > 0) {
            const step = Math.min(adv, this.avail);
            this.readIdx = (this.readIdx + step) % this.cap;
            this.avail -= step;
            this.phase -= adv;
          }
        }
        return true;
      }
    }
    registerProcessor('sunlo-voice-playback', SunLoVoicePlaybackWorklet);
  `;

  function encodeVoicePacket(floatSamples, encState, roleByte) {
    const n = floatSamples.length;
    const out = new Uint8Array(17 + Math.ceil(n / 2));
    out[0] = 0x53; out[1] = 0x55; out[2] = 0x4E; out[3] = 0x4C;
    out[4] = 0x4F; out[5] = 0x56; out[6] = 0x4F; out[7] = 0x49;
    out[8] = roleByte;
    out[9] = 0;
    const view = new DataView(out.buffer);
    view.setUint16(10, VOICE_RATE / 100, true);
    view.setUint16(12, n, true);
    view.setInt16(14, encState.pred, true);
    view.setUint8(16, encState.idx);

    let pred = encState.pred;
    let idx = encState.idx;
    let off = 17;
    let sumSq = 0;

    const encOne = (f) => {
      const clamped = f > 1 ? 1 : (f < -1 ? -1 : f);
      sumSq += clamped * clamped;
      const sample = (clamped * 32767) | 0;
      const step = IMA_STEP_TABLE[idx];
      let diff = sample - pred;
      let nibble = 0;
      if (diff < 0) { nibble = 8; diff = -diff; }
      let delta = step >> 3;
      if (diff >= step) { nibble |= 4; diff -= step; delta += step; }
      if (diff >= (step >> 1)) { nibble |= 2; diff -= (step >> 1); delta += (step >> 1); }
      if (diff >= (step >> 2)) { nibble |= 1; delta += (step >> 2); }
      pred = (nibble & 8) ? (pred - delta) : (pred + delta);
      if (pred > 32767) pred = 32767;
      else if (pred < -32768) pred = -32768;
      idx += IMA_INDEX_TABLE[nibble];
      if (idx < 0) idx = 0;
      else if (idx > 88) idx = 88;
      return nibble;
    };

    for (let i = 0; i < n; i += 2) {
      const n0 = encOne(floatSamples[i]);
      const n1 = (i + 1 < n) ? encOne(floatSamples[i + 1]) : 0;
      out[off++] = (n1 << 4) | n0;
    }

    encState.pred = pred;
    encState.idx = idx;
    return { packet: out, rms: Math.sqrt(sumSq / Math.max(1, n)) };
  }

  function decodeVoicePacket(bytes) {
    if (!bytes || bytes.length < 18) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const senderRole = bytes[8];
    const sampleRate = view.getUint16(10, true) * 100;
    const frameCount = view.getUint16(12, true);
    if (frameCount <= 0 || frameCount > 4096 || sampleRate < 8000) return null;

    let pred = view.getInt16(14, true);
    let idx = view.getUint8(16);
    if (idx > 88) idx = 88;

    const pcm = new Int16Array(frameCount);
    let off = 17;
    let i = 0;
    const decOne = (nibble) => {
      const step = IMA_STEP_TABLE[idx];
      let diff = step >> 3;
      if (nibble & 4) diff += step;
      if (nibble & 2) diff += (step >> 1);
      if (nibble & 1) diff += (step >> 2);
      pred = (nibble & 8) ? (pred - diff) : (pred + diff);
      if (pred > 32767) pred = 32767;
      else if (pred < -32768) pred = -32768;
      idx += IMA_INDEX_TABLE[nibble];
      if (idx < 0) idx = 0;
      else if (idx > 88) idx = 88;
      return pred;
    };

    while (i < frameCount && off < bytes.length) {
      const packed = bytes[off++];
      pcm[i++] = decOne(packed & 0x0F);
      if (i < frameCount) pcm[i++] = decOne((packed >> 4) & 0x0F);
    }
    return { pcm, sampleRate, senderRole };
  }

  function isVoicePacket(bytes) {
    return bytes && bytes.length >= 18 &&
      bytes[0] === 0x53 && bytes[1] === 0x55 && bytes[2] === 0x4E && bytes[3] === 0x4C &&
      bytes[4] === 0x4F && bytes[5] === 0x56 && bytes[6] === 0x4F && bytes[7] === 0x49;
  }

  function create(opts) {
    const role = opts.role === 'host' ? 'host' : 'listener';
    const roleByte = role === 'host' ? 1 : 2;
    const getWs = opts.getWs || (() => null);
    const getAudioCtx = opts.getAudioContext || (() => null);
    const onDuck = opts.onDuck || (() => {});

    const btnTalk = document.getElementById('btnVoiceTalk');
    const talkBtnText = document.getElementById('voiceTalkText');
    const statusPill = document.getElementById('voiceStatusPill');
    const inputSelect = document.getElementById('voiceInputSelect');
    const btnRefresh = document.getElementById('btnRefreshVoiceInputs');
    const btnMode = document.getElementById('btnVoiceMode');
    const btnNc = document.getElementById('btnVoiceNc');
    const btnGate = document.getElementById('btnVoiceGate');
    const btnMuteRx = document.getElementById('btnVoiceMuteRx');
    const volSlider = document.getElementById('voiceVolumeSlider');
    const volVal = document.getElementById('voiceVolumeVal');
    const levelFill = document.getElementById('voiceLevelFill');

    let isTalking = false;
    let isRxMuted = false;
    let pttMode = false;
    let ncEnabled = true;      // Noise Cancellation (native NS + 85Hz HPF + presence + compressor)
    let gateEnabled = true;    // Smart adaptive voice gate (Discord/Krisp-style silence suppression)
    let rxVolumePct = 100;     // 0..200% voice output volume
    let selectedDeviceId = '';
    let micPermUnlocked = false;
    let unlockingMics = false;

    let micStream = null;
    let micSource = null;
    let txChainNodes = [];
    let captureCtx = null;
    let captureNode = null;
    let captureWorkletReady = false;
    let captureFallbackBuf = [];
    let captureFallbackPos = 0.0;
    let captureFallbackPrev = 0.0;
    let encState = { pred: 0, idx: 0 };

    // Adaptive noise gate state
    let noiseFloorRms = 0.004;
    let gateHoldFrames = 0;
    let gateOpen = true;
    let gateGain = 1.0;

    // Playback state
    let rxAudioCtx = null;
    let rxGainNode = null;
    let rxLimiter = null;
    let rxWorkletNode = null;
    let rxWorkletLoading = false;
    let rxWorkletReady = false;
    let rxNextPlayTime = 0;
    let remoteSpeaking = false;
    let remoteSpeakLabel = '';
    let remoteSilenceTimer = null;
    let rxNeedsTapToHear = false;
    let txStarting = false;
    let lastErrorText = '';
    let deviceListTimer = null;

    try {
      selectedDeviceId = localStorage.getItem(STORAGE_KEY_INPUT) || '';
      pttMode = localStorage.getItem(STORAGE_KEY_MODE) === 'hold';
      const savedNc = localStorage.getItem(STORAGE_KEY_NC);
      if (savedNc === '0') ncEnabled = false;
      const savedGate = localStorage.getItem(STORAGE_KEY_GATE);
      if (savedGate === '0') gateEnabled = false;
      const savedVol = parseInt(localStorage.getItem(STORAGE_KEY_VOL) || '100', 10);
      if (!isNaN(savedVol) && savedVol >= 0 && savedVol <= 200) rxVolumePct = savedVol;
    } catch (_) {}

    function setPill(text, cls, title) {
      if (!statusPill) return;
      statusPill.textContent = text;
      statusPill.classList.remove('tx', 'rx', 'err', 'warn');
      if (cls) statusPill.classList.add(cls);
      if (title !== undefined) statusPill.title = title;
    }

    function applyRxVolume() {
      if (volSlider) volSlider.value = String(rxVolumePct);
      if (volVal) volVal.textContent = isRxMuted ? 'MUTE' : `${rxVolumePct}%`;
      if (rxGainNode && rxAudioCtx) {
        const gain = isRxMuted ? 0.0 : (rxVolumePct / 100.0);
        rxGainNode.gain.setTargetAtTime(gain, rxAudioCtx.currentTime, 0.02);
      }
    }

    function updateUiState() {
      if (btnTalk) btnTalk.classList.toggle('talking', isTalking);
      if (talkBtnText) talkBtnText.textContent = isTalking ? 'ON AIR' : (pttMode ? 'HOLD TALK' : 'TALK');
      if (btnMode) {
        btnMode.textContent = pttMode ? 'HOLD' : 'LATCH';
        btnMode.classList.toggle('active', pttMode);
      }
      if (btnNc) btnNc.classList.toggle('active', ncEnabled);
      if (btnGate) btnGate.classList.toggle('active', gateEnabled);
      if (btnMuteRx) {
        btnMuteRx.classList.toggle('active', isRxMuted);
        btnMuteRx.textContent = isRxMuted ? 'MUTED' : 'VOL';
      }
      applyRxVolume();

      if (rxNeedsTapToHear && remoteSpeaking) {
        setPill('TAP TO HEAR', 'warn', 'Click here to unlock voice chat audio playback');
      } else if (isTalking) {
        setPill(gateEnabled && !gateOpen ? 'GATED' : 'MIC LIVE', gateEnabled && !gateOpen ? 'warn' : 'tx', 'Transmitting voice chat to session');
      } else if (remoteSpeaking) {
        setPill(remoteSpeakLabel || 'INCOMING', 'rx', 'Receiving voice chat');
      } else if (lastErrorText) {
        setPill(lastErrorText, 'err', lastErrorText);
      } else {
        setPill('READY', '', 'Voice chat ready');
      }

      if (!isTalking && levelFill) {
        levelFill.style.width = '0%';
        levelFill.classList.remove('gated');
      }
    }

    // Unlock real device labels in Chrome/Safari/Edge where enumerateDevices() hides inputs until permission is granted
    async function unlockMicPermissionsAndList() {
      if (unlockingMics) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
      if (micPermUnlocked || isTalking) {
        await refreshInputDevices();
        return;
      }
      unlockingMics = true;
      try {
        const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        micPermUnlocked = true;
        lastErrorText = '';
        tempStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
      } catch (err) {
        const name = (err && err.name) || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          lastErrorText = 'MIC BLOCKED';
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          lastErrorText = 'NO MIC FOUND';
        }
      } finally {
        unlockingMics = false;
      }
      await refreshInputDevices();
      updateUiState();
    }

    async function refreshInputDevices() {
      if (!inputSelect) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        inputSelect.innerHTML = '';
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Mic API Unavailable';
        inputSelect.appendChild(opt);
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        const hasRealLabels = inputs.some((d) => Boolean(d.label));
        if (hasRealLabels) micPermUnlocked = true;

        const prev = selectedDeviceId || inputSelect.value || '';
        inputSelect.innerHTML = '';

        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = hasRealLabels ? 'System Default Mic' : 'Click Refresh to Show All Mics…';
        inputSelect.appendChild(defOpt);

        const seen = new Set();
        let foundPrev = false;
        let count = 0;
        inputs.forEach((d) => {
          if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') return;
          if (seen.has(d.deviceId)) return;
          seen.add(d.deviceId);
          count++;
          const opt = document.createElement('option');
          opt.value = d.deviceId;
          opt.textContent = d.label || `Microphone ${count}`;
          if (d.deviceId === prev) foundPrev = true;
          inputSelect.appendChild(opt);
        });

        if (prev && foundPrev) {
          inputSelect.value = prev;
        } else if (hasRealLabels && prev && !foundPrev) {
          inputSelect.value = '';
          selectedDeviceId = '';
        } else {
          inputSelect.value = '';
        }
      } catch (_) {}
    }

    function sendVoiceState(active) {
      const ws = getWs();
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'voice_state', active: Boolean(active), sender: role }));
        } catch (_) {}
      }
    }

    function handleEncodedFloatFrame(floatBuf) {
      if (!isTalking) return;
      const samples = new Float32Array(floatBuf);

      // Compute raw frame RMS for smart adaptive noise gate
      let sumSq = 0;
      for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
      const rawRms = Math.sqrt(sumSq / Math.max(1, samples.length));

      let gatedOut = samples;
      let wasGated = false;

      if (gateEnabled) {
        // Track quiet room floor slowly when below speech range
        if (rawRms < 0.045) {
          const alpha = rawRms < noiseFloorRms ? 0.12 : 0.015;
          noiseFloorRms = noiseFloorRms * (1 - alpha) + rawRms * alpha;
        }
        const openThresh = Math.max(0.012, Math.min(0.06, noiseFloorRms * 2.6 + 0.008));
        const closeThresh = openThresh * 0.65;

        if (rawRms >= openThresh) {
          gateOpen = true;
          gateHoldFrames = 6; // ~240ms hold avoids chopping soft endings
        } else if (gateOpen && rawRms < closeThresh) {
          if (gateHoldFrames > 0) {
            gateHoldFrames--;
          } else {
            gateOpen = false;
          }
        }

        const prevOpen = gateGain > 0.5;
        const targetGain = gateOpen ? 1.0 : 0.0;
        if (targetGain !== gateGain) {
          gatedOut = new Float32Array(samples.length);
          const step = (targetGain - gateGain) / samples.length;
          let g = gateGain;
          for (let i = 0; i < samples.length; i++) {
            g += step;
            gatedOut[i] = samples[i] * g;
          }
          gateGain = targetGain;
        } else if (!gateOpen) {
          wasGated = true;
        }

        if (prevOpen !== gateOpen) updateUiState();
      } else {
        gateOpen = true;
        gateGain = 1.0;
      }

      if (levelFill) {
        const displayRms = wasGated ? rawRms * 0.35 : rawRms;
        const pct = Math.min(100, Math.round(Math.pow(Math.min(1, displayRms * 4.2), 0.7) * 100));
        levelFill.style.width = `${pct}%`;
        levelFill.classList.toggle('gated', wasGated);
      }

      // Discord-like bandwidth saver: skip transmitting completely silent gated frames
      if (wasGated) return;

      const { packet } = encodeVoicePacket(gatedOut, encState, roleByte);
      const ws = getWs();
      if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 24 * 1024) {
        try {
          ws.send(packet);
        } catch (_) {}
      }
    }

    function teardownTxChain() {
      if (captureNode) {
        try { captureNode.disconnect(); } catch (_) {}
        captureNode = null;
      }
      for (const node of txChainNodes) {
        try { node.disconnect(); } catch (_) {}
      }
      txChainNodes = [];
      if (micSource) {
        try { micSource.disconnect(); } catch (_) {}
        micSource = null;
      }
    }

    async function ensureCaptureContext() {
      if (!captureCtx || captureCtx.state === 'closed') {
        const AC = window.AudioContext || window.webkitAudioContext;
        try {
          captureCtx = new AC({ latencyHint: 'interactive' });
        } catch (_) {
          captureCtx = new AC();
        }
        captureWorkletReady = false;
      }
      if (captureCtx.state === 'suspended') {
        try { await captureCtx.resume(); } catch (_) {}
      }
      return captureCtx;
    }

    function buildTxDspInput(ctx, sourceNode) {
      txChainNodes = [];
      let tail = sourceNode;

      if (ncEnabled) {
        // Discord-like broadcast vocal cleanup chain:
        // 1. 85 Hz High-Pass (removes desk bumps, AC hum, fan rumble)
        const hpf = ctx.createBiquadFilter();
        hpf.type = 'highpass';
        hpf.frequency.value = 85;
        hpf.Q.value = 0.707;

        // 2. Gentle 3.6 kHz vocal presence lift (cuts clearly through studio mix)
        const presence = ctx.createBiquadFilter();
        presence.type = 'peaking';
        presence.frequency.value = 3600;
        presence.Q.value = 0.9;
        presence.gain.value = 2.5;

        // 3. Smooth broadcast compressor (levels whispers & loud laughs without distortion)
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -24;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.005;
        comp.release.value = 0.14;

        tail.connect(hpf);
        hpf.connect(presence);
        presence.connect(comp);
        txChainNodes.push(hpf, presence, comp);
        tail = comp;
      }

      // Always apply an anti-aliasing low-pass filter before downsampling to 16 kHz (8 kHz Nyquist)
      if (ctx.sampleRate > 16500) {
        const aaLpf = ctx.createBiquadFilter();
        aaLpf.type = 'lowpass';
        aaLpf.frequency.value = 7000;
        aaLpf.Q.value = 0.707;
        tail.connect(aaLpf);
        txChainNodes.push(aaLpf);
        tail = aaLpf;
      }

      return tail;
    }

    async function startTalking() {
      if (isTalking || txStarting) return;
      txStarting = true;
      lastErrorText = '';
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        lastErrorText = 'NO MIC API';
        txStarting = false;
        updateUiState();
        return;
      }

      const desiredId = (inputSelect && inputSelect.value) || selectedDeviceId || '';
      const baseAudio = {
        echoCancellation: true,
        noiseSuppression: ncEnabled,
        autoGainControl: ncEnabled,
        channelCount: 1
      };

      let stream = null;
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: desiredId ? { ...baseAudio, deviceId: { exact: desiredId } } : baseAudio
          });
        } catch (err) {
          if (desiredId && err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
          } else {
            throw err;
          }
        }
      } catch (err) {
        const name = (err && err.name) || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          lastErrorText = 'MIC BLOCKED';
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          lastErrorText = 'NO MIC FOUND';
        } else {
          lastErrorText = 'MIC ERROR';
        }
        console.warn('[SUN LO Voice] Microphone open failed:', err);
        txStarting = false;
        updateUiState();
        return;
      }

      micPermUnlocked = true;
      micStream = stream;
      encState = { pred: 0, idx: 0 };
      noiseFloorRms = 0.004;
      gateHoldFrames = 0;
      gateOpen = true;
      gateGain = 1.0;

      const ctx = await ensureCaptureContext();
      await refreshInputDevices();

      micSource = ctx.createMediaStreamSource(stream);
      const dspOutput = buildTxDspInput(ctx, micSource);

      let usedWorklet = false;
      if (ctx.audioWorklet && typeof Blob !== 'undefined') {
        try {
          if (!captureWorkletReady) {
            const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' }));
            await ctx.audioWorklet.addModule(url);
            URL.revokeObjectURL(url);
            captureWorkletReady = true;
          }
          const node = new AudioWorkletNode(ctx, 'sunlo-voice-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { inputRate: ctx.sampleRate }
          });
          node.port.onmessage = (ev) => {
            if (ev.data instanceof ArrayBuffer) handleEncodedFloatFrame(ev.data);
          };
          const silentSink = ctx.createGain();
          silentSink.gain.value = 0;
          dspOutput.connect(node);
          node.connect(silentSink);
          silentSink.connect(ctx.destination);
          captureNode = node;
          usedWorklet = true;
        } catch (err) {
          console.warn('[SUN LO Voice] Capture worklet unavailable, using fallback:', err);
        }
      }

      if (!usedWorklet && ctx.createScriptProcessor) {
        const sp = ctx.createScriptProcessor(1024, 1, 1);
        const ratio = ctx.sampleRate / VOICE_RATE;
        captureFallbackBuf = [];
        captureFallbackPos = 0.0;
        captureFallbackPrev = 0.0;
        sp.onaudioprocess = (ev) => {
          if (!isTalking) return;
          const inp = ev.inputBuffer.getChannelData(0);
          const len = inp.length;
          if (len <= 0) return;
          while (captureFallbackPos < len) {
            const i0 = Math.floor(captureFallbackPos);
            const i1 = i0 + 1;
            if (i1 >= len) break;
            const frac = captureFallbackPos - i0;
            const s0 = i0 < 0 ? captureFallbackPrev : inp[i0];
            const s1 = i1 < 0 ? captureFallbackPrev : inp[i1];
            captureFallbackBuf.push(s0 + (s1 - s0) * frac);
            if (captureFallbackBuf.length >= VOICE_FRAME_SAMPLES) {
              const frame = new Float32Array(captureFallbackBuf.splice(0, VOICE_FRAME_SAMPLES));
              handleEncodedFloatFrame(frame.buffer);
            }
            captureFallbackPos += ratio;
          }
          captureFallbackPos -= len;
          captureFallbackPrev = inp[len - 1];
        };
        const silentSink = ctx.createGain();
        silentSink.gain.value = 0;
        dspOutput.connect(sp);
        sp.connect(silentSink);
        silentSink.connect(ctx.destination);
        captureNode = sp;
      }

      ensureRxPlaybackReady();
      isTalking = true;
      txStarting = false;
      sendVoiceState(true);
      updateUiState();
    }

    function stopTalking() {
      const wasTalking = isTalking;
      isTalking = false;
      txStarting = false;
      teardownTxChain();
      if (micStream) {
        try { micStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
        micStream = null;
      }
      if (captureCtx) {
        const oldCtx = captureCtx;
        captureCtx = null;
        captureWorkletReady = false;
        try { oldCtx.close().catch(() => {}); } catch (_) {}
      }
      if (wasTalking) sendVoiceState(false);
      updateUiState();
    }

    function ensureRxPlaybackReady() {
      let ctx = getAudioCtx ? getAudioCtx() : null;
      if (!ctx) {
        if (!rxAudioCtx || rxAudioCtx.state === 'closed') {
          const AC = window.AudioContext || window.webkitAudioContext;
          try { rxAudioCtx = new AC({ latencyHint: 'interactive' }); } catch (_) { rxAudioCtx = new AC(); }
        }
        ctx = rxAudioCtx;
      } else {
        rxAudioCtx = ctx;
      }

      if (ctx.state === 'suspended') {
        ctx.resume().then(() => {
          if (rxAudioCtx && rxAudioCtx.state === 'running' && rxNeedsTapToHear) {
            rxNeedsTapToHear = false;
            updateUiState();
          }
        }).catch(() => {});
      }

      if (!rxGainNode || rxGainNode.context !== ctx) {
        rxGainNode = ctx.createGain();
        rxGainNode.gain.setValueAtTime(isRxMuted ? 0.0 : (rxVolumePct / 100.0), ctx.currentTime);
        // Clean safety limiter so 200% voice boost stays loud & clear without digital clipping
        rxLimiter = ctx.createDynamicsCompressor();
        rxLimiter.threshold.value = -3;
        rxLimiter.knee.value = 6;
        rxLimiter.ratio.value = 12;
        rxLimiter.attack.value = 0.003;
        rxLimiter.release.value = 0.08;
        rxGainNode.connect(rxLimiter);
        rxLimiter.connect(ctx.destination);
        rxWorkletNode = null;
        rxWorkletReady = false;
        rxWorkletLoading = false;
      }

      if (!rxWorkletLoading && ctx.audioWorklet && typeof Blob !== 'undefined') {
        rxWorkletLoading = true;
        try {
          const url = URL.createObjectURL(new Blob([PLAYBACK_WORKLET_CODE], { type: 'application/javascript' }));
          ctx.audioWorklet.addModule(url).then(() => {
            URL.revokeObjectURL(url);
            if (!rxAudioCtx || rxAudioCtx.state === 'closed') return;
            rxWorkletNode = new AudioWorkletNode(rxAudioCtx, 'sunlo-voice-playback', {
              numberOfInputs: 0,
              numberOfOutputs: 1,
              outputChannelCount: [2]
            });
            rxWorkletNode.connect(rxGainNode);
            rxWorkletReady = true;
          }).catch(() => {
            rxWorkletReady = false;
          });
        } catch (_) {
          rxWorkletReady = false;
        }
      }

      rxNeedsTapToHear = ctx.state !== 'running';
      return ctx;
    }

    function markRemoteSpeaking(senderRole) {
      remoteSpeaking = true;
      remoteSpeakLabel = (senderRole === 1 || senderRole === 'host') ? 'HOST TALKING' : 'PEER TALKING';
      onDuck(true);
      updateUiState();
      if (remoteSilenceTimer) clearTimeout(remoteSilenceTimer);
      remoteSilenceTimer = setTimeout(() => {
        remoteSpeaking = false;
        remoteSpeakLabel = '';
        onDuck(false);
        updateUiState();
      }, 650);
    }

    function handleBinary(arrayBuffer) {
      if (!(arrayBuffer instanceof ArrayBuffer)) return false;
      const bytes = new Uint8Array(arrayBuffer);
      if (!isVoicePacket(bytes)) return false;

      const decoded = decodeVoicePacket(bytes);
      if (!decoded) return true;

      const ctx = ensureRxPlaybackReady();
      markRemoteSpeaking(decoded.senderRole);

      if (!ctx || ctx.state !== 'running' || isRxMuted) return true;

      if (rxWorkletReady && rxWorkletNode) {
        try {
          rxWorkletNode.port.postMessage(
            { type: 'audio', pcm: decoded.pcm.buffer, sampleRate: decoded.sampleRate },
            [decoded.pcm.buffer]
          );
        } catch (_) {}
        return true;
      }

      // Fallback AudioBufferSourceNode scheduling
      const len = decoded.pcm.length;
      const buf = ctx.createBuffer(1, len, decoded.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = decoded.pcm[i] / 32768.0;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(rxGainNode);
      const now = ctx.currentTime;
      if (rxNextPlayTime < now) rxNextPlayTime = now + 0.06;
      else if (rxNextPlayTime > now + 0.35) rxNextPlayTime = now + 0.08;
      src.start(rxNextPlayTime);
      rxNextPlayTime += buf.duration;
      return true;
    }

    function handleState(data) {
      if (!data || data.type !== 'voice_state') return;
      if (data.active) {
        ensureRxPlaybackReady();
        markRemoteSpeaking(data.sender);
      } else {
        if (remoteSilenceTimer) { clearTimeout(remoteSilenceTimer); remoteSilenceTimer = null; }
        remoteSpeaking = false;
        remoteSpeakLabel = '';
        onDuck(false);
        updateUiState();
      }
    }

    // Event bindings
    if (btnTalk) {
      btnTalk.addEventListener('click', (e) => {
        if (pttMode) { e.preventDefault(); return; }
        ensureRxPlaybackReady();
        if (isTalking) stopTalking();
        else startTalking();
      });

      const onHoldStart = (e) => {
        if (!pttMode) return;
        if (e.type === 'mousedown' && e.button !== 0) return;
        if (e.cancelable) e.preventDefault();
        ensureRxPlaybackReady();
        startTalking();
      };
      const onHoldEnd = () => {
        if (!pttMode) return;
        stopTalking();
      };
      btnTalk.addEventListener('mousedown', onHoldStart);
      btnTalk.addEventListener('touchstart', onHoldStart, { passive: false });
      window.addEventListener('mouseup', onHoldEnd);
      window.addEventListener('touchend', onHoldEnd);
      window.addEventListener('touchcancel', onHoldEnd);
    }

    if (btnMode) {
      btnMode.addEventListener('click', () => {
        if (isTalking) stopTalking();
        pttMode = !pttMode;
        try { localStorage.setItem(STORAGE_KEY_MODE, pttMode ? 'hold' : 'latch'); } catch (_) {}
        updateUiState();
      });
    }

    if (btnNc) {
      btnNc.addEventListener('click', async () => {
        ncEnabled = !ncEnabled;
        try { localStorage.setItem(STORAGE_KEY_NC, ncEnabled ? '1' : '0'); } catch (_) {}
        if (isTalking) {
          stopTalking();
          await startTalking();
        } else {
          updateUiState();
        }
      });
    }

    if (btnGate) {
      btnGate.addEventListener('click', () => {
        gateEnabled = !gateEnabled;
        try { localStorage.setItem(STORAGE_KEY_GATE, gateEnabled ? '1' : '0'); } catch (_) {}
        if (!gateEnabled) { gateOpen = true; gateGain = 1.0; }
        updateUiState();
      });
    }

    if (btnMuteRx) {
      btnMuteRx.addEventListener('click', () => {
        isRxMuted = !isRxMuted;
        ensureRxPlaybackReady();
        updateUiState();
      });
    }

    if (volSlider) {
      const onVol = () => {
        const v = parseInt(volSlider.value, 10);
        if (!isNaN(v)) {
          rxVolumePct = Math.max(0, Math.min(200, v));
          if (rxVolumePct > 0 && isRxMuted) isRxMuted = false;
          try { localStorage.setItem(STORAGE_KEY_VOL, String(rxVolumePct)); } catch (_) {}
          ensureRxPlaybackReady();
          applyRxVolume();
          if (btnMuteRx) {
            btnMuteRx.classList.toggle('active', isRxMuted);
            btnMuteRx.textContent = isRxMuted ? 'MUTED' : 'VOL';
          }
        }
      };
      volSlider.addEventListener('input', onVol);
      volSlider.addEventListener('change', onVol);
      volSlider.addEventListener('dblclick', () => {
        rxVolumePct = 100;
        isRxMuted = false;
        try { localStorage.setItem(STORAGE_KEY_VOL, '100'); } catch (_) {}
        applyRxVolume();
        updateUiState();
      });
    }

    if (statusPill) {
      statusPill.style.cursor = 'pointer';
      statusPill.addEventListener('click', () => {
        ensureRxPlaybackReady();
        updateUiState();
      });
    }

    if (inputSelect) {
      // Auto-unlock full device list in browsers that hide mic names prior to first permission grant
      inputSelect.addEventListener('mousedown', () => {
        if (!micPermUnlocked) unlockMicPermissionsAndList();
      });
      inputSelect.addEventListener('focus', () => {
        if (!micPermUnlocked) unlockMicPermissionsAndList();
      });
      inputSelect.addEventListener('change', async () => {
        selectedDeviceId = inputSelect.value || '';
        try { localStorage.setItem(STORAGE_KEY_INPUT, selectedDeviceId); } catch (_) {}
        if (isTalking) {
          stopTalking();
          await startTalking();
        }
      });
    }

    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        btnRefresh.classList.add('spinning');
        unlockMicPermissionsAndList().finally(() => {
          setTimeout(() => btnRefresh.classList.remove('spinning'), 300);
        });
      });
    }

    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        if (deviceListTimer) clearTimeout(deviceListTimer);
        deviceListTimer = setTimeout(refreshInputDevices, 200);
      });
    }

    document.addEventListener('pointerdown', () => {
      ensureRxPlaybackReady();
    }, { passive: true });
    document.addEventListener('keydown', () => {
      if (rxNeedsTapToHear) ensureRxPlaybackReady();
    }, { passive: true });

    refreshInputDevices();
    updateUiState();

    return {
      handleBinary,
      handleState,
      startTalking,
      stopTalking,
      refreshInputDevices,
      unlockMicPermissionsAndList,
      isTalking: () => isTalking,
      getStats: () => ({
        ncEnabled,
        gateEnabled,
        rxVolumePct,
        isRxMuted,
        remoteSpeaking,
        rxState: rxAudioCtx ? rxAudioCtx.state : 'none'
      })
    };
  }

  window.SunLoVoiceChat = {
    create,
    isVoicePacket,
    encodeVoicePacket,
    decodeVoicePacket
  };
})();
