// ============================================================================
//   SUN LO (Model RX-1) - Studio Client Receiver Controller
//   Features:
//     - 100% Identical Hardware Faceplate to ST-1 Studio Broadcaster Plugin
//     - Two-Way Stream Option Remote Control (Client controls what Plugin transfers)
//     - Real-Time Sub-40ms Lossless Web Audio Pipeline & Jitter Playout
//     - Authentic Vintage Galvanometer Analog VU Ballistics (ANSI C16.5)
//     - Incandescent 'SESSION LIVE' Studio Light with 1.6s Thermal Filament Decay
//     - Prominent Incandescent Glowing CONNECT Action (User-Initiated Mobile Audio)
//     - Frictionless Vertical Scrolling on Mobile Devices
//     - Live OLED DAW Session Telemetry (Track, BPM, Meter, SMPTE, Key, Latency)
// ============================================================================

(function () {
  'use strict';

  // State Variables
  let isPlaying = false;
  let isConnectedAndListening = false;
  let currentSessionId = new URLSearchParams(window.location.search).get('session') || '';
  let sessionIsExpired = false;

  const isRemoteHost = (() => {
    const h = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
    if (!h) return false;
    return !(h === '127.0.0.1' || h === 'localhost' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(h));
  })();

  let audioTier = 'realtime'; // 'realtime' (<40ms Lossless), '320k' (Studio HQ), '128k' (Fast Eco)
  let jitterBufferMs = isRemoteHost ? 130 : 60;
  let userAdjustedBuffer = false;
  let lastOpusSeq = null;
  let serverCfStatus = '';
  let serverCfError = '';
  let workletStats = { bufMs: 0, underruns: 0, targetMs: jitterBufferMs };

  // WebRTC P2P / Global TURN state (auto-upgrades silently from Render WS relay!)
  let rtcPc = null;
  let rtcDc = null;
  let rtcActive = false;
  let rtcRouteType = ''; // '' | 'P2P' | 'TURN'
  let rtcPeerId = '';
  let rtcIceCache = null;
  let rtcPendingIce = [];
  let rtcOfferInFlight = false;
  let isMonoCheck = false;
  let isPhaseInverted = false;
  let isSwapChannels = false;
  let isMuteL = false;
  let isMuteR = false;
  let isPadActive = false;
  let fadersLinked = true;

  // Processing Parameters
  let inputTrimDb = 0.0;
  let preampGainDb = 0.0;
  let lowCutFreq = 20;
  let airToneDb = 0.0;
  let panPos = 0.0;
  let faderSend = 0.75;
  let faderReturn = 0.75;
  let outputTrimDb = 0.0;

  // Web Audio Context & Graph
  let audioCtx = null;
  let audioWorkletNode = null;
  let audioWorkletReady = false;
  let audioWorkletLoading = false;
  let mp3AudioEl = null;
  let mp3MediaSource = null;
  let mp3SourceBuffer = null;
  let mp3MediaElementNode = null;
  let mp3ObjectUrl = null;
  let mp3Queue = [];
  let mp3LastCurrentTime = 0;
  let mp3StallTicks = 0;
  let audioUnlockedByUser = false;
  let activeTransport = 'ws_pcm'; // 'ws_pcm' | 'ws_opus' | 'ws_adpcm' | 'ws_mp3' | 'http_mp3'
  let serverHasFfmpeg = null; // null = unknown, true/false once reported by server
  let serverHasOpus = null;
  let activeOpusBitrate = 256;
  let opusDecoder = null;
  let opusDecoderFailed = false;
  let opusPacketTsUs = 0;
  const supportsWebCodecsOpus = (typeof AudioDecoder === 'function' && typeof EncodedAudioChunk === 'function');
  let currentInputSampleRate = 48000;
  let mp3UsesDirectOutput = false;
  const isSafariBrowser = typeof navigator !== 'undefined' &&
    /^((?!chrome|chromium|crios|android|edg).)*safari/i.test(navigator.userAgent || '');
  let inputTrimGain = null;
  let preampGain = null;
  let lowCutFilter = null;
  let airToneFilter = null;
  let pannerNode = null;
  let masterGain = null;
  let outputTrimGain = null;
  let splitter = null;
  let analyserLeft = null;
  let analyserRight = null;
  let gainL = null;
  let gainR = null;

  // Real-time jitter buffer & fallback scheduler
  let nextPlayTime = 0;
  let fallbackPendingChunks = [];
  let fallbackPendingBytes = 0;
  let lastAudioPacketMs = 0;
  let lastServerMsgMs = 0;
  let lastUiPaintMs = 0;
  let audioPacketCount = 0;
  let hostTcpLive = false;
  const footerStatusEl = document.querySelector('.console-footer .footer-left .sub-label');

  const WORKLET_PROCESSOR_CODE = `
    class SunLoPcmWorklet extends AudioWorkletProcessor {
      constructor() {
        super();
        this.cap = 131072; // ~2.73s stereo frames at 48kHz
        this.ringL = new Float32Array(this.cap);
        this.ringR = new Float32Array(this.cap);
        this.readIdx = 0;
        this.writeIdx = 0;
        this.avail = 0;
        this.phase = 0;
        this.playing = false;
        this.fadeGain = 0;
        this.lastOutL = 0;
        this.lastOutR = 0;
        this.inputSampleRate = 48000.0;
        this.baseRatio = this.inputSampleRate / sampleRate;
        this.targetFrames = 6240; // 130ms @ 48kHz default (auto-trims to 80ms P2P / 110ms TURN!)
        this.adaptiveBonusFrames = 0;
        this.underruns = 0;
        this.stableBlocks = 0;
        this.statsCounter = 0;
        this.muteL = false;
        this.muteR = false;
        this.monoCheck = false;
        this.phaseInvert = false;
        this.swapChannels = false;

        this.port.onmessage = (e) => {
          const d = e.data;
          if (!d) return;
          if (d.type === 'config') {
            if (typeof d.inputSampleRate === 'number' && d.inputSampleRate >= 8000 && d.inputSampleRate <= 192000) {
              if (this.inputSampleRate !== d.inputSampleRate) {
                this.inputSampleRate = d.inputSampleRate;
                this.baseRatio = this.inputSampleRate / sampleRate;
                this.phase = 0;
                this.adaptiveBonusFrames = 0;
              }
            }
            if (typeof d.bufferMs === 'number') {
              this.targetFrames = Math.max(
                Math.round(this.inputSampleRate * 0.04),
                Math.min(Math.round(this.inputSampleRate * 0.65), Math.round((d.bufferMs / 1000.0) * this.inputSampleRate))
              );
            }
            if (typeof d.muteL === 'boolean') this.muteL = d.muteL;
            if (typeof d.muteR === 'boolean') this.muteR = d.muteR;
            if (typeof d.monoCheck === 'boolean') this.monoCheck = d.monoCheck;
            if (typeof d.phaseInvert === 'boolean') this.phaseInvert = d.phaseInvert;
            if (typeof d.swapChannels === 'boolean') this.swapChannels = d.swapChannels;
            return;
          }
          if (d.type === 'reset') {
            this.readIdx = 0;
            this.writeIdx = 0;
            this.avail = 0;
            this.phase = 0;
            this.playing = false;
            this.fadeGain = 0;
            this.lastOutL = 0;
            this.lastOutR = 0;
            this.adaptiveBonusFrames = 0;
            this.underruns = 0;
            this.stableBlocks = 0;
            return;
          }
          if (d.type === 'f32' && d.l && d.r) {
            const frames = Math.min(d.l.length, d.r.length);
            if (frames <= 0) return;

            const effectiveTarget = Math.min(
              Math.round(this.inputSampleRate * 0.45),
              this.targetFrames + this.adaptiveBonusFrames
            );
            const maxAllowed = Math.max(effectiveTarget * 2.5, Math.round(this.inputSampleRate * 0.55));
            if (this.avail + frames > this.cap - 512 || this.avail > maxAllowed) {
              const drop = Math.max(0, (this.avail + frames) - effectiveTarget);
              if (drop > 0 && drop < this.avail) {
                this.readIdx = (this.readIdx + drop) % this.cap;
                this.avail -= drop;
              } else {
                this.readIdx = this.writeIdx;
                this.avail = 0;
              }
              this.phase = 0;
              this.fadeGain = 0; // clean 10ms fade-in prevents audible trim click
            }

            for (let i = 0; i < frames; i++) {
              this.ringL[this.writeIdx] = d.l[i];
              this.ringR[this.writeIdx] = d.r[i];
              this.writeIdx = (this.writeIdx + 1) % this.cap;
            }
            this.avail += frames;
            return;
          }
          if (d instanceof ArrayBuffer) {
            const int16 = new Int16Array(d);
            const frames = (int16.length >> 1);
            if (frames <= 0) return;

            const effectiveTarget = Math.min(
              Math.round(this.inputSampleRate * 0.45),
              this.targetFrames + this.adaptiveBonusFrames
            );
            // Tight anti-lag overflow ceiling so latency never spirals past ~550ms!
            const maxAllowed = Math.max(effectiveTarget * 2.5, Math.round(this.inputSampleRate * 0.55));
            if (this.avail + frames > this.cap - 512) {
              const drop = (this.avail + frames) - effectiveTarget;
              if (drop > 0 && drop < this.avail) {
                this.readIdx = (this.readIdx + drop) % this.cap;
                this.avail -= drop;
              } else {
                this.readIdx = this.writeIdx;
                this.avail = 0;
              }
              this.phase = 0;
              this.fadeGain = 0;
            } else if (this.avail > maxAllowed) {
              const trim = this.avail - effectiveTarget;
              this.readIdx = (this.readIdx + trim) % this.cap;
              this.avail -= trim;
              this.phase = 0;
              this.fadeGain = 0;
            }

            for (let i = 0; i < frames; i++) {
              this.ringL[this.writeIdx] = int16[i * 2] / 32768.0;
              this.ringR[this.writeIdx] = int16[i * 2 + 1] / 32768.0;
              this.writeIdx = (this.writeIdx + 1) % this.cap;
            }
            this.avail += frames;
          }
        };
      }

      process(_inputs, outputs) {
        const out = outputs[0];
        if (!out || out.length === 0) return true;
        const outL = out[0];
        const outR = out.length > 1 ? out[1] : outL;
        const n = outL.length;

        const maxBonus = Math.round(this.inputSampleRate * 0.18);
        const effectiveTarget = Math.min(
          Math.round(this.inputSampleRate * 0.45),
          this.targetFrames + this.adaptiveBonusFrames
        );

        // Periodic health report (~2 Hz) back to UI
        if (++this.statsCounter >= 188) {
          this.statsCounter = 0;
          try {
            this.port.postMessage({
              type: 'stats',
              bufMs: Math.round((this.avail / this.inputSampleRate) * 1000),
              targetMs: Math.round((effectiveTarget / this.inputSampleRate) * 1000),
              underruns: this.underruns
            });
          } catch (_) {}
        }

        if (!this.playing) {
          const prefill = Math.min(this.cap - 1024, Math.max(Math.round(this.inputSampleRate * 0.04), effectiveTarget));
          if (this.avail >= prefill) {
            this.playing = true;
            this.fadeGain = 0;
            this.stableBlocks = 0;
          } else {
            // Smooth decay to zero (prevents hard clicks during rebuffer)
            for (let i = 0; i < n; i++) {
              this.lastOutL *= 0.92;
              this.lastOutR *= 0.92;
              outL[i] = this.lastOutL;
              if (outR !== outL) outR[i] = this.lastOutR;
            }
            return true;
          }
        }

        // Gentle adaptive micro-PLL (±0.35% max — pitch-transparent)
        const err = (this.avail - effectiveTarget) / Math.max(1, effectiveTarget);
        const pllTrim = Math.max(-0.0035, Math.min(0.0035, err * 0.0032));
        const ratio = this.baseRatio * (1.0 + pllTrim);

        // Slowly relax adaptive bonus back down after ~20s of glitch-free playback
        if (++this.stableBlocks > 7500 && this.adaptiveBonusFrames > 0) {
          this.stableBlocks = 0;
          this.adaptiveBonusFrames = Math.max(0, this.adaptiveBonusFrames - Math.round(this.inputSampleRate * 0.02));
        }

        for (let i = 0; i < n; i++) {
          if (this.avail <= 2) {
            this.playing = false;
            this.fadeGain = 0;
            this.underruns++;
            this.stableBlocks = 0;
            // Self-heal: widen jitter buffer by +35ms on underrun (up to +180ms bonus)
            this.adaptiveBonusFrames = Math.min(maxBonus, this.adaptiveBonusFrames + Math.round(this.inputSampleRate * 0.035));
            for (let j = i; j < n; j++) {
              this.lastOutL *= 0.90;
              this.lastOutR *= 0.90;
              outL[j] = this.lastOutL;
              if (outR !== outL) outR[j] = this.lastOutR;
            }
            return true;
          }

          const idx0 = this.readIdx;
          const idx1 = (idx0 + 1) % this.cap;
          const frac = this.phase;
          let l = this.ringL[idx0] + (this.ringL[idx1] - this.ringL[idx0]) * frac;
          let r = this.ringR[idx0] + (this.ringR[idx1] - this.ringR[idx0]) * frac;

          if (this.swapChannels) { const t = l; l = r; r = t; }
          if (this.phaseInvert) { r = -r; }
          if (this.monoCheck) { const m = 0.5 * (l + r); l = m; r = m; }
          if (this.muteL) l = 0;
          if (this.muteR) r = 0;

          if (this.fadeGain < 1.0) {
            this.fadeGain = Math.min(1.0, this.fadeGain + 0.004);
            l *= this.fadeGain;
            r *= this.fadeGain;
          }

          this.lastOutL = l;
          this.lastOutR = r;
          outL[i] = l;
          if (outR !== outL) outR[i] = r;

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
    registerProcessor('sunlo-pcm-worklet', SunLoPcmWorklet);
  `;

  // WebSocket Connection
  let ws = null;
  let pingInterval = null;
  let currentPingMs = 0;
  let connectedStreamUrl = '';

  // ANSI C16.5 Analog Galvanometer VU Ballistics
  let needleAngleL = -38.0;
  let needleVelocityL = 0.0;
  let needleAngleR = -38.0;
  let needleVelocityR = 0.0;
  let currentPeakL = 0.0;
  let currentPeakR = 0.0;

  const GALV_K = 92.0;   // Spring restoring torque constant
  const GALV_B = 14.6;   // Eddy current electromagnetic damping factor
  const GALV_M = 1.0;    // Coil + indicator mechanical inertia
  let lastFrameTime = performance.now();

  // --- DOM Elements ---
  const sessionBoxLens = document.getElementById('sessionBoxLens');
  let sessionLiveTimer = null;
  function triggerSessionLive(active) {
    if (!sessionBoxLens) return;
    if (active) {
      sessionBoxLens.classList.add('live-active');
      if (sessionLiveTimer) clearTimeout(sessionLiveTimer);
      sessionLiveTimer = setTimeout(() => {
        sessionBoxLens.classList.remove('live-active');
      }, 1600); // Hold for 1.6s before thermal filament decay
    } else {
      if (sessionLiveTimer) clearTimeout(sessionLiveTimer);
      sessionBoxLens.classList.remove('live-active');
    }
  }

  const rackStatusDot = document.getElementById('rackStatusDot');
  const broadcastBadge = document.getElementById('broadcastBadge');
  const needleLeft = document.getElementById('needleLeft');
  const needleRight = document.getElementById('needleRight');

  const nixieLatency = document.getElementById('nixieLatency');
  const nixieListeners = document.getElementById('nixieListeners');
  const streamUrlField = document.getElementById('streamUrlField');
  const btnConnectStream = document.getElementById('btnConnectStream');
  const connectBoxLens = document.getElementById('connectBoxLens');
  const connectBtnText = document.getElementById('connectBtnText');
  const sampleRateTag = document.getElementById('sampleRateTag');

  // Stream UI Scaling Controls (Percentage-wise scaling only for Stream UI)
  const btnScaleDown = document.getElementById('btnScaleDown');
  const btnScaleUp = document.getElementById('btnScaleUp');
  const btnScaleReset = document.getElementById('btnScaleReset');
  const streamScaleReadout = document.getElementById('streamScaleReadout');
  let currentStreamScale = 100;

  function updateSampleRateTag(tier, customLabel) {
    if (!sampleRateTag) return;
    if (customLabel) {
      sampleRateTag.textContent = customLabel;
      return;
    }
    if (tier === 'realtime') {
      sampleRateTag.textContent = '48.0 kHz | 24-BIT LOSSLESS';
    } else if (tier === '320k') {
      sampleRateTag.textContent = '48.0 kHz | 320 KBPS STUDIO HQ';
    } else if (tier === '128k') {
      sampleRateTag.textContent = '48.0 kHz | 128 KBPS FAST ECO';
    }
  }

  function applyStreamScale(pct) {
    currentStreamScale = Math.max(50, Math.min(200, Math.round(pct)));
    if (streamScaleReadout) streamScaleReadout.textContent = `${currentStreamScale}%`;
    try {
      localStorage.setItem('sunlo_stream_scale', currentStreamScale.toString());
    } catch (_) {}

    const chassis = document.getElementById('consoleChassis') || document.querySelector('.console-chassis');
    if (!chassis) return;

    const factor = currentStreamScale / 100.0;
    if (window.innerWidth > 768) {
      if (typeof chassis.style.zoom !== 'undefined') {
        chassis.style.zoom = factor;
      } else {
        chassis.style.transform = factor === 1.0 ? 'none' : `scale(${factor})`;
        chassis.style.transformOrigin = 'top center';
      }
    } else {
      chassis.style.zoom = '1.0';
      chassis.style.transform = 'none';
    }
  }

  try {
    const savedScale = parseInt(localStorage.getItem('sunlo_stream_scale'), 10);
    if (!isNaN(savedScale) && savedScale >= 50 && savedScale <= 200) {
      currentStreamScale = savedScale;
    }
  } catch (_) {}

  if (btnScaleDown) {
    btnScaleDown.addEventListener('click', () => applyStreamScale(currentStreamScale - 10));
  }
  if (btnScaleUp) {
    btnScaleUp.addEventListener('click', () => applyStreamScale(currentStreamScale + 10));
  }
  if (btnScaleReset) {
    btnScaleReset.addEventListener('click', () => applyStreamScale(100));
  }

  // Input Knobs
  const potInputTrim = document.getElementById('potInputTrim');
  const valInputTrim = document.getElementById('valInputTrim');
  const knobInputGain = document.getElementById('knobInputGain');
  const valInputGain = document.getElementById('valInputGain');
  const knobLowCut = document.getElementById('knobLowCut');
  const valLowCut = document.getElementById('valLowCut');
  const knobBuffer = document.getElementById('knobBuffer');
  const valBuffer = document.getElementById('valBuffer');
  const knobAirTone = document.getElementById('knobAirTone');
  const valAirTone = document.getElementById('valAirTone');
  const knobPan = document.getElementById('knobPan');
  const valPan = document.getElementById('valPan');

  // Center Master Knobs
  const trackSend = document.getElementById('trackSend');
  const capSend = document.getElementById('capSend');
  const trackReturn = document.getElementById('trackReturn');
  const capReturn = document.getElementById('capReturn');
  const valFaderLevel = document.getElementById('valFaderLevel');
  const potOutputTrim = document.getElementById('potOutputTrim');
  const valOutputTrim = document.getElementById('valOutputTrim');
  const slideLink = document.getElementById('slideLink');

  // Push Buttons
  const togglePad = document.getElementById('togglePad');
  const toggleLowLatency = document.getElementById('toggleLowLatency');
  const btnSnapDefaultPreamp = document.getElementById('btnSnapDefaultPreamp');

  const btnMuteL = document.getElementById('btnMuteL');
  const btnMuteR = document.getElementById('btnMuteR');
  const btnQuickMono = document.getElementById('btnQuickMono');
  const togglePhaseRight = document.getElementById('togglePhaseRight');
  const btnSwapChannels = document.getElementById('btnSwapChannels');

  // Stream Quality Presets Matrix
  const pillWs = document.getElementById('pillWs');
  const pill320k = document.getElementById('pill320k');
  const pill128k = document.getElementById('pill128k');
  const presetTiles = [pillWs, pill320k, pill128k].filter(Boolean);

  // DAW Session Telemetry Elements
  const inputTrackName = document.getElementById('inputTrackName');
  const dawBpmText = document.getElementById('dawBpmText');
  const dawTimeSigText = document.getElementById('dawTimeSigText');
  const dawTimecodeText = document.getElementById('dawTimecodeText');
  const dawKeyText = document.getElementById('dawKeyText');
  const dawSyncLed = document.getElementById('dawSyncLed');

  // Mobile Navigation Tabs
  const mobileNavBtns = document.querySelectorAll('.mobile-nav-btn');
  const modulesContainer = document.querySelector('.console-modules-container');

  if (mobileNavBtns && modulesContainer) {
    mobileNavBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-target');
        mobileNavBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');

        modulesContainer.classList.remove('filter-moduleCenter', 'filter-moduleInput', 'filter-moduleRight');
        if (target && target !== 'all') {
          modulesContainer.classList.add(`filter-${target}`);
          const el = document.getElementById(target);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // 1. Audio Engine Initialization (Web Audio Subsystem)
  // -------------------------------------------------------------------------
  function initAudioContext() {
    if (!audioCtx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      try {
        audioCtx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
      } catch (_) {
        audioCtx = new AudioContext();
      }

      masterGain = audioCtx.createGain();
      const initialVol = Math.pow(faderReturn, 2.5) * 1.5;
      masterGain.gain.setValueAtTime(initialVol, audioCtx.currentTime);

      outputTrimGain = audioCtx.createGain();
      outputTrimGain.gain.setValueAtTime(1.0, audioCtx.currentTime);

      splitter = audioCtx.createChannelSplitter(2);
      analyserLeft = audioCtx.createAnalyser();
      analyserRight = audioCtx.createAnalyser();
      analyserLeft.fftSize = 512;
      analyserRight.fftSize = 512;

      inputTrimGain = audioCtx.createGain();
      inputTrimGain.gain.setValueAtTime(1.0, audioCtx.currentTime);

      preampGain = audioCtx.createGain();
      preampGain.gain.setValueAtTime(1.0, audioCtx.currentTime);

      lowCutFilter = audioCtx.createBiquadFilter();
      lowCutFilter.type = 'highpass';
      lowCutFilter.frequency.setValueAtTime(lowCutFreq, audioCtx.currentTime);
      lowCutFilter.Q.setValueAtTime(0.707, audioCtx.currentTime);

      airToneFilter = audioCtx.createBiquadFilter();
      airToneFilter.type = 'highshelf';
      airToneFilter.frequency.setValueAtTime(10000, audioCtx.currentTime);
      airToneFilter.gain.setValueAtTime(airToneDb, audioCtx.currentTime);

      if (audioCtx.createStereoPanner) {
        pannerNode = audioCtx.createStereoPanner();
        pannerNode.pan.setValueAtTime(panPos, audioCtx.currentTime);
      }

      gainL = audioCtx.createGain();
      gainR = audioCtx.createGain();
      gainL.gain.setValueAtTime(1.0, audioCtx.currentTime);
      gainR.gain.setValueAtTime(1.0, audioCtx.currentTime);

      // Audio Graph routing
      inputTrimGain.connect(preampGain);
      preampGain.connect(lowCutFilter);
      lowCutFilter.connect(airToneFilter);

      let lastNode = airToneFilter;
      if (pannerNode) {
        lastNode.connect(pannerNode);
        lastNode = pannerNode;
      }

      lastNode.connect(masterGain);
      masterGain.connect(outputTrimGain);

      // Output to speakers / headphones
      outputTrimGain.connect(audioCtx.destination);

      // Analysers for VU meters
      outputTrimGain.connect(splitter);
      splitter.connect(gainL, 0);
      splitter.connect(gainR, 1);
      gainL.connect(analyserLeft);
      gainR.connect(analyserRight);

      // Initialize continuous AudioWorklet ring buffer (with secure fallback)
      if (!audioWorkletLoading && audioCtx.audioWorklet && typeof Blob !== 'undefined') {
        audioWorkletLoading = true;
        try {
          const blobUrl = URL.createObjectURL(new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' }));
          audioCtx.audioWorklet.addModule(blobUrl).then(() => {
            URL.revokeObjectURL(blobUrl);
            if (!audioCtx || audioCtx.state === 'closed') return;
            audioWorkletNode = new AudioWorkletNode(audioCtx, 'sunlo-pcm-worklet', {
              numberOfInputs: 0,
              numberOfOutputs: 1,
              outputChannelCount: [2]
            });
            audioWorkletNode.port.onmessage = (ev) => {
              if (ev && ev.data && ev.data.type === 'stats') {
                workletStats = ev.data;
              }
            };
            audioWorkletNode.connect(inputTrimGain);
            audioWorkletReady = true;
            syncWorkletConfig();
          }).catch(() => {
            audioWorkletReady = false;
          });
        } catch (_) {
          audioWorkletReady = false;
        }
      }

      if (!mp3AudioEl) {
        mp3AudioEl = document.createElement('audio');
        mp3AudioEl.playsInline = true;
        mp3AudioEl.preload = 'auto';
        mp3AudioEl.style.display = 'none';
        mp3AudioEl.setAttribute('aria-hidden', 'true');
        if (document.body) {
          document.body.appendChild(mp3AudioEl);
        }
        mp3AudioEl.addEventListener('playing', () => {
          mp3StallTicks = 0;
          updateReceiverConnectionUi();
        });
        mp3AudioEl.addEventListener('canplay', () => {
          if (audioUnlockedByUser && isConnectedAndListening && activeTransport !== 'ws_pcm' && mp3AudioEl.paused) {
            mp3AudioEl.play().catch(() => {});
          }
        });
        mp3AudioEl.addEventListener('error', () => {
          if (activeTransport === 'ws_mp3' && isConnectedAndListening) {
            const nextT = (serverHasFfmpeg === false) ? 'ws_adpcm' : 'http_mp3';
            console.warn(`[SUN LO Receiver] MSE audio element error; switching to ${nextT}`);
            activeTransport = nextT;
            if (ws && ws.readyState === WebSocket.OPEN) {
              try { ws.send(JSON.stringify({ type: 'register_client', role: 'client', transport: nextT, tier: audioTier })); } catch (_) {}
            }
            if (isPcmLikeTransport(nextT)) {
              stopMp3Pipeline();
            } else {
              startMp3ReceiverPipeline();
            }
          }
        });
        // macOS Safari/WebKit has a long-standing bug where createMediaElementSource() over live MSE/HTTP MP3
        // outputs complete silence. Route directly to native CoreAudio <audio> output on Safari.
        if (isSafariBrowser) {
          mp3UsesDirectOutput = true;
          syncDirectMp3Volume();
        } else {
          try {
            mp3MediaElementNode = audioCtx.createMediaElementSource(mp3AudioEl);
            mp3MediaElementNode.connect(inputTrimGain);
            mp3UsesDirectOutput = false;
          } catch (err) {
            mp3UsesDirectOutput = true;
            syncDirectMp3Volume();
            console.warn('[SUN LO Receiver] MediaElementSource unavailable, using native audio output:', err);
          }
        }
      }
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function syncDirectMp3Volume() {
    if (!mp3AudioEl || !mp3UsesDirectOutput) return;
    try {
      const vol = Math.max(0, Math.min(1, Math.pow(faderReturn, 2.2) * (isPadActive ? 0.1 : 1.0)));
      mp3AudioEl.volume = (isMuteL && isMuteR) ? 0 : vol;
      mp3AudioEl.muted = false;
    } catch (_) {}
  }

  function stopMp3Pipeline() {
    mp3StallTicks = 0;
    mp3Queue = [];
    if (mp3AudioEl) {
      try { mp3AudioEl.pause(); mp3AudioEl.removeAttribute('src'); mp3AudioEl.load(); } catch (_) {}
    }
    revokeMp3ObjectUrl();
    mp3MediaSource = null;
    mp3SourceBuffer = null;
  }

  function isPcmLikeTransport(t) {
    return t === 'ws_pcm' || t === 'ws_adpcm' || t === 'ws_opus';
  }

  function ensureOpusDecoder() {
    if (!supportsWebCodecsOpus || opusDecoderFailed) return null;
    if (opusDecoder && opusDecoder.state === 'configured') return opusDecoder;
    try {
      if (opusDecoder && opusDecoder.state !== 'closed') {
        try { opusDecoder.close(); } catch (_) {}
      }
      opusDecoder = new AudioDecoder({
        output: (audioData) => {
          try {
            const frames = audioData.numberOfFrames;
            const sr = audioData.sampleRate || 48000;
            const ch = audioData.numberOfChannels || 2;
            const chL = new Float32Array(frames);
            const chR = new Float32Array(frames);
            audioData.copyTo(chL, { planeIndex: 0, format: 'f32-planar' });
            if (ch > 1) {
              audioData.copyTo(chR, { planeIndex: 1, format: 'f32-planar' });
            } else {
              chR.set(chL);
            }
            if (sr !== currentInputSampleRate) {
              currentInputSampleRate = sr;
              syncWorkletConfig();
            }
            // Extract peak VU levels directly from decoded float samples
            let maxL = 0, maxR = 0;
            const step = frames > 128 ? 2 : 1;
            for (let i = 0; i < frames; i += step) {
              const aL = Math.abs(chL[i]);
              const aR = Math.abs(chR[i]);
              if (aL > maxL) maxL = aL;
              if (aR > maxR) maxR = aR;
            }
            if (maxL > currentPeakL) currentPeakL = maxL;
            if (maxR > currentPeakR) currentPeakR = maxR;
            if (maxL > 0.003 || maxR > 0.003) triggerSessionLive(true);

            if (audioCtx && audioCtx.state === 'running' && audioWorkletReady && audioWorkletNode) {
              audioWorkletNode.port.postMessage({ type: 'f32', l: chL, r: chR }, [chL.buffer, chR.buffer]);
            } else if (audioCtx && audioCtx.state === 'running' && inputTrimGain) {
              const buf = audioCtx.createBuffer(2, frames, sr);
              buf.getChannelData(0).set(chL);
              buf.getChannelData(1).set(chR);
              const src = audioCtx.createBufferSource();
              src.buffer = buf;
              src.connect(inputTrimGain);
              const now = audioCtx.currentTime;
              const lead = Math.max(0.08, jitterBufferMs / 1000.0);
              if (nextPlayTime < now) nextPlayTime = now + lead;
              else if (nextPlayTime > now + lead * 2.5) nextPlayTime = now + lead;
              src.start(nextPlayTime);
              nextPlayTime += buf.duration;
            } else if (audioUnlockedByUser && audioCtx && audioCtx.state === 'suspended') {
              audioCtx.resume().catch(() => {});
            }
          } catch (_) {}
          try { audioData.close(); } catch (_) {}
        },
        error: (err) => {
          console.warn('[SUN LO Receiver] Opus AudioDecoder error, falling back to ws_adpcm:', err);
          opusDecoderFailed = true;
          activeTransport = 'ws_adpcm';
          if (ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ type: 'register_client', role: 'client', transport: 'ws_adpcm', tier: audioTier })); } catch (_) {}
          }
          updateReceiverConnectionUi();
        }
      });
      opusDecoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
      opusPacketTsUs = 0;
      return opusDecoder;
    } catch (err) {
      console.warn('[SUN LO Receiver] Could not init Opus AudioDecoder, using ws_adpcm:', err);
      opusDecoderFailed = true;
      return null;
    }
  }

  function decodeOpusFramePacket(bytes) {
    if (!bytes || bytes.length < 16) return;
    const dec = ensureOpusDecoder();
    if (!dec) {
      if (activeTransport !== 'ws_adpcm') {
        activeTransport = 'ws_adpcm';
        if (ws && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ type: 'register_client', role: 'client', transport: 'ws_adpcm', tier: audioTier })); } catch (_) {}
        }
      }
      return;
    }
    if (dec.decodeQueueSize > 10) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pktCount = view.getUint8(8);
    const seq = view.getUint32(10, true);
    // Strict monotonic sequence guard: silently drop late/duplicate out-of-order packets
    // (accepts restarts if gap jumps wildly backward, e.g. host reconnected / new FFmpeg encoder)
    if (lastOpusSeq !== null) {
      const diff = (seq - lastOpusSeq) | 0;
      if (diff <= 0 && diff > -500) {
        return; // Late or duplicate frame — never feed backwards into Opus AudioDecoder!
      }
    }
    lastOpusSeq = seq;
    let off = 14;
    for (let i = 0; i < pktCount; i++) {
      if (off + 2 > bytes.length) break;
      const len = view.getUint16(off, true);
      off += 2;
      if (len <= 0 || off + len > bytes.length) break;
      const raw = bytes.subarray(off, off + len);
      off += len;
      try {
        dec.decode(new EncodedAudioChunk({
          type: 'key',
          timestamp: opusPacketTsUs,
          duration: 20000,
          data: raw
        }));
        opusPacketTsUs += 20000;
      } catch (_) {}
    }
  }

  function detectPreferredTransport() {
    try {
      const explicit = new URLSearchParams(window.location.search).get('transport');
      if (explicit === 'ws_pcm' || explicit === 'ws_opus' || explicit === 'ws_adpcm' || explicit === 'ws_mp3' || explicit === 'http_mp3') {
        if (explicit === 'ws_opus' && (!supportsWebCodecsOpus || opusDecoderFailed || serverHasOpus === false)) {
          return 'ws_adpcm';
        }
        if (serverHasFfmpeg === false && (explicit === 'ws_mp3' || explicit === 'http_mp3')) {
          return (supportsWebCodecsOpus && !opusDecoderFailed && serverHasOpus === true) ? 'ws_opus' : 'ws_adpcm';
        }
        if (explicit === 'ws_mp3' && (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported('audio/mpeg'))) {
          return serverHasFfmpeg === false ? 'ws_adpcm' : 'http_mp3';
        }
        return explicit;
      }
    } catch (_) {}
    const h = window.location.hostname || '';
    const isLocal = (h === '127.0.0.1' || h === 'localhost' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(h));
    if (isLocal && audioTier === 'realtime') return 'ws_pcm';
    // Priority 1 for remote tunnels: low-latency 48kHz stereo Opus via WebCodecs (48-96 kbps, 20ms frames, zero MSE/Safari bugs!)
    if (supportsWebCodecsOpus && !opusDecoderFailed && serverHasOpus === true) return 'ws_opus';
    // Priority 2: built-in zero-dependency IMA ADPCM
    if (audioTier === 'realtime' || serverHasFfmpeg !== true) return 'ws_adpcm';
    if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg')) return 'ws_mp3';
    return 'http_mp3';
  }

  // Built-in zero-dependency IMA ADPCM decoder matching server.js SUNLOADP format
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

  function decodeAdpcmPacket(bytes) {
    if (!bytes || bytes.length < 19) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sampleRate = view.getUint16(8, true) * 100;
    const channels = view.getUint8(10);
    const frameCount = view.getUint16(12, true);
    if ((channels !== 1 && channels !== 2) || frameCount <= 0 || sampleRate < 8000) return null;

    const headerSize = 16 + channels * 3;
    if (bytes.length < headerSize) return null;

    let predL = view.getInt16(16, true);
    let idxL = view.getUint8(18);
    if (idxL > 88) idxL = 88;
    let predR = predL;
    let idxR = idxL;
    if (channels === 2) {
      predR = view.getInt16(19, true);
      idxR = view.getUint8(21);
      if (idxR > 88) idxR = 88;
    }

    const pcm = new Int16Array(frameCount * 2);
    let off = headerSize;

    const stepDecodeL = (nibble) => {
      const step = IMA_STEP_TABLE[idxL];
      let diff = step >> 3;
      if (nibble & 4) diff += step;
      if (nibble & 2) diff += (step >> 1);
      if (nibble & 1) diff += (step >> 2);
      predL = (nibble & 8) ? (predL - diff) : (predL + diff);
      if (predL > 32767) predL = 32767;
      else if (predL < -32768) predL = -32768;
      idxL += IMA_INDEX_TABLE[nibble];
      if (idxL < 0) idxL = 0;
      else if (idxL > 88) idxL = 88;
      return predL;
    };

    const stepDecodeR = (nibble) => {
      const step = IMA_STEP_TABLE[idxR];
      let diff = step >> 3;
      if (nibble & 4) diff += step;
      if (nibble & 2) diff += (step >> 1);
      if (nibble & 1) diff += (step >> 2);
      predR = (nibble & 8) ? (predR - diff) : (predR + diff);
      if (predR > 32767) predR = 32767;
      else if (predR < -32768) predR = -32768;
      idxR += IMA_INDEX_TABLE[nibble];
      if (idxR < 0) idxR = 0;
      else if (idxR > 88) idxR = 88;
      return predR;
    };

    if (channels === 2) {
      const maxFrames = Math.min(frameCount, bytes.length - off);
      for (let i = 0; i < maxFrames; i++) {
        const packed = bytes[off++];
        pcm[i * 2] = stepDecodeL(packed & 0x0F);
        pcm[i * 2 + 1] = stepDecodeR((packed >> 4) & 0x0F);
      }
      return { buffer: pcm.buffer, sampleRate };
    } else {
      let i = 0;
      while (i < frameCount && off < bytes.length) {
        const packed = bytes[off++];
        const s0 = stepDecodeL(packed & 0x0F);
        pcm[i * 2] = s0;
        pcm[i * 2 + 1] = s0;
        i++;
        if (i < frameCount) {
          const s1 = stepDecodeL((packed >> 4) & 0x0F);
          pcm[i * 2] = s1;
          pcm[i * 2 + 1] = s1;
          i++;
        }
      }
      return { buffer: pcm.buffer, sampleRate };
    }
  }

  function revokeMp3ObjectUrl() {
    if (mp3ObjectUrl) {
      try { URL.revokeObjectURL(mp3ObjectUrl); } catch (_) {}
      mp3ObjectUrl = null;
    }
  }

  function startMp3ReceiverPipeline() {
    if (isPcmLikeTransport(activeTransport)) return;
    initAudioContext();
    if (!mp3AudioEl) return;
    syncDirectMp3Volume();

    if (activeTransport === 'http_mp3') {
      revokeMp3ObjectUrl();
      const targetUrl = `/stream?session=${encodeURIComponent(currentSessionId || 'default')}&quality=96k&t=${Date.now()}`;
      if (mp3AudioEl.src !== targetUrl) {
        mp3AudioEl.src = targetUrl;
      }
      if (audioUnlockedByUser) {
        mp3AudioEl.play().catch(() => {});
      }
      return;
    }

    if (mp3MediaSource && mp3MediaSource.readyState === 'open') return;
    mp3Queue = [];
    mp3SourceBuffer = null;
    mp3StallTicks = 0;
    revokeMp3ObjectUrl();
    try {
      const ms = new MediaSource();
      mp3MediaSource = ms;
      mp3ObjectUrl = URL.createObjectURL(ms);
      mp3AudioEl.src = mp3ObjectUrl;
      ms.addEventListener('sourceopen', () => {
        if (mp3MediaSource !== ms || ms.readyState !== 'open') return;
        try {
          const sb = ms.addSourceBuffer('audio/mpeg');
          try { sb.mode = 'sequence'; } catch (_) {}
          mp3SourceBuffer = sb;
          sb.addEventListener('updateend', flushMp3Queue);
          sb.addEventListener('error', (e) => {
            console.warn('[SUN LO Receiver] MSE SourceBuffer error:', e);
          });
          flushMp3Queue();
        } catch (_) {
          // Browser rejected MSE audio/mpeg dynamically -> fall back cleanly to HTTP /stream
          activeTransport = 'http_mp3';
          if (ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ type: 'register_client', role: 'client', transport: 'http_mp3', tier: audioTier })); } catch (_) {}
          }
          startMp3ReceiverPipeline();
        }
      });
      ms.addEventListener('sourceclose', () => {
        if (mp3MediaSource === ms) {
          mp3SourceBuffer = null;
        }
      });
      if (audioUnlockedByUser) {
        mp3AudioEl.play().catch(() => {});
      }
    } catch (_) {
      activeTransport = 'http_mp3';
      startMp3ReceiverPipeline();
    }
  }

  function flushMp3Queue() {
    if (!mp3SourceBuffer || mp3SourceBuffer.updating) return;
    if (mp3Queue.length === 0) {
      // Keep playback synced close to live edge and discard stale history
      try {
        if (mp3AudioEl && mp3AudioEl.buffered && mp3AudioEl.buffered.length > 0) {
          const idx = mp3AudioEl.buffered.length - 1;
          const start = mp3AudioEl.buffered.start(idx);
          const end = mp3AudioEl.buffered.end(idx);
          if (!mp3AudioEl.paused && ((end - mp3AudioEl.currentTime) > 2.50 || mp3AudioEl.currentTime < start)) {
            mp3AudioEl.currentTime = Math.max(start, end - 0.60);
          }
          const firstStart = mp3AudioEl.buffered.start(0);
          if ((mp3AudioEl.currentTime - firstStart) > 12.0) {
            mp3SourceBuffer.remove(0, mp3AudioEl.currentTime - 3.5);
            return;
          }
        }
      } catch (_) {}
      return;
    }

    const totalLen = mp3Queue.reduce((acc, u) => acc + u.byteLength, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    while (mp3Queue.length > 0) {
      const item = mp3Queue.shift();
      merged.set(item, offset);
      offset += item.byteLength;
    }
    try {
      mp3SourceBuffer.appendBuffer(merged);
      if (audioUnlockedByUser && audioCtx && audioCtx.state === 'running' && mp3AudioEl && mp3AudioEl.paused) {
        mp3AudioEl.play().catch(() => {});
      }
    } catch (err) {
      if (err && err.name === 'QuotaExceededError') {
        mp3Queue.unshift(merged);
        try {
          if (mp3AudioEl && mp3AudioEl.currentTime > 2.0) {
            mp3SourceBuffer.remove(0, mp3AudioEl.currentTime - 1.5);
          }
        } catch (_) {}
      } else if (err && err.name === 'InvalidStateError') {
        mp3MediaSource = null;
        mp3SourceBuffer = null;
      }
    }
  }

  function pushMp3Chunk(uint8Chunk) {
    if (!mp3AudioEl) initAudioContext();
    if (!mp3MediaSource || mp3MediaSource.readyState === 'closed') {
      startMp3ReceiverPipeline();
    }
    if (mp3Queue.length > 60) {
      mp3Queue = mp3Queue.slice(-10);
    }
    mp3Queue.push(uint8Chunk);
    flushMp3Queue();
  }

  function syncWorkletConfig() {
    if (audioWorkletNode && audioWorkletReady) {
      try {
        audioWorkletNode.port.postMessage({
          type: 'config',
          inputSampleRate: currentInputSampleRate,
          bufferMs: jitterBufferMs,
          muteL: isMuteL,
          muteR: isMuteR,
          monoCheck: isMonoCheck,
          phaseInvert: isPhaseInverted,
          swapChannels: isSwapChannels
        });
      } catch (_) {}
    }
  }

  function updateReceiverConnectionUi() {
    if (sessionIsExpired) return;
    const isCtxRunning = audioCtx && audioCtx.state === 'running';
    const isMp3Running = isPcmLikeTransport(activeTransport) ? true : (mp3AudioEl && (!mp3AudioEl.paused || audioUnlockedByUser));
    const isAudioActive = isCtxRunning && audioUnlockedByUser && isMp3Running;
    const wsOpen = ws && ws.readyState === WebSocket.OPEN;
    const hasRecentAudio = (performance.now() - lastAudioPacketMs) < 2000;

    if (broadcastBadge) {
      if (!wsOpen) {
        broadcastBadge.textContent = 'STANDBY';
        broadcastBadge.classList.remove('live');
      } else if (hasRecentAudio || hostTcpLive) {
        broadcastBadge.textContent = 'RECEIVING';
        broadcastBadge.classList.add('live');
      } else {
        broadcastBadge.textContent = 'WAITING HOST';
        broadcastBadge.classList.remove('live');
      }
    }

    if (btnConnectStream && connectBtnText && connectBoxLens) {
      if (!wsOpen) {
        btnConnectStream.classList.remove('connected');
        connectBoxLens.classList.remove('live-active');
        connectBtnText.textContent = isConnectedAndListening ? 'RECONNECTING...' : 'CONNECT';
      } else if (!isAudioActive) {
        btnConnectStream.classList.remove('connected');
        connectBoxLens.classList.add('live-active');
        connectBtnText.textContent = 'CLICK TO HEAR AUDIO';
      } else {
        btnConnectStream.classList.add('connected');
        connectBoxLens.classList.add('live-active');
        connectBtnText.textContent = 'CONNECTED // LIVE';
      }
    }

    if (footerStatusEl) {
      const codecLabel = activeTransport === 'ws_opus'
        ? `OPUS ${activeOpusBitrate}K`
        : (activeTransport === 'ws_adpcm'
          ? `ADPCM ${Math.round(currentInputSampleRate / 1000)}K`
          : (activeTransport === 'ws_pcm' ? 'PCM 48K' : (activeTransport === 'ws_mp3' ? 'MP3 WS' : 'MP3 HTTP')));
      const ctxTag = !audioCtx
        ? 'AUDIO OFF'
        : (audioCtx.state === 'running' && audioUnlockedByUser ? 'AUDIO ON' : 'TAP CONNECT');
      const pktTag = audioPacketCount > 0 ? `PKTS:${audioPacketCount}` : (hostTcpLive ? 'NO AUDIO PKTS' : 'STANDBY');
      const bufTag = isPcmLikeTransport(activeTransport) && audioPacketCount > 0
        ? ` • BUF:${workletStats.bufMs}/${workletStats.targetMs}ms U:${workletStats.underruns}`
        : '';
      const hostName = (window.location && window.location.hostname) || '';
      const routeTag = rtcActive
        ? (rtcRouteType || 'P2P')
        : (isRemoteHost ? 'RELAY' : 'LAN');
      footerStatusEl.textContent = `v3.6.1 • ${routeTag} • ${codecLabel} • ${pktTag}${bufTag} • ${ctxTag}`;
    }
  }

  async function unlockAudioEngine() {
    audioUnlockedByUser = true;
    initAudioContext();
    if (audioCtx && audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch (_) {}
    }
    if (audioCtx) {
      try {
        const silentBuf = audioCtx.createBuffer(1, 1, audioCtx.sampleRate || 48000);
        const silentSrc = audioCtx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(audioCtx.destination);
        silentSrc.start(0);
      } catch (_) {}
    }
    if (!isPcmLikeTransport(activeTransport)) {
      if (!mp3AudioEl || !mp3AudioEl.src || (activeTransport === 'ws_mp3' && (!mp3MediaSource || mp3MediaSource.readyState === 'closed'))) {
        startMp3ReceiverPipeline();
      }
      if (mp3AudioEl) {
        syncDirectMp3Volume();
        try {
          if (mp3AudioEl.buffered && mp3AudioEl.buffered.length > 0) {
            const idx = mp3AudioEl.buffered.length - 1;
            const start = mp3AudioEl.buffered.start(idx);
            const end = mp3AudioEl.buffered.end(idx);
            if ((end - start) > 0.35) {
              mp3AudioEl.currentTime = Math.max(start, end - 0.15);
            }
          }
          mp3AudioEl.play().catch(() => {});
        } catch (_) {}
      }
    }
    updateReceiverConnectionUi();
  }

  let isReceivingRemoteUpdate = false;

  // Listener EQ / Pan / Mute / Swap / Buffer controls stay strictly LOCAL to this listener's ears.
  // Never broadcast them to the host DAW plugin or other 100+ listeners!
  function dispatchParamChange(_id, _value) {
    if (isReceivingRemoteUpdate) return;
  }

  // -------------------------------------------------------------------------
  // 2. Stream URL Resolution & Session Expiration Management
  // -------------------------------------------------------------------------
  function showSessionExpired(message) {
    console.warn('[SUN LO Receiver] Session expired:', message);
    isConnectedAndListening = false;
    isPlaying = false;
    sessionIsExpired = true;

    if (ws) {
      try { ws.close(); } catch (_) {}
      ws = null;
    }

    if (audioCtx && audioCtx.state !== 'closed') {
      try { audioCtx.suspend(); } catch (_) {}
    }

    if (broadcastBadge) {
      broadcastBadge.textContent = 'SESSION EXPIRED';
      broadcastBadge.classList.remove('live');
      broadcastBadge.style.background = '#dc2626';
      broadcastBadge.style.borderColor = '#ef4444';
    }

    if (rackStatusDot) {
      rackStatusDot.style.background = '#ef4444';
      rackStatusDot.style.boxShadow = '0 0 8px #ef4444';
    }

    if (btnConnectStream) {
      btnConnectStream.disabled = true;
      btnConnectStream.classList.remove('connected');
      btnConnectStream.classList.add('expired');
      if (connectBtnText) connectBtnText.textContent = 'EXPIRED';
      if (connectBoxLens) {
        connectBoxLens.classList.remove('live-active');
        connectBoxLens.style.borderColor = '#ef4444';
      }
    }

    const modal = document.getElementById('sessionExpiredModal');
    const mainText = document.getElementById('expiredMainText');
    if (mainText && message) mainText.textContent = message;
    if (modal) {
      modal.style.setProperty('display', 'flex', 'important');
    }
  }

  function resolveStreamUrl() {
    // 1. Current Host if served over HTTP/HTTPS (ensures phones connect to live tunnel immediately with session)
    if (window.location.host && window.location.protocol !== 'file:') {
      return `${window.location.protocol}//${window.location.host}${window.location.search || ''}`;
    }

    // 2. Query String: ?url=... or ?stream=... or ?s=...
    const urlParams = new URLSearchParams(window.location.search);
    const queryUrl = urlParams.get('url') || urlParams.get('stream') || urlParams.get('s');
    if (queryUrl) {
      const decoded = decodeURIComponent(queryUrl);
      const match = decoded.match(/[?&]session=([^&#]+)/);
      if (match) currentSessionId = match[1];
      return decoded;
    }

    // 3. Hash fragment: #https://...
    if (window.location.hash && window.location.hash.length > 2) {
      const hashUrl = window.location.hash.substring(1);
      const match = hashUrl.match(/[?&]session=([^&#]+)/);
      if (match) currentSessionId = match[1];
      return hashUrl;
    }

    // 4. Native Android Bridge (Intent Deep Links / Auto Clipboard)
    if (window.AndroidBridge) {
      try {
        const pending = window.AndroidBridge.getPendingUrl();
        if (pending && pending.length > 5) {
          const match = pending.match(/[?&]session=([^&#]+)/);
          if (match) currentSessionId = match[1];
          return pending;
        }
        const clip = window.AndroidBridge.getClipboardText();
        if (clip && (clip.includes('http://') || clip.includes('https://') || clip.includes('ws://') || clip.includes('wss://'))) {
          const cleanClip = clip.trim();
          const match = cleanClip.match(/[?&]session=([^&#]+)/);
          if (match) currentSessionId = match[1];
          return cleanClip;
        }
      } catch (_) {}
    }

    // 5. LocalStorage (only if not stale placeholder)
    const saved = localStorage.getItem('sunlo_stream_url');
    if (saved && !saved.includes('processors-hometown')) {
      const match = saved.match(/[?&]session=([^&#]+)/);
      if (match) currentSessionId = match[1];
      return saved;
    }

    // 6. Default fallback
    return 'http://localhost:3000' + (currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : '');
  }

  function getWsUrl(rawUrl) {
    let clean = (rawUrl || '').trim();
    if (!clean) clean = resolveStreamUrl();
    if (!clean.startsWith('http://') && !clean.startsWith('https://') && !clean.startsWith('ws://') && !clean.startsWith('wss://')) {
      clean = (window.location.protocol === 'https:' ? 'https://' : 'http://') + clean;
    }
    const preferredTransport = detectPreferredTransport();
    const transportParam = `&transport=${encodeURIComponent(preferredTransport)}&tier=${encodeURIComponent(audioTier || 'realtime')}`;
    try {
      const parsed = new URL(clean);
      const wsProto = (parsed.protocol === 'https:' || parsed.protocol === 'wss:') ? 'wss:' : 'ws:';
      const parsedSession = parsed.searchParams.get('session');
      if (parsedSession) currentSessionId = parsedSession;
      const baseSearch = currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : (parsed.search || '?session=default');
      return `${wsProto}//${parsed.host}/ws${baseSearch}${transportParam}`;
    } catch (_) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = window.location.host || 'localhost:3000';
      const baseSearch = currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : '?session=default';
      return `${proto}//${host}/ws${baseSearch}${transportParam}`;
    }
  }

  // -------------------------------------------------------------------------
  // 3. WebSocket Real-Time Receiver Pipeline
  // -------------------------------------------------------------------------
  let connectTimeoutTimer = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;

  function applyControlState(id, val) {
    isReceivingRemoteUpdate = true;
    try {
      if (id === 'muteL') { isMuteL = val > 0.5; if (btnMuteL) btnMuteL.classList.toggle('active', isMuteL); }
      else if (id === 'muteR') { isMuteR = val > 0.5; if (btnMuteR) btnMuteR.classList.toggle('active', isMuteR); }
      else if (id === 'monoCheck') { isMonoCheck = val > 0.5; if (btnQuickMono) btnQuickMono.classList.toggle('active', isMonoCheck); }
      else if (id === 'phaseInvert') { isPhaseInverted = val > 0.5; if (togglePhaseRight) togglePhaseRight.classList.toggle('active', isPhaseInverted); }
      else if (id === 'swapChannels') { isSwapChannels = val > 0.5; if (btnSwapChannels) btnSwapChannels.classList.toggle('active', isSwapChannels); }
      else if (id === 'lowCut' && ctrlLowCut) { ctrlLowCut.setVal(val, false); }
      else if (id === 'bufferMs' && ctrlBuffer) { ctrlBuffer.setVal(val, false); }
      else if (id === 'airTone' && ctrlAirTone) { ctrlAirTone.setVal(val, false); }
      else if (id === 'pan' && ctrlPan) { ctrlPan.setVal(val * 50.0, false); }
      else if ((id === 'faderReturn' || id === 'faderSend') && ctrlReturn) { ctrlReturn.setVal(val, false); }
    } finally {
      isReceivingRemoteUpdate = false;
    }
  }

  function sendRtcStateToRelay(connected, routeType) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'rtc_state', connected: Boolean(connected), routeType: routeType || '' }));
      } catch (_) {}
    }
  }

  function closeRtcPeer(notifyRelay, preservePendingIce) {
    const wasActive = rtcActive;
    rtcActive = false;
    rtcRouteType = '';
    if (!preservePendingIce) rtcPendingIce = [];
    rtcOfferInFlight = false;
    if (rtcDc) {
      try { rtcDc.onopen = null; rtcDc.onmessage = null; rtcDc.onclose = null; rtcDc.close(); } catch (_) {}
      rtcDc = null;
    }
    if (rtcPc) {
      try { rtcPc.onicecandidate = null; rtcPc.onconnectionstatechange = null; rtcPc.ondatachannel = null; rtcPc.close(); } catch (_) {}
      rtcPc = null;
    }
    if (notifyRelay && wasActive) {
      sendRtcStateToRelay(false, '');
    }
  }

  async function fetchIceServersClient() {
    if (rtcIceCache && rtcIceCache.expiresAt > Date.now()) {
      return rtcIceCache.iceServers;
    }
    const fallback = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
    try {
      const resp = await fetch('/api/ice-servers', { cache: 'no-store' });
      if (resp.ok) {
        const json = await resp.json();
        if (json && Array.isArray(json.iceServers) && json.iceServers.length > 0) {
          const ttlMs = json.turnEnabled ? 30 * 60 * 1000 : 30 * 1000;
          rtcIceCache = { expiresAt: Date.now() + ttlMs, iceServers: json.iceServers };
          return json.iceServers;
        }
      }
    } catch (_) {}
    return fallback;
  }

  async function detectRtcRouteType(pc) {
    try {
      const stats = await pc.getStats();
      let selectedPair = null;
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && (r.selected || (r.nominated && r.state === 'succeeded'))) {
          selectedPair = r;
        }
      });
      if (selectedPair) {
        const local = stats.get(selectedPair.localCandidateId);
        const remote = stats.get(selectedPair.remoteCandidateId);
        if ((local && local.candidateType === 'relay') || (remote && remote.candidateType === 'relay')) {
          return 'TURN';
        }
      }
    } catch (_) {}
    return 'P2P';
  }

  function applyAutoBufferForRoute(route) {
    if (userAdjustedBuffer) return;
    const nextMs = route === 'P2P' ? 80 : (route === 'TURN' ? 110 : (isRemoteHost ? 130 : 60));
    if (jitterBufferMs !== nextMs) {
      jitterBufferMs = nextMs;
      if (typeof ctrlBuffer !== 'undefined' && ctrlBuffer && typeof ctrlBuffer.setVal === 'function') {
        ctrlBuffer.setVal(nextMs, false);
      }
      syncWorkletConfig();
    }
  }

  async function handleIncomingRtcOffer(offerSdp) {
    if (typeof RTCPeerConnection !== 'function' || !offerSdp || rtcOfferInFlight) return;
    // Preserve any rtc_ice candidates that arrived before rtc_offer!
    closeRtcPeer(false, true);
    rtcOfferInFlight = true;

    try {
      const iceServers = await fetchIceServersClient();
      const pc = new RTCPeerConnection({ iceServers });
      rtcPc = pc;

      pc.onicecandidate = (ev) => {
        if (ev.candidate && ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({
              type: 'rtc_ice',
              peerId: rtcPeerId,
              candidate: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate
            }));
          } catch (_) {}
        }
      };

      pc.onconnectionstatechange = () => {
        if (rtcPc !== pc) return;
        const st = pc.connectionState;
        if (st === 'failed' || st === 'closed') {
          const hadActive = rtcActive;
          closeRtcPeer(hadActive);
          applyAutoBufferForRoute('RELAY');
          updateReceiverConnectionUi();
        }
      };

      pc.ondatachannel = (ev) => {
        if (rtcPc !== pc || !ev.channel) return;
        const dc = ev.channel;
        dc.binaryType = 'arraybuffer';
        rtcDc = dc;

        dc.onopen = async () => {
          if (rtcDc !== dc) return;
          rtcActive = true;
          rtcRouteType = await detectRtcRouteType(pc);
          sendRtcStateToRelay(true, rtcRouteType);
          applyAutoBufferForRoute(rtcRouteType);
          try {
            dc.send(JSON.stringify({ type: 'register_client', role: 'client', transport: activeTransport, tier: audioTier }));
            dc.send(JSON.stringify({ type: 'ping', clientTime: performance.now() }));
          } catch (_) {}
          console.log(`[SUN LO Receiver] Upgraded to direct ${rtcRouteType} WebRTC DataChannel!`);
          updateReceiverConnectionUi();
        };

        dc.onmessage = (msgEv) => {
          if (typeof msgEv.data === 'string') {
            handleServerJsonString(msgEv.data, true);
          } else if (msgEv.data instanceof ArrayBuffer) {
            handleServerBinaryPacket(msgEv.data);
          } else if (msgEv.data && typeof msgEv.data.arrayBuffer === 'function') {
            msgEv.data.arrayBuffer().then(handleServerBinaryPacket).catch(() => {});
          }
        };

        dc.onclose = () => {
          if (rtcDc === dc) {
            closeRtcPeer(true);
            applyAutoBufferForRoute('RELAY');
            updateReceiverConnectionUi();
          }
        };
      };

      await pc.setRemoteDescription(offerSdp);
      for (const c of rtcPendingIce) {
        try { await pc.addIceCandidate(c); } catch (_) {}
      }
      rtcPendingIce = [];

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'rtc_answer', peerId: rtcPeerId, sdp: answer }));
      }
    } catch (err) {
      console.warn('[SUN LO Receiver] WebRTC P2P negotiation failed (staying on WS relay):', err);
      closeRtcPeer(true);
    } finally {
      rtcOfferInFlight = false;
    }
  }

  function getVoiceTransport() {
    if (rtcActive && rtcDc && rtcDc.readyState === 'open') {
      return {
        readyState: 1,
        get bufferedAmount() { return rtcDc ? (rtcDc.bufferedAmount || 0) : 0; },
        send: (payload) => { if (rtcDc && rtcDc.readyState === 'open') rtcDc.send(payload); }
      };
    }
    return ws;
  }

  function handleServerBinaryPacket(arrayBuffer) {
    if (!(arrayBuffer instanceof ArrayBuffer)) return;
    lastServerMsgMs = performance.now();
    if (voiceChat && voiceChat.handleBinary(arrayBuffer)) {
      return;
    }
    lastAudioPacketMs = performance.now();
    audioPacketCount++;
    hostTcpLive = true;
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length > 14 && bytes[0] === 0x53 && bytes[1] === 0x55 && bytes[2] === 0x4E && bytes[3] === 0x4C &&
        bytes[4] === 0x4F && bytes[5] === 0x4F && bytes[6] === 0x50 && bytes[7] === 0x55) {
      if (activeTransport !== 'ws_opus') {
        activeTransport = 'ws_opus';
        stopMp3Pipeline();
      }
      decodeOpusFramePacket(bytes);
    } else if (bytes.length > 8 && bytes[0] === 0x53 && bytes[1] === 0x55 && bytes[2] === 0x4E && bytes[3] === 0x4C &&
        bytes[4] === 0x4F && bytes[5] === 0x4D && bytes[6] === 0x50 && bytes[7] === 0x33) {
      pushMp3Chunk(bytes.subarray(8));
    } else if (bytes.length > 16 && bytes[0] === 0x53 && bytes[1] === 0x55 && bytes[2] === 0x4E && bytes[3] === 0x4C &&
        bytes[4] === 0x4F && bytes[5] === 0x41 && bytes[6] === 0x44 && bytes[7] === 0x50) {
      if (activeTransport !== 'ws_adpcm') {
        activeTransport = 'ws_adpcm';
        stopMp3Pipeline();
      }
      const decoded = decodeAdpcmPacket(bytes);
      if (decoded && decoded.buffer) {
        if (decoded.sampleRate !== currentInputSampleRate) {
          currentInputSampleRate = decoded.sampleRate;
          syncWorkletConfig();
        }
        playStreamingPcmChunk(decoded.buffer, decoded.sampleRate);
      }
    } else {
      if (currentInputSampleRate !== 48000) {
        currentInputSampleRate = 48000;
        syncWorkletConfig();
      }
      playStreamingPcmChunk(arrayBuffer, 48000);
    }
    const nowUi = performance.now();
    if (nowUi - lastUiPaintMs >= 250) {
      lastUiPaintMs = nowUi;
      updateReceiverConnectionUi();
    }
  }

  function handleServerJsonString(rawJson, fromP2p) {
    lastServerMsgMs = performance.now();
    try {
      const data = JSON.parse(rawJson);
      if (data.type === 'session_expired') {
        closeRtcPeer(false);
        showSessionExpired(data.message || 'This session has expired, please ask the host for a new link');
        return;
      } else if (data.type === 'rtc_offer') {
        if (data.peerId) rtcPeerId = String(data.peerId);
        handleIncomingRtcOffer(data.sdp);
        return;
      } else if (data.type === 'rtc_ice') {
        if (data.candidate) {
          if (rtcPc && rtcPc.remoteDescription) {
            rtcPc.addIceCandidate(data.candidate).catch(() => {});
          } else {
            rtcPendingIce.push(data.candidate);
          }
        }
        return;
      } else if (data.type === 'p2p_ready') {
        return;
      } else if (data.type === 'pong') {
        if (!rtcActive || fromP2p || data.viaP2p) {
          currentPingMs = Math.round(performance.now() - data.clientTime);
          if (nixieLatency) nixieLatency.textContent = currentPingMs;
        }
        if (data.listenersCount !== undefined && nixieListeners) nixieListeners.textContent = data.listenersCount;
      } else if (data.type === 'listeners_count' || data.listenersCount !== undefined) {
        if (nixieListeners && data.listenersCount !== undefined) nixieListeners.textContent = data.listenersCount;
      }

      if (data.type === 'handshake') {
        hostTcpLive = Boolean(data.live);
        lastOpusSeq = null;
        if (data.peerId) rtcPeerId = String(data.peerId);
        if (typeof data.ffmpegAvailable === 'boolean') serverHasFfmpeg = data.ffmpegAvailable;
        if (typeof data.opusAvailable === 'boolean') serverHasOpus = data.opusAvailable;
        if (typeof data.opusBitrate === 'number' && data.opusBitrate >= 32) activeOpusBitrate = data.opusBitrate;
        if (typeof data.cfStatus === 'string') serverCfStatus = data.cfStatus;
        if (typeof data.cfError === 'string') serverCfError = data.cfError;
        if (typeof data.effectiveTransport === 'string' && data.effectiveTransport) {
          let eff = data.effectiveTransport;
          if (eff === 'ws_opus' && (!supportsWebCodecsOpus || opusDecoderFailed)) {
            eff = 'ws_adpcm';
            if (ws && ws.readyState === WebSocket.OPEN) {
              try { ws.send(JSON.stringify({ type: 'register_client', role: 'client', transport: 'ws_adpcm', tier: audioTier })); } catch (_) {}
            }
          }
          activeTransport = eff;
          if (isPcmLikeTransport(activeTransport)) stopMp3Pipeline();
          else startMp3ReceiverPipeline();
        }
        if (data.tier) applyTierFromRemote(data.tier, data.tierLabel);
        if (data.controlState) {
          // Do not double-apply host plugin DSP knobs (pan/lowCut/air/mute/swap) onto already-processed audio!
        }
        updateReceiverConnectionUi();
      } else if (data.type === 'transport_fallback') {
        if (typeof data.ffmpegAvailable === 'boolean') serverHasFfmpeg = data.ffmpegAvailable;
        if (typeof data.opusAvailable === 'boolean') serverHasOpus = data.opusAvailable;
        if (typeof data.opusBitrate === 'number' && data.opusBitrate >= 32) activeOpusBitrate = data.opusBitrate;
        if (typeof data.cfStatus === 'string') serverCfStatus = data.cfStatus;
        if (typeof data.cfError === 'string') serverCfError = data.cfError;
        if (typeof data.transport === 'string' && data.transport) {
          activeTransport = data.transport;
          if (isPcmLikeTransport(activeTransport)) stopMp3Pipeline();
        }
        updateReceiverConnectionUi();
      } else if (data.type === 'tier_update' || data.type === 'tier_changed') {
        if (typeof data.opusBitrate === 'number' && data.opusBitrate >= 32) activeOpusBitrate = data.opusBitrate;
        if (data.tier) applyTierFromRemote(data.tier, data.tierLabel);
      }

      if (data.type === 'daw_telemetry' || data.type === 'daw_update' || data.daw) {
        const daw = data.daw || data;
        if (daw.trackName && inputTrackName) inputTrackName.value = daw.trackName;
        if (daw.bpm !== undefined && dawBpmText) {
          const bpmNum = Number(daw.bpm);
          dawBpmText.textContent = (bpmNum > 10.0) ? bpmNum.toFixed(1) : '--.-';
        }
        if (daw.timeSig && dawTimeSigText) dawTimeSigText.textContent = daw.timeSig;
        if (daw.timecode && dawTimecodeText) dawTimecodeText.textContent = String(daw.timecode).split('.')[0];
        if (daw.key && dawKeyText) dawKeyText.textContent = daw.key || 'NO INPUT';
        if (dawSyncLed) {
          dawSyncLed.style.background = daw.isPlaying ? '#22c55e' : '#f59e0b';
          dawSyncLed.style.boxShadow = daw.isPlaying ? '0 0 8px #22c55e' : '0 0 5px #f59e0b';
        }
        if (data.peakL !== undefined && data.peakL > currentPeakL) currentPeakL = data.peakL;
        if (data.peakR !== undefined && data.peakR > currentPeakR) currentPeakR = data.peakR;
      } else if (data.type === 'voice_state') {
        if (voiceChat) voiceChat.handleState(data);
      } else if (data.type === 'param_change') {
        // Ignore remote param_change broadcasts on listeners so nobody else's knobs affect your ears
        return;
      }
    } catch (_) {}
  }

  function startWebSocket(targetUrl) {
    initAudioContext();
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (connectTimeoutTimer) { clearTimeout(connectTimeoutTimer); connectTimeoutTimer = null; }

    const finalUrl = targetUrl || resolveStreamUrl();
    connectedStreamUrl = finalUrl;
    if (streamUrlField) streamUrlField.value = finalUrl;
    try { localStorage.setItem('sunlo_stream_url', finalUrl); } catch (_) {}

    const wsUrl = getWsUrl(finalUrl);
    console.log('[SUN LO Receiver] Connecting to:', wsUrl);

    if (broadcastBadge) {
      broadcastBadge.textContent = 'CONNECTING...';
      broadcastBadge.classList.remove('live');
    }
    if (rackStatusDot) {
      rackStatusDot.style.background = '#f59e0b';
      rackStatusDot.style.boxShadow = '0 0 6px #f59e0b';
    }

    try {
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
        ws = null;
      }

      const activeWs = new WebSocket(wsUrl);
      ws = activeWs;
      ws.binaryType = 'arraybuffer';

      // 10-second handshake guard so remote client never hangs forever on CONNECTING...
      connectTimeoutTimer = setTimeout(() => {
        if (ws === activeWs && activeWs.readyState === WebSocket.CONNECTING) {
          console.warn('[SUN LO Receiver] WebSocket handshake timed out (10s). Retrying...');
          if (broadcastBadge) broadcastBadge.textContent = 'RETRYING...';
          try { activeWs.close(); } catch (_) {}
        }
      }, 10000);

      activeWs.onopen = () => {
        if (connectTimeoutTimer) { clearTimeout(connectTimeoutTimer); connectTimeoutTimer = null; }
        reconnectAttempts = 0;
        lastServerMsgMs = performance.now();
        isPlaying = true;
        isConnectedAndListening = true;
        if (rackStatusDot) {
          rackStatusDot.style.background = '#22c55e';
          rackStatusDot.style.boxShadow = '0 0 6px #22c55e';
        }
        activeTransport = detectPreferredTransport();
        updateReceiverConnectionUi();
        activeWs.send(JSON.stringify({ type: 'register_client', role: 'client', transport: activeTransport, tier: audioTier }));
        if (!isPcmLikeTransport(activeTransport)) {
          startMp3ReceiverPipeline();
        } else {
          stopMp3Pipeline();
        }

        if (pingInterval) clearInterval(pingInterval);
        pingInterval = setInterval(() => {
          const nowPerf = performance.now();
          // Zombie-socket detection: if nothing arrived from server for 45s while OPEN, force clean reconnect
          if (ws === activeWs && ws.readyState === WebSocket.OPEN && lastServerMsgMs > 0 && (nowPerf - lastServerMsgMs) > 45000) {
            console.warn('[SUN LO Receiver] Connection went silent for 45s — reconnecting cleanly...');
            try { ws.close(); } catch (_) {}
            return;
          }
          if (rtcActive && rtcDc && rtcDc.readyState === 'open') {
            try { rtcDc.send(JSON.stringify({ type: 'ping', clientTime: nowPerf })); } catch (_) {}
          } else if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', clientTime: nowPerf }));
          }
          // Watchdog: recover if MSE audio element stalls or gets paused while audio packets flow
          if (activeTransport === 'ws_mp3' && isConnectedAndListening && audioUnlockedByUser && mp3AudioEl &&
              (performance.now() - lastAudioPacketMs) < 2000) {
            if (mp3AudioEl.paused) {
              mp3AudioEl.play().catch(() => {});
            } else if (mp3AudioEl.buffered && mp3AudioEl.buffered.length > 0) {
              if (Math.abs(mp3AudioEl.currentTime - mp3LastCurrentTime) < 0.005) {
                mp3StallTicks++;
                if (mp3StallTicks === 2) {
                  try {
                    const idx = mp3AudioEl.buffered.length - 1;
                    mp3AudioEl.currentTime = Math.max(mp3AudioEl.buffered.start(idx), mp3AudioEl.buffered.end(idx) - 0.20);
                    mp3AudioEl.play().catch(() => {});
                  } catch (_) {}
                } else if (mp3StallTicks >= 4) {
                  mp3StallTicks = 0;
                  mp3MediaSource = null;
                  mp3SourceBuffer = null;
                  startMp3ReceiverPipeline();
                }
              } else {
                mp3StallTicks = 0;
              }
              mp3LastCurrentTime = mp3AudioEl.currentTime;
            }
          }
          updateReceiverConnectionUi();
        }, 3000);
      };

      activeWs.onmessage = (event) => {
        if (typeof event.data === 'string') {
          handleServerJsonString(event.data, false);
          return;
        }
        if (event.data instanceof ArrayBuffer) {
          handleServerBinaryPacket(event.data);
        }
      };

      activeWs.onerror = () => {
        if (broadcastBadge && !isPlaying) broadcastBadge.textContent = 'LINK ERROR';
      };

      activeWs.onclose = () => {
        if (connectTimeoutTimer) { clearTimeout(connectTimeoutTimer); connectTimeoutTimer = null; }
        closeRtcPeer(false);
        isPlaying = false;
        triggerSessionLive(false);
        if (broadcastBadge && !sessionIsExpired) {
          broadcastBadge.textContent = 'STANDBY';
          broadcastBadge.classList.remove('live');
        }
        if (rackStatusDot && !sessionIsExpired) {
          rackStatusDot.style.background = '#ef4444';
          rackStatusDot.style.boxShadow = '0 0 6px #ef4444';
        }
        if (isConnectedAndListening && !sessionIsExpired) {
          reconnectAttempts++;
          // Jittered fast reconnect prevents 100+ clients thundering-herding Render at once!
          const jitter = Math.floor(Math.random() * 900);
          const waitMs = Math.min(3500, 600 + reconnectAttempts * 450) + jitter;
          if (connectBtnText) connectBtnText.textContent = 'RECONNECTING...';
          reconnectTimer = setTimeout(() => {
            if (isConnectedAndListening && !sessionIsExpired) startWebSocket(connectedStreamUrl);
          }, waitMs);
        }
      };
    } catch (e) {
      console.warn('[SUN LO Receiver] Connection error:', e);
    }
  }

  function disconnectStream() {
    isPlaying = false;
    isConnectedAndListening = false;
    closeRtcPeer(true);
    audioUnlockedByUser = false;
    audioPacketCount = 0;
    mp3StallTicks = 0;
    fallbackPendingChunks = [];
    fallbackPendingBytes = 0;
    mp3Queue = [];
    if (mp3AudioEl) {
      try { mp3AudioEl.pause(); mp3AudioEl.removeAttribute('src'); mp3AudioEl.load(); } catch (_) {}
    }
    revokeMp3ObjectUrl();
    mp3MediaSource = null;
    mp3SourceBuffer = null;
    if (audioWorkletNode && audioWorkletReady) {
      try { audioWorkletNode.port.postMessage({ type: 'reset' }); } catch (_) {}
    }
    if (opusDecoder && opusDecoder.state !== 'closed') {
      try { opusDecoder.close(); } catch (_) {}
      opusDecoder = null;
      opusPacketTsUs = 0;
    }
    if (ws) {
      ws.onclose = null;
      ws.close();
      ws = null;
    }
    if (pingInterval) {
      clearInterval(pingInterval);
      pingInterval = null;
    }
    triggerSessionLive(false);
    if (broadcastBadge) {
      broadcastBadge.textContent = 'STANDBY';
      broadcastBadge.classList.remove('live');
    }
    if (rackStatusDot) {
      rackStatusDot.style.background = '#64748b';
      rackStatusDot.style.boxShadow = 'none';
    }
    if (connectBoxLens) connectBoxLens.classList.remove('live-active');
    if (btnConnectStream) btnConnectStream.classList.remove('connected');
    if (connectBtnText) connectBtnText.textContent = 'CONNECT';
  }

  // -------------------------------------------------------------------------
  // 4. Low-Latency Jitter Buffer Playout & Peak Extraction
  // -------------------------------------------------------------------------
  function playStreamingPcmChunk(arrayBuffer, inputRate) {
    const sampleRate = (typeof inputRate === 'number' && inputRate >= 8000) ? inputRate : currentInputSampleRate;
    const int16 = new Int16Array(arrayBuffer);
    const numFrames = (int16.length >> 1);
    if (numFrames <= 0) return;

    // Extract peak meters even while AudioContext awaits gesture unlock
    let maxSampleL = 0;
    let maxSampleR = 0;
    const step = numFrames > 128 ? 2 : 1;
    for (let i = 0; i < numFrames; i += step) {
      const sL = Math.abs(int16[i * 2] / 32768.0);
      const sR = Math.abs(int16[i * 2 + 1] / 32768.0);
      if (sL > maxSampleL) maxSampleL = sL;
      if (sR > maxSampleR) maxSampleR = sR;
    }

    if (maxSampleL > currentPeakL) currentPeakL = maxSampleL;
    if (maxSampleR > currentPeakR) currentPeakR = maxSampleR;
    if (maxSampleL > 0.003 || maxSampleR > 0.003) {
      triggerSessionLive(true);
    }

    if (!audioCtx) return;
    if (audioCtx.state !== 'running') {
      if (audioUnlockedByUser && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      // Do not queue stale PCM frames while AudioContext awaits user gesture unlock
      return;
    }

    // Preferred path: sample-accurate AudioWorklet ring buffer (zero scheduling drift or gaps)
    if (audioWorkletReady && audioWorkletNode) {
      try {
        audioWorkletNode.port.postMessage(arrayBuffer, [arrayBuffer]);
      } catch (_) {}
      return;
    }

    if (!masterGain) return;

    // Secure-context fallback (plain http:// LAN): coalesce into >= 40ms AudioBuffer chunks
    fallbackPendingChunks.push(new Uint8Array(arrayBuffer));
    fallbackPendingBytes += arrayBuffer.byteLength;
    if (fallbackPendingBytes < 7680) return; // < 40ms @ 48kHz stereo 16-bit

    const merged = new Uint8Array(fallbackPendingBytes);
    let offset = 0;
    for (const part of fallbackPendingChunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    fallbackPendingChunks = [];
    fallbackPendingBytes = 0;

    const pcm = new Int16Array(merged.buffer);
    const mergedFrames = (pcm.length >> 1);
    if (mergedFrames <= 0) return;

    const buffer = audioCtx.createBuffer(2, mergedFrames, sampleRate);
    const leftCh = buffer.getChannelData(0);
    const rightCh = buffer.getChannelData(1);

    for (let i = 0; i < mergedFrames; i++) {
      let sL = pcm[i * 2] / 32768.0;
      let sR = pcm[i * 2 + 1] / 32768.0;

      if (isSwapChannels) { const tmp = sL; sL = sR; sR = tmp; }
      if (isPhaseInverted) { sR = -sR; }
      if (isMonoCheck) { const monoSum = (sL + sR) * 0.5; sL = monoSum; sR = monoSum; }
      if (isMuteL) sL = 0.0;
      if (isMuteR) sR = 0.0;

      leftCh[i] = sL;
      rightCh[i] = sR;
    }

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(inputTrimGain);

    const now = audioCtx.currentTime;
    const isRemote = window.location.protocol === 'https:' || (window.location.hostname !== '127.0.0.1' && window.location.hostname !== 'localhost');
    const leadTime = Math.max(0.060, jitterBufferMs / 1000.0);
    const underrunLead = isRemote ? leadTime : 0.045;
    if (nextPlayTime < now) {
      nextPlayTime = now + underrunLead;
    } else if (nextPlayTime > now + leadTime * 3.5) {
      nextPlayTime = now + leadTime;
    }
    src.start(nextPlayTime);
    nextPlayTime += buffer.duration;
  }

  // -------------------------------------------------------------------------
  // 5. Two-Way Stream Option Remote Control (Client Controls Plugin Transfer)
  // -------------------------------------------------------------------------
  function applyTierFromRemote(newTier, tierLabel) {
    if (!newTier) return;
    audioTier = newTier;
    presetTiles.forEach((tile) => {
      const engine = tile.getAttribute('data-engine') || 'realtime';
      tile.classList.toggle('active', engine === newTier);
    });
    updateSampleRateTag(newTier, tierLabel);
    console.log(`[SUN LO Receiver] Stream option set to: ${newTier.toUpperCase()}`);
  }

  function clientRequestTierChange(newTier) {
    if (!newTier) return;
    audioTier = newTier;
    presetTiles.forEach((tile) => {
      const engine = tile.getAttribute('data-engine') || 'realtime';
      tile.classList.toggle('active', engine === newTier);
    });
    updateSampleRateTag(newTier);

    // Notify server to switch stream transfer mode and broadcast to plugin
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'client_set_tier',
        tier: newTier
      }));
      console.log(`[SUN LO Receiver] Sent stream option request: ${newTier.toUpperCase()} to plugin.`);
    }
    // Switch cleanly from lossless PCM to MP3 if client switches down on LAN
    const nextTransport = detectPreferredTransport();
    if (nextTransport !== activeTransport) {
      activeTransport = nextTransport;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: 'register_client', role: 'client', transport: activeTransport, tier: newTier })); } catch (_) {}
      }
      if (!isPcmLikeTransport(activeTransport)) {
        startMp3ReceiverPipeline();
      } else {
        stopMp3Pipeline();
      }
    }

    // Also send via REST API fallback with session ID!
    try {
      fetch('/api/tier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: newTier, session: currentSessionId || 'default' })
      }).catch(() => {});
    } catch (_) {}
  }

  presetTiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      initAudioContext();
      const targetTier = tile.getAttribute('data-engine') || 'realtime';
      clientRequestTierChange(targetTier);
    });
  });

  // -------------------------------------------------------------------------
  // 6. Photorealistic Rotary Knobs (Frictionless Dragging, Never Freezes)
  // -------------------------------------------------------------------------
  function bindRotaryKnob(el, readoutEl, minVal, maxVal, defaultVal, formatFn, onVal, paramId) {
    if (!el) return null;
    let isDragging = false;
    let startY = 0;
    let currentVal = defaultVal;

    function updateUi(val, fireCallback = true) {
      const clamped = Math.max(minVal, Math.min(maxVal, val));
      currentVal = clamped;
      el.setAttribute('data-val', clamped.toFixed(2));
      const ratio = (clamped - minVal) / (maxVal - minVal);
      const angle = -140 + ratio * 280;

      // Real-World Lighting Physics & Fluted Knurl Mechanics:
      // When the knob turns, the curvy fluted scalloped ring, the spun dish,
      // and the pointer notch all rotate synchronously in real physics!
      el.style.transform = `rotate(${angle.toFixed(1)}deg)`;

      if (readoutEl) {
        readoutEl.textContent = formatFn ? formatFn(clamped) : clamped.toFixed(1);
      }
      if (onVal) {
        onVal(clamped, fireCallback);
      }
      if (fireCallback) {
        dispatchParamChange(paramId, clamped);
      }
    }

    function getEventY(e) {
      if (e.touches && e.touches.length > 0) return e.touches[0].clientY;
      if (e.changedTouches && e.changedTouches.length > 0) return e.changedTouches[0].clientY;
      return e.clientY || 0;
    }

    function onPointerDown(e) {
      if (e.type === 'mousedown' && e.button !== 0) return;
      initAudioContext();
      isDragging = true;
      startY = getEventY(e);
      document.body.classList.add('knob-dragging');

      window.addEventListener('mousemove', onPointerMove, { passive: false });
      window.addEventListener('mouseup', onPointerUp);
      window.addEventListener('touchmove', onPointerMove, { passive: false });
      window.addEventListener('touchend', onPointerUp);
      window.addEventListener('touchcancel', onPointerUp);
      if (e.cancelable) e.preventDefault();
    }

    function onPointerMove(e) {
      if (!isDragging) return;
      if (e.cancelable) e.preventDefault();
      const clientY = getEventY(e);
      const dy = startY - clientY;
      startY = clientY;
      const range = maxVal - minVal;
      const step = range / 140.0;
      updateUi(currentVal + dy * step, true);
    }

    function onPointerUp() {
      if (isDragging) {
        isDragging = false;
        document.body.classList.remove('knob-dragging');
        window.removeEventListener('mousemove', onPointerMove);
        window.removeEventListener('mouseup', onPointerUp);
        window.removeEventListener('touchmove', onPointerMove);
        window.removeEventListener('touchend', onPointerUp);
        window.removeEventListener('touchcancel', onPointerUp);
      }
    }

    el.addEventListener('mousedown', onPointerDown);
    el.addEventListener('touchstart', onPointerDown, { passive: false });

    // Double-click to reset to default factory calibration
    el.addEventListener('dblclick', (e) => {
      e.preventDefault();
      initAudioContext();
      updateUi(defaultVal, true);
    });

    // Wheel adjustment
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      initAudioContext();
      const range = maxVal - minVal;
      const step = (range * 0.02) * (e.deltaY < 0 ? 1 : -1);
      updateUi(currentVal + step, true);
    }, { passive: false });

    updateUi(defaultVal, false);
    return { setVal: (v, fire = true) => updateUi(v, fire), getVal: () => currentVal };
  }

  // Bind receiver knobs
  const ctrlLowCut = bindRotaryKnob(knobLowCut, valLowCut, 20, 400, 20, (v) => v <= 22 ? 'FLAT' : `${Math.round(v)} Hz`, (v) => {
    lowCutFreq = v;
    if (lowCutFilter && audioCtx) {
      lowCutFilter.frequency.setValueAtTime(v, audioCtx.currentTime);
    }
  }, 'lowCut');

  const ctrlBuffer = bindRotaryKnob(knobBuffer, valBuffer, 20, 600, isRemoteHost ? 130 : 60, (v) => `${Math.round(v)} ms`, (v, fromUser) => {
    jitterBufferMs = Math.round(v);
    if (fromUser === true) userAdjustedBuffer = true;
    syncWorkletConfig();
  }, 'bufferMs');

  const ctrlAirTone = bindRotaryKnob(knobAirTone, valAirTone, -6, 6, 0, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`, (v) => {
    airToneDb = v;
    if (airToneFilter && audioCtx) {
      airToneFilter.gain.setValueAtTime(v, audioCtx.currentTime);
    }
  }, 'airTone');

  const ctrlPan = bindRotaryKnob(knobPan, valPan, -50, 50, 0, (v) => Math.abs(v) < 1 ? 'CENTER' : (v < 0 ? `L ${Math.abs(Math.round(v))}` : `R ${Math.round(v)}`), (v) => {
    panPos = v / 50.0;
    if (pannerNode && audioCtx) {
      pannerNode.pan.setValueAtTime(panPos, audioCtx.currentTime);
    }
  }, 'pan');

  const ctrlReturn = bindRotaryKnob(trackReturn, valFaderLevel, 0, 1.0, 0.75, (v) => {
    const db = (v - 0.75) * 40.0;
    return v <= 0.01 ? '-oo' : `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
  }, (v) => {
    faderReturn = v;
    if (masterGain && audioCtx) {
      const vol = Math.pow(v, 2.5) * 1.5;
      masterGain.gain.setValueAtTime(vol, audioCtx.currentTime);
    }
    syncDirectMp3Volume();
  }, 'faderReturn');

  // Push Buttons
  if (togglePad) {
    togglePad.addEventListener('click', () => {
      isPadActive = !isPadActive;
      togglePad.classList.toggle('active', isPadActive);
      if (inputTrimGain && audioCtx) {
        const padMult = isPadActive ? 0.1 : 1.0;
        inputTrimGain.gain.setValueAtTime(Math.pow(10, inputTrimDb / 20.0) * padMult, audioCtx.currentTime);
      }
      syncDirectMp3Volume();
    });
  }

  if (toggleLowLatency) {
    toggleLowLatency.addEventListener('click', () => {
      if (ctrlBuffer) ctrlBuffer.setVal(40);
    });
  }

  if (btnSnapDefaultPreamp) {
    btnSnapDefaultPreamp.addEventListener('click', () => {
      btnSnapDefaultPreamp.classList.add('active');
      if (ctrlLowCut) ctrlLowCut.setVal(20);
      if (ctrlBuffer) ctrlBuffer.setVal(100);
      if (ctrlAirTone) ctrlAirTone.setVal(0);
      if (ctrlPan) ctrlPan.setVal(0);
      setTimeout(() => btnSnapDefaultPreamp.classList.remove('active'), 250);
    });
  }

  // Monitor Section Buttons (Mute L, Mute R, Mono, Phase Invert, Swap Channels)
  if (btnMuteL) {
    btnMuteL.addEventListener('click', () => {
      unlockAudioEngine();
      isMuteL = !isMuteL;
      btnMuteL.classList.toggle('active', isMuteL);
      if (gainL && audioCtx) gainL.gain.setValueAtTime(isMuteL ? 0.0 : 1.0, audioCtx.currentTime);
      syncWorkletConfig();
      dispatchParamChange('muteL', isMuteL ? 1.0 : 0.0);
    });
  }

  if (btnMuteR) {
    btnMuteR.addEventListener('click', () => {
      unlockAudioEngine();
      isMuteR = !isMuteR;
      btnMuteR.classList.toggle('active', isMuteR);
      if (gainR && audioCtx) gainR.gain.setValueAtTime(isMuteR ? 0.0 : 1.0, audioCtx.currentTime);
      syncWorkletConfig();
      dispatchParamChange('muteR', isMuteR ? 1.0 : 0.0);
    });
  }

  if (btnQuickMono) {
    btnQuickMono.addEventListener('click', () => {
      unlockAudioEngine();
      isMonoCheck = !isMonoCheck;
      btnQuickMono.classList.toggle('active', isMonoCheck);
      syncWorkletConfig();
      dispatchParamChange('monoCheck', isMonoCheck ? 1.0 : 0.0);
    });
  }

  if (togglePhaseRight) {
    togglePhaseRight.addEventListener('click', () => {
      unlockAudioEngine();
      isPhaseInverted = !isPhaseInverted;
      togglePhaseRight.classList.toggle('active', isPhaseInverted);
      syncWorkletConfig();
      dispatchParamChange('phaseInvert', isPhaseInverted ? 1.0 : 0.0);
    });
  }

  if (btnSwapChannels) {
    btnSwapChannels.addEventListener('click', () => {
      unlockAudioEngine();
      isSwapChannels = !isSwapChannels;
      btnSwapChannels.classList.toggle('active', isSwapChannels);
      syncWorkletConfig();
      dispatchParamChange('swapChannels', isSwapChannels ? 1.0 : 0.0);
    });
  }

  // Prominent Incandescent Glowing CONNECT Button Action
  if (btnConnectStream) {
    btnConnectStream.addEventListener('click', async () => {
      if (sessionIsExpired) return;
      const wsOpen = ws && ws.readyState === WebSocket.OPEN;
      const wsConnecting = ws && ws.readyState === WebSocket.CONNECTING;
      const wasUiConnected = btnConnectStream.classList.contains('connected');

      await unlockAudioEngine();

      // Toggle disconnect ONLY when the button itself was already in CONNECTED // LIVE state
      if (wasUiConnected && isConnectedAndListening && wsOpen) {
        disconnectStream();
        return;
      }

      // If WebSocket is already auto-connected and user clicked CLICK TO HEAR AUDIO, stay live & play immediately
      if (wsOpen && isConnectedAndListening) {
        if (!isPcmLikeTransport(activeTransport) && mp3AudioEl && mp3AudioEl.paused) {
          syncDirectMp3Volume();
          try { mp3AudioEl.play().catch(() => {}); } catch (_) {}
        }
        updateReceiverConnectionUi();
        return;
      }

      // If WebSocket handshake is already connecting, keep it alive instead of resetting the socket
      if (wsConnecting && isConnectedAndListening) {
        if (connectBtnText) connectBtnText.textContent = 'CONNECTING...';
        return;
      }

      // Read target URL from field
      let target = (streamUrlField && streamUrlField.value.trim()) || '';
      if (!target) {
        if (window.AndroidBridge) {
          try {
            const clip = window.AndroidBridge.getClipboardText();
            if (clip && (clip.includes('http') || clip.includes('ws'))) target = clip.trim();
          } catch (_) {}
        }
        if (!target) target = resolveStreamUrl();
      }

      if (streamUrlField) streamUrlField.value = target;
      if (connectBtnText) connectBtnText.textContent = 'CONNECTING...';
      if (connectBoxLens) connectBoxLens.classList.add('live-active');

      startWebSocket(target);
    });
  }

  if (streamUrlField) {
    streamUrlField.addEventListener('paste', () => {
      setTimeout(() => {
        const val = streamUrlField.value.trim();
        if (val) localStorage.setItem('sunlo_stream_url', val);
      }, 50);
    });

    streamUrlField.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (btnConnectStream) btnConnectStream.click();
      }
    });
  }

  // Handle incoming links dispatched from Android intent or external postMessage
  window.handleIncomingLink = function (url) {
    if (url && url.trim()) {
      const clean = url.trim();
      if (streamUrlField) streamUrlField.value = clean;
      localStorage.setItem('sunlo_stream_url', clean);
      if (btnConnectStream) btnConnectStream.click();
    }
  };

  // -------------------------------------------------------------------------
  // 7. Authentic Vintage Galvanometer Analog VU Movement (ANSI C16.5)
  // -------------------------------------------------------------------------
  const VU_ANGLES = [
    { vu: -20, deg: -62.0 },
    { vu: -15, deg: -50.0 },
    { vu: -10, deg: -38.0 },
    { vu: -7,  deg: -26.0 },
    { vu: -5,  deg: -15.0 },
    { vu: -3,  deg: -3.0 },
    { vu: -2,  deg: 4.0 },
    { vu: -1,  deg: 11.0 },
    { vu: 0,   deg: 18.0 },
    { vu: 1,   deg: 28.0 },
    { vu: 2,   deg: 38.0 },
    { vu: 3,   deg: 48.0 }
  ];

  function calcTargetVuAngle(linearPeak) {
    if (linearPeak <= 0.0001) return -63.0;
    const db = 20.0 * Math.log10(Math.max(linearPeak, 0.00001));
    const vu = db + 18.0;
    if (vu <= -20.0) return -62.0;
    if (vu >= 3.0) return 48.0;
    for (let i = 0; i < VU_ANGLES.length - 1; i++) {
      const p1 = VU_ANGLES[i];
      const p2 = VU_ANGLES[i + 1];
      if (vu >= p1.vu && vu <= p2.vu) {
        const frac = (vu - p1.vu) / (p2.vu - p1.vu);
        return p1.deg + frac * (p2.deg - p1.deg);
      }
    }
    return -62.0;
  }

  let vuDataL = null;
  let vuDataR = null;

  function animateMeters() {
    requestAnimationFrame(animateMeters);

    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.005, (now - lastFrameTime) / 1000.0));
    lastFrameTime = now;

    // Decay the target peaks with 100ms release envelope
    currentPeakL *= Math.exp(-dt / 0.10);
    currentPeakR *= Math.exp(-dt / 0.10);

    // Read Web Audio analyser levels (zero GC allocations)
    if (analyserLeft && analyserRight && isPlaying) {
      if (!vuDataL || vuDataL.length !== analyserLeft.frequencyBinCount) {
        vuDataL = new Float32Array(analyserLeft.frequencyBinCount);
        vuDataR = new Float32Array(analyserRight.frequencyBinCount);
      }
      analyserLeft.getFloatTimeDomainData(vuDataL);
      analyserRight.getFloatTimeDomainData(vuDataR);

      let sumL = 0;
      let sumR = 0;
      for (let i = 0; i < vuDataL.length; i++) {
        sumL += vuDataL[i] * vuDataL[i];
        sumR += vuDataR[i] * vuDataR[i];
      }
      const rmsL = Math.sqrt(sumL / vuDataL.length) * 2.8;
      const rmsR = Math.sqrt(sumR / vuDataR.length) * 2.8;
      if (rmsL > currentPeakL) currentPeakL = rmsL;
      if (rmsR > currentPeakR) currentPeakR = rmsR;
    }

    const targetL = calcTargetVuAngle(currentPeakL);
    const targetR = calcTargetVuAngle(currentPeakR);

    // Left galvanometer spring-mass-damping integration
    const forceL = GALV_K * (targetL - needleAngleL);
    const dampL = -GALV_B * needleVelocityL;
    const accL = (forceL + dampL) / GALV_M;
    needleVelocityL += accL * dt;
    needleAngleL += needleVelocityL * dt;

    // Right galvanometer spring-mass-damping integration
    const forceR = GALV_K * (targetR - needleAngleR);
    const dampR = -GALV_B * needleVelocityR;
    const accR = (forceR + dampR) / GALV_M;
    needleVelocityR += accR * dt;
    needleAngleR += needleVelocityR * dt;

    // Mechanical bumper stop pegs at -63.0 deg and +49.0 deg (wide panoramic bounce)
    if (needleAngleL < -63.0) { needleAngleL = -63.0; needleVelocityL = -0.15 * needleVelocityL; }
    if (needleAngleL > 49.0)  { needleAngleL = 49.0;  needleVelocityL = -0.15 * needleVelocityL; }
    if (needleAngleR < -63.0) { needleAngleR = -63.0; needleVelocityR = -0.15 * needleVelocityR; }
    if (needleAngleR > 49.0)  { needleAngleR = 49.0;  needleVelocityR = -0.15 * needleVelocityR; }

    if (needleLeft)  needleLeft.setAttribute('transform', `rotate(${needleAngleL.toFixed(2)}, 160, 152)`);
    if (needleRight) needleRight.setAttribute('transform', `rotate(${needleAngleR.toFixed(2)}, 160, 152)`);

    // Keep session lamp warmed during active playback
    if (isPlaying && (currentPeakL > 0.003 || currentPeakR > 0.003)) {
      triggerSessionLive(true);
    }
  }

  // -------------------------------------------------------------------------
  // 8. Launch Systems & Session Validity Check
  // -------------------------------------------------------------------------
  const bootStatus = (typeof window !== 'undefined' && window.__SUNLO_BOOT_STATUS__) ? window.__SUNLO_BOOT_STATUS__ : null;
  if (bootStatus && typeof bootStatus.ffmpegAvailable === 'boolean') {
    serverHasFfmpeg = bootStatus.ffmpegAvailable;
  }
  if (bootStatus && typeof bootStatus.opusAvailable === 'boolean') {
    serverHasOpus = bootStatus.opusAvailable;
  }
  if (!currentSessionId && bootStatus && bootStatus.sessionId) {
    currentSessionId = bootStatus.sessionId;
  }

  const initialUrl = resolveStreamUrl();
  if (streamUrlField) streamUrlField.value = initialUrl;

  if (bootStatus && bootStatus.expired) {
    showSessionExpired(bootStatus.message || 'This session has expired, please ask the host for a new link');
  } else if (bootStatus && window.location.host && window.location.protocol !== 'file:') {
    startWebSocket(initialUrl);
  } else if (currentSessionId) {
    if (window.location.host && window.location.protocol !== 'file:') {
      startWebSocket(initialUrl);
    }
    fetch(`/api/session/status?session=${encodeURIComponent(currentSessionId)}`)
      .then(res => res.json())
      .then(data => {
        if (data && data.expired) {
          showSessionExpired(data.message || 'This session has expired, please ask the host for a new link');
        }
      })
      .catch(() => {});
  } else if (window.location.host && window.location.protocol !== 'file:') {
    fetch('/api/session/status')
      .then(res => res.json())
      .then(data => {
        if (data && data.success && data.sessionId) {
          currentSessionId = data.sessionId;
          const updated = resolveStreamUrl();
          if (streamUrlField) streamUrlField.value = updated;
          startWebSocket(updated);
        } else {
          startWebSocket(initialUrl);
        }
      })
      .catch(() => {
        startWebSocket(initialUrl);
      });
  }

  // Unlock AudioContext & media element on first user click/tap outside #btnConnectStream
  const oneTimeAudioUnlock = (ev) => {
    if (ev && ev.target && typeof ev.target.closest === 'function' && ev.target.closest('#btnConnectStream')) {
      return;
    }
    const needMp3Play = (!isPcmLikeTransport(activeTransport) && mp3AudioEl && mp3AudioEl.paused);
    if (!audioUnlockedByUser || (audioCtx && audioCtx.state === 'suspended') || needMp3Play) {
      unlockAudioEngine();
    }
  };
  document.addEventListener('pointerdown', oneTimeAudioUnlock, { passive: true });
  document.addEventListener('keydown', oneTimeAudioUnlock, { passive: true });

  // Dismiss button for expired alert
  const btnDismissExpired = document.getElementById('btnDismissExpired');
  if (btnDismissExpired) {
    btnDismissExpired.addEventListener('click', () => {
      const modal = document.getElementById('sessionExpiredModal');
      if (modal) modal.style.display = 'none';
    });
  }

  applyStreamScale(currentStreamScale);
  window.addEventListener('resize', () => applyStreamScale(currentStreamScale));
  window.addEventListener('DOMContentLoaded', () => applyStreamScale(currentStreamScale));

  const voiceChat = (window.SunLoVoiceChat && typeof window.SunLoVoiceChat.create === 'function')
    ? window.SunLoVoiceChat.create({
        role: 'listener',
        getWs: getVoiceTransport,
        getAudioContext: () => audioCtx,
        onDuck: (active) => {
          if (outputTrimGain && audioCtx) {
            // Smooth studio talkback auto-duck (-8 dB on music while host speaks)
            const target = active ? 0.38 : 1.0;
            outputTrimGain.gain.setTargetAtTime(target, audioCtx.currentTime, active ? 0.04 : 0.16);
          }
        }
      })
    : null;

  window.addEventListener('online', () => {
    if (isConnectedAndListening && !sessionIsExpired && (!ws || ws.readyState !== WebSocket.OPEN)) {
      startWebSocket(connectedStreamUrl);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isConnectedAndListening && !sessionIsExpired && (!ws || ws.readyState !== WebSocket.OPEN)) {
      startWebSocket(connectedStreamUrl);
    }
  });

  animateMeters();

})();
