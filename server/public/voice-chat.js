// ============================================================================
//   SUN LO — Shared Two-Way Studio Talkback / Voice Chat Engine (v3.0.0)
//   - Dedicated low-latency 16 kHz mono IMA ADPCM ("SUNLOVOI", ~67 kbps)
//   - Zero ffmpeg / zero MSE / zero external deps — works on WebView2, WKWebView,
//     Chrome, Safari, iOS Safari, Android WebView, and Firefox
//   - Selectable microphone input with hot-plug refresh & persistent preference
//   - Toggle (LATCH) and Push-to-Talk (HOLD) modes + Mute RX + Music Auto-Ducking
//   - Native echo cancellation, noise suppression, and auto gain control
// ============================================================================
(function () {
  'use strict';

  const VOICE_RATE = 16000;
  const VOICE_FRAME_SAMPLES = 640; // 40 ms @ 16 kHz (25 pkt/s, 337 bytes/pkt = ~67 kbps)
  const STORAGE_KEY_INPUT = 'sunlo_voice_input_id';
  const STORAGE_KEY_MODE = 'sunlo_voice_mode';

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
      constructor() {
        super();
        this.targetRate = 16000;
        this.ratio = sampleRate / this.targetRate;
        this.acc = 0;
        this.phase = 0;
        this.out = new Float32Array(640);
        this.outIdx = 0;
      }
      process(inputs) {
        const input = inputs[0];
        if (!input || !input[0]) return true;
        const ch = input[0];
        for (let i = 0; i < ch.length; i++) {
          this.acc += ch[i];
          this.phase += 1.0;
          if (this.phase >= this.ratio) {
            const sample = this.acc / this.phase;
            this.out[this.outIdx++] = sample;
            this.acc = 0;
            this.phase = 0;
            if (this.outIdx >= 640) {
              const copy = this.out.slice(0);
              this.port.postMessage(copy.buffer, [copy.buffer]);
              this.outIdx = 0;
            }
          }
        }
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
        this.stepRatio = 16000.0 / sampleRate;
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
          if (d instanceof ArrayBuffer) {
            const pcm = new Int16Array(d);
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
    // "SUNLOVOI"
    out[0] = 0x53; out[1] = 0x55; out[2] = 0x4E; out[3] = 0x4C;
    out[4] = 0x4F; out[5] = 0x56; out[6] = 0x4F; out[7] = 0x49;
    out[8] = roleByte; // 1 = host, 2 = listener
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
    const btnMuteRx = document.getElementById('btnVoiceMuteRx');
    const levelFill = document.getElementById('voiceLevelFill');

    let isTalking = false;
    let isRxMuted = false;
    let pttMode = false; // false = LATCH (toggle), true = HOLD (push-to-talk)
    let selectedDeviceId = '';
    let micStream = null;
    let micSource = null;
    let captureCtx = null;
    let captureNode = null;
    let captureWorkletReady = false;
    let captureFallbackBuf = [];
    let captureFallbackAcc = 0;
    let captureFallbackPhase = 0;
    let encState = { pred: 0, idx: 0 };

    // Playback state
    let rxAudioCtx = null;
    let rxGainNode = null;
    let rxWorkletNode = null;
    let rxWorkletLoading = false;
    let rxWorkletReady = false;
    let rxNextPlayTime = 0;
    let remoteSpeaking = false;
    let remoteSpeakLabel = '';
    let remoteSilenceTimer = null;
    let txStarting = false;
    let lastErrorText = '';
    let deviceListTimer = null;

    try {
      selectedDeviceId = localStorage.getItem(STORAGE_KEY_INPUT) || '';
      pttMode = localStorage.getItem(STORAGE_KEY_MODE) === 'hold';
    } catch (_) {}

    function setPill(text, cls, title) {
      if (!statusPill) return;
      statusPill.textContent = text;
      statusPill.classList.remove('tx', 'rx', 'err');
      if (cls) statusPill.classList.add(cls);
      if (title !== undefined) statusPill.title = title;
    }

    function updateUiState() {
      if (btnTalk) btnTalk.classList.toggle('talking', isTalking);
      if (talkBtnText) talkBtnText.textContent = isTalking ? 'ON AIR' : (pttMode ? 'HOLD TALK' : 'TALK');
      if (btnMode) {
        btnMode.textContent = pttMode ? 'HOLD' : 'LATCH';
        btnMode.classList.toggle('active', pttMode);
      }
      if (btnMuteRx) {
        btnMuteRx.classList.toggle('active', isRxMuted);
        btnMuteRx.textContent = isRxMuted ? 'RX MUTE' : 'RX ON';
      }
      if (rxGainNode && rxAudioCtx) {
        rxGainNode.gain.setTargetAtTime(isRxMuted ? 0.0 : 1.0, rxAudioCtx.currentTime, 0.02);
      }

      if (isTalking) {
        setPill('MIC LIVE', 'tx', 'Transmitting voice chat to session');
      } else if (remoteSpeaking) {
        setPill(remoteSpeakLabel || 'INCOMING', 'rx', 'Receiving voice chat');
      } else if (lastErrorText) {
        setPill(lastErrorText, 'err', lastErrorText);
      } else {
        setPill('READY', '', 'Voice chat ready');
      }

      if (!isTalking && levelFill) {
        levelFill.style.width = '0%';
      }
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
        const prev = selectedDeviceId || inputSelect.value || '';
        inputSelect.innerHTML = '';

        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = 'System Default Mic';
        inputSelect.appendChild(defOpt);

        let foundPrev = false;
        inputs.forEach((d, idx) => {
          if (d.deviceId === 'default' || d.deviceId === 'communications') return;
          const opt = document.createElement('option');
          opt.value = d.deviceId;
          opt.textContent = d.label || `Microphone ${idx + 1}`;
          if (d.deviceId === prev) foundPrev = true;
          inputSelect.appendChild(opt);
        });

        if (prev && foundPrev) {
          inputSelect.value = prev;
        } else if (prev && !foundPrev) {
          // Keep default if unplugged
          inputSelect.value = '';
          if (inputs.some((d) => d.label)) selectedDeviceId = '';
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
      const { packet, rms } = encodeVoicePacket(samples, encState, roleByte);
      if (levelFill) {
        const pct = Math.min(100, Math.round(Math.pow(Math.min(1, rms * 3.8), 0.7) * 100));
        levelFill.style.width = `${pct}%`;
      }
      const ws = getWs();
      if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 24 * 1024) {
        try {
          ws.send(packet);
        } catch (_) {}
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
        noiseSuppression: true,
        autoGainControl: true,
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

      micStream = stream;
      encState = { pred: 0, idx: 0 };
      const ctx = await ensureCaptureContext();
      await refreshInputDevices(); // Populate full device names once permission is granted

      micSource = ctx.createMediaStreamSource(stream);

      // Prefer glitch-free AudioWorklet resampling capture; fall back to ScriptProcessorNode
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
            outputChannelCount: [1]
          });
          node.port.onmessage = (ev) => {
            if (ev.data instanceof ArrayBuffer) handleEncodedFloatFrame(ev.data);
          };
          const silentSink = ctx.createGain();
          silentSink.gain.value = 0;
          micSource.connect(node);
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
        captureFallbackAcc = 0;
        captureFallbackPhase = 0;
        sp.onaudioprocess = (ev) => {
          if (!isTalking) return;
          const inp = ev.inputBuffer.getChannelData(0);
          for (let i = 0; i < inp.length; i++) {
            captureFallbackAcc += inp[i];
            captureFallbackPhase += 1.0;
            if (captureFallbackPhase >= ratio) {
              captureFallbackBuf.push(captureFallbackAcc / captureFallbackPhase);
              captureFallbackAcc = 0;
              captureFallbackPhase = 0;
              if (captureFallbackBuf.length >= VOICE_FRAME_SAMPLES) {
                const frame = new Float32Array(captureFallbackBuf.splice(0, VOICE_FRAME_SAMPLES));
                handleEncodedFloatFrame(frame.buffer);
              }
            }
          }
        };
        const silentSink = ctx.createGain();
        silentSink.gain.value = 0;
        micSource.connect(sp);
        sp.connect(silentSink);
        silentSink.connect(ctx.destination);
        captureNode = sp;
      }

      // Also wake RX playback AudioContext on the same gesture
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
      if (captureNode) {
        try { captureNode.disconnect(); } catch (_) {}
        captureNode = null;
      }
      if (micSource) {
        try { micSource.disconnect(); } catch (_) {}
        micSource = null;
      }
      if (micStream) {
        try { micStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
        micStream = null;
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
        ctx.resume().catch(() => {});
      }

      if (!rxGainNode || rxGainNode.context !== ctx) {
        rxGainNode = ctx.createGain();
        rxGainNode.gain.setValueAtTime(isRxMuted ? 0.0 : 1.0, ctx.currentTime);
        rxGainNode.connect(ctx.destination);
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
      return ctx;
    }

    function markRemoteSpeaking(senderRole) {
      remoteSpeaking = true;
      remoteSpeakLabel = senderRole === 1 || senderRole === 'host' ? 'HOST TALKING' : 'PEER TALKING';
      onDuck(true);
      updateUiState();
      if (remoteSilenceTimer) clearTimeout(remoteSilenceTimer);
      remoteSilenceTimer = setTimeout(() => {
        remoteSpeaking = false;
        remoteSpeakLabel = '';
        onDuck(false);
        updateUiState();
      }, 500);
    }

    function handleBinary(arrayBuffer) {
      if (!(arrayBuffer instanceof ArrayBuffer)) return false;
      const bytes = new Uint8Array(arrayBuffer);
      if (!isVoicePacket(bytes)) return false;

      const decoded = decodeVoicePacket(bytes);
      if (!decoded) return true;

      markRemoteSpeaking(decoded.senderRole);

      const ctx = ensureRxPlaybackReady();
      if (!ctx || ctx.state !== 'running' || isRxMuted) return true;

      if (rxWorkletReady && rxWorkletNode) {
        try {
          rxWorkletNode.port.postMessage(decoded.pcm.buffer, [decoded.pcm.buffer]);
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
        markRemoteSpeaking(data.sender);
      } else {
        if (remoteSilenceTimer) { clearTimeout(remoteSilenceTimer); remoteSilenceTimer = null; }
        remoteSpeaking = false;
        remoteSpeakLabel = '';
        onDuck(false);
        updateUiState();
      }
    }

    // UI event bindings
    if (btnTalk) {
      btnTalk.addEventListener('click', (e) => {
        if (pttMode) {
          e.preventDefault();
          return;
        }
        if (isTalking) stopTalking();
        else startTalking();
      });

      const onHoldStart = (e) => {
        if (!pttMode) return;
        if (e.type === 'mousedown' && e.button !== 0) return;
        if (e.cancelable) e.preventDefault();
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

    if (btnMuteRx) {
      btnMuteRx.addEventListener('click', () => {
        isRxMuted = !isRxMuted;
        ensureRxPlaybackReady();
        updateUiState();
      });
    }

    if (inputSelect) {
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
        refreshInputDevices().finally(() => {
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

    // Prime AudioContext on first user gesture so incoming voice plays immediately
    document.addEventListener('pointerdown', () => {
      if (!rxAudioCtx || rxAudioCtx.state === 'suspended') {
        ensureRxPlaybackReady();
      }
    }, { passive: true });

    refreshInputDevices();
    updateUiState();

    return {
      handleBinary,
      handleState,
      startTalking,
      stopTalking,
      refreshInputDevices,
      isTalking: () => isTalking
    };
  }

  window.SunLoVoiceChat = {
    create,
    isVoicePacket,
    encodeVoicePacket,
    decodeVoicePacket
  };
})();
