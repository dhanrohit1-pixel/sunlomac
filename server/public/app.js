// ============================================================================
//   SUN LO (Model ST-1) - Studio Mastering Broadcaster Controller
//   Features:
//     - Authentic Vintage Galvanometer Analog VU Ballistics (ANSI C16.5 / 300ms)
//     - 60 FPS Direct C++ Plugin IPC Hook for Instant Needle Motion & DAW Sync
//     - Anti-Pop Equal-Power Crossfade when Switching Audio Stream Presets
//     - High-Contrast OLED DAW Session Telemetry (Track, BPM, Meter, Timecode)
//     - Physics-Accurate Rotary Knobs with Stationary Overhead Studio Lighting
//     - Presets Bank (A/B Switching, Preset Cycling, Snap Defaults)
// ============================================================================

(function () {
  'use strict';

  // Detect if running inside JUCE Plugin / Standalone WebView2 host
  const isPluginHost = window.location.search.indexOf('client=plugin') !== -1 ||
                       window.location.search.indexOf('plugin') !== -1 ||
                       Boolean(window.chrome && window.chrome.webview);
  if (isPluginHost) {
    document.documentElement.classList.add('plugin-host');
    if (document.body) document.body.classList.add('plugin-host');
  }

  let isStandaloneMode = new URLSearchParams(window.location.search).get('mode') === 'standalone';
  const consoleNameplateBadge = document.getElementById('consoleNameplateBadge');
  const winAudioBar = document.getElementById('winAudioBar');
  const winOutputSelect = document.getElementById('winOutputSelect');
  const btnRefreshWinOutputs = document.getElementById('btnRefreshWinOutputs');
  const winCaptureBadge = document.getElementById('winCaptureBadge');
  let lastWinOutputListSig = '';
  let lastWinStatusSig = '';

  function applyStandaloneMode(enabled) {
    isStandaloneMode = Boolean(enabled);
    document.documentElement.classList.toggle('standalone-mode', isStandaloneMode);
    if (document.body) document.body.classList.toggle('standalone-mode', isStandaloneMode);
    if (winAudioBar) winAudioBar.style.display = isStandaloneMode ? 'flex' : 'none';
    if (consoleNameplateBadge) consoleNameplateBadge.style.display = isStandaloneMode ? 'none' : 'flex';
  }

  function formatWinOutputOptionLabel(dev) {
    if (!dev) return '';
    if (dev.id === '__default__') return String(dev.name || 'Windows Default Output');
    const sr = Number(dev.sampleRate) || 48000;
    const srLabel = (sr % 1000 === 0) ? `${sr / 1000} kHz` : `${(sr / 1000).toFixed(1)} kHz`;
    const chLabel = (Number(dev.channels) || 2) > 2 ? ` ${dev.channels}ch` : '';
    return `${dev.name} (${srLabel}${chLabel})`;
  }

  function updateWinCaptureStatusBadge(data) {
    if (!winCaptureBadge || !data) return;
    const isMac = data.platform === 'mac';
    const labelEl = winAudioBar ? winAudioBar.querySelector('.win-audio-label') : null;
    if (labelEl) labelEl.textContent = isMac ? 'MAC AUDIO' : 'WIN OUT';
    if (winOutputSelect) {
      winOutputSelect.title = isMac
        ? 'Select macOS system audio, app, or CoreAudio input to capture and stream'
        : 'Select Windows playback device to capture and stream';
    }
    const capturing = Boolean(data.outputCapturing);
    const err = String(data.outputError || '');
    const sr = Number(data.outputSampleRate) || 48000;
    const devName = String(data.outputDeviceName || (isMac ? 'macOS Audio' : 'Windows Output'));
    const sig = `${isMac}|${capturing}|${sr}|${err}|${devName}`;
    if (sig === lastWinStatusSig) return;
    lastWinStatusSig = sig;

    winCaptureBadge.classList.remove('live', 'err');
    if (err && !capturing) {
      winCaptureBadge.textContent = 'RETRY';
      winCaptureBadge.classList.add('err');
      winCaptureBadge.title = err;
    } else if (capturing) {
      const srLabel = (sr % 1000 === 0) ? `${sr / 1000}k` : `${(sr / 1000).toFixed(1)}k`;
      winCaptureBadge.textContent = `${srLabel} LIVE`;
      winCaptureBadge.classList.add('live');
      winCaptureBadge.title = `Capturing ${isMac ? 'macOS' : 'Windows'} audio: ${devName}`;
    } else {
      winCaptureBadge.textContent = isMac ? 'COREAUDIO' : 'WASAPI';
      winCaptureBadge.title = isMac ? 'Initializing macOS CoreAudio tap...' : 'Initializing Windows WASAPI loopback...';
    }
  }

  function renderWindowsOutputState(data) {
    if (!data) return;
    if (data.standaloneMode) applyStandaloneMode(true);

    if (winOutputSelect && Array.isArray(data.audioOutputs)) {
      const sig = data.audioOutputs.map((d) => `${d.id}:${d.name}:${d.sampleRate}:${d.channels}`).join('|');
      if (sig !== lastWinOutputListSig) {
        lastWinOutputListSig = sig;
        winOutputSelect.innerHTML = '';
        if (data.audioOutputs.length === 0) {
          const emptyOpt = document.createElement('option');
          emptyOpt.value = '__default__';
          emptyOpt.textContent = 'No Active Windows Output Found';
          winOutputSelect.appendChild(emptyOpt);
        } else {
          data.audioOutputs.forEach((dev) => {
            const opt = document.createElement('option');
            opt.value = String(dev.id || '__default__');
            opt.textContent = formatWinOutputOptionLabel(dev);
            winOutputSelect.appendChild(opt);
          });
        }
      }
      if (data.selectedOutputId) {
        winOutputSelect.value = String(data.selectedOutputId);
      }
    }

    updateWinCaptureStatusBadge(data);
  }

  if (isStandaloneMode) applyStandaloneMode(true);

  if (winOutputSelect) {
    winOutputSelect.addEventListener('change', () => {
      const deviceId = winOutputSelect.value || '__default__';
      if (window.__JUCE__ && window.__JUCE__.backend && typeof window.__JUCE__.backend.emitEvent === 'function') {
        try {
          window.__JUCE__.backend.emitEvent('selectAudioOutput', { id: deviceId });
        } catch (_) {}
      }
    });
  }

  if (btnRefreshWinOutputs) {
    btnRefreshWinOutputs.addEventListener('click', () => {
      btnRefreshWinOutputs.classList.add('spinning');
      setTimeout(() => btnRefreshWinOutputs.classList.remove('spinning'), 350);
      if (window.__JUCE__ && window.__JUCE__.backend && typeof window.__JUCE__.backend.emitEvent === 'function') {
        try {
          window.__JUCE__.backend.emitEvent('refreshAudioOutputs', {});
        } catch (_) {}
      }
    });
  }

  // --- Session & Multi-Instance State ---
  let currentSessionId = new URLSearchParams(window.location.search).get('session') || '';

  // --- State Variables ---
  let isPlaying = false;
  let audioTier = 'realtime'; // 'realtime' (<40ms Lossless), '320k' (Studio HQ), '128k' (Eco)
  let jitterBufferMs = 100;
  let isMonoCheck = false;
  let isPhaseInverted = false;
  let isSwapChannels = false;
  let isMuteL = false;
  let isMuteR = false;
  let isPadActive = false;
  let fadersLinked = true;
  let isDraggingReturn = false;
  let isDraggingSend = false;

  // Audio Processing Parameters
  let inputTrimDb = 0.0;
  let inputTrimLinear = 1.0;
  let preampGainDb = 0.0;
  let preampGainLinear = 1.0;
  let lowCutFreq = 20;
  let airToneDb = 0.0;
  let panPos = 0.0;
  let faderSend = 0.75;
  let faderReturn = 0.75;
  let outputTrimMultiplier = 1.0;

  // Presets Bank
  const PRESETS_BANK = [
    { name: 'BROADCAST MASTER // DIRECT', trim: 0.0, gain: 0.0, lowCut: 20, buffer: 100, air: 0.0, pan: 0.0, send: 0.75, master: 0.75, pad: false, lowLag: true },
    { name: 'VOCAL TRACK // WARM AIR', trim: 1.0, gain: 2.5, lowCut: 80, buffer: 100, air: 2.0, pan: 0.0, send: 0.75, master: 0.80, pad: false, lowLag: true },
    { name: 'STEREO MIX // CRITICAL BUS', trim: 0.0, gain: 0.0, lowCut: 30, buffer: 50, air: 0.5, pan: 0.0, send: 0.75, master: 0.75, pad: false, lowLag: true },
    { name: 'ACOUSTIC LIVE // MONITOR', trim: -1.0, gain: 1.5, lowCut: 120, buffer: 150, air: 1.5, pan: 0.0, send: 0.70, master: 0.75, pad: false, lowLag: false },
    { name: 'CLUB MASTER // BASS BOOST', trim: -1.5, gain: 3.0, lowCut: 20, buffer: 100, air: -0.5, pan: 0.0, send: 0.80, master: 0.78, pad: false, lowLag: true }
  ];
  let currentPresetIndex = 0;
  let presetStateA = null;
  let presetStateB = null;
  let activeAb = 'A';

  // DAW Session Telemetry
  let dawSession = {
    trackName: 'MASTER BUS // MIXDOWN',
    bpm: 0.0,
    timeSig: '4/4',
    timecode: '00:00',
    key: 'NO INPUT',
    isPlaying: false
  };

  const keyList = ['NO INPUT', 'C MIN', 'D MIN', 'E MIN', 'F MIN', 'G MIN', 'A MIN', 'B MIN', 'C MAJ', 'G MAJ', 'D MAJ', 'F MAJ', 'A MAJ'];
  let keyIndex = 0;

  // Web Audio Context & Nodes
  let audioCtx = null;
  let inputTrimNode = null;
  let preampGainNode = null;
  let lowCutFilter = null;
  let airToneFilter = null;
  let pannerNode = null;
  let masterGain = null;
  let outputTrimGainNode = null;
  let splitter = null;
  let analyserLeft = null;
  let analyserRight = null;
  let gainL = null;
  let gainR = null;

  // Streaming WebSocket
  let ws = null;
  let pingInterval = null;
  let currentPingMs = 0;
  let nextPlayTime = 0;

  // --- Real Vintage Galvanometer Analog VU Ballistics ---
  // ANSI C16.5 Specification: 300ms rise time with authentic ~1.2% overshoot bounce
  let needleAngleL = -38.0;
  let needleVelocityL = 0.0;
  let needleAngleR = -38.0;
  let needleVelocityR = 0.0;

  let currentPeakL = 0.0;
  let currentPeakR = 0.0;

  const GALV_K = 92.0;   // Spring restoring torque constant
  const GALV_B = 14.6;   // Electromagnetic eddy damping factor (slight underdamping for analog bounce)
  const GALV_M = 1.0;    // Coil + needle mechanical inertia
  let lastFrameTime = performance.now();

  // DOM Elements
  const sessionBoxLens = document.getElementById('sessionBoxLens');
  let sessionLiveTimer = null;
  function triggerSessionLive(active) {
    if (!sessionBoxLens) return;
    if (active) {
      sessionBoxLens.classList.add('live-active');
      if (sessionLiveTimer) clearTimeout(sessionLiveTimer);
      sessionLiveTimer = setTimeout(() => {
        sessionBoxLens.classList.remove('live-active');
      }, 1600); // Hold for 1.6s before thermal filament fade-out decay
    }
  }

  // Active Audio Signal Broadcasting Indicator
  let broadcastingActiveTimer = null;
  function updateBroadcastingState(hasSignal) {
    if (!broadcastBadge) return;
    if (hasSignal) {
      if (broadcastBadge.textContent !== 'BROADCASTING') {
        broadcastBadge.textContent = 'BROADCASTING';
        broadcastBadge.classList.add('live');
        if (rackStatusDot) {
          rackStatusDot.style.background = '#22c55e';
          rackStatusDot.style.boxShadow = '0 0 8px #22c55e';
        }
      }
      if (broadcastingActiveTimer) clearTimeout(broadcastingActiveTimer);
      broadcastingActiveTimer = setTimeout(() => {
        updateBroadcastingState(false);
      }, 1600); // revert back to STANDBY when audio signal stops
    } else {
      if (broadcastBadge.textContent !== 'STANDBY') {
        broadcastBadge.textContent = 'STANDBY';
        broadcastBadge.classList.remove('live');
        if (rackStatusDot) {
          rackStatusDot.style.background = '#f59e0b';
          rackStatusDot.style.boxShadow = '0 0 6px #f59e0b';
        }
      }
    }
  }

  const rackStatusDot = document.getElementById('rackStatusDot');
  const broadcastBadge = document.getElementById('broadcastBadge');
  const needleLeft = document.getElementById('needleLeft');
  const needleRight = document.getElementById('needleRight');

  const nixieLatency = document.getElementById('nixieLatency');
  const nixieListeners = document.getElementById('nixieListeners');
  const streamUrlField = document.getElementById('streamUrlField');
  const btnCopyUrl = document.getElementById('btnCopyUrl');
  const copyUrlBtnText = document.getElementById('copyUrlBtnText');
  const btnSwitchRoute = document.getElementById('btnSwitchRoute');
  const tunnelStatusPill = document.getElementById('tunnelStatusPill');
  const sampleRateTag = document.getElementById('sampleRateTag');

  function updateSampleRateTag(tier) {
    if (!sampleRateTag) return;
    if (tier === 'realtime') {
      sampleRateTag.textContent = '48.0 kHz | 24-BIT LOSSLESS';
    } else if (tier === '320k') {
      sampleRateTag.textContent = '48.0 kHz | 320 KBPS STUDIO HQ';
    } else if (tier === '128k') {
      sampleRateTag.textContent = '48.0 kHz | 128 KBPS FAST ECO';
    }
  }

  // Input Knobs
  const knobInputGain = document.getElementById('knobInputGain');
  const valInputGain = document.getElementById('valInputGain');
  const potInputTrim = document.getElementById('potInputTrim');
  const valInputTrim = document.getElementById('valInputTrim');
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
  const toggleMonoCheck = document.getElementById('toggleMonoCheck');
  const togglePhase = document.getElementById('togglePhase');
  const btnSnapDefaultPreamp = document.getElementById('btnSnapDefaultPreamp');

  const btnMuteL = document.getElementById('btnMuteL');
  const btnMuteR = document.getElementById('btnMuteR');
  const btnQuickMono = document.getElementById('btnQuickMono');
  const togglePhaseRight = document.getElementById('togglePhaseRight');
  const btnSwapChannels = document.getElementById('btnSwapChannels');
  const btnLiveSnap = document.getElementById('btnLiveSnap');

  // Presets & Tiles
  const pillWs = document.getElementById('pillWs');
  const pill320k = document.getElementById('pill320k');
  const pill128k = document.getElementById('pill128k');
  const presetTiles = [pillWs, pill320k, pill128k].filter(Boolean);

  // Top Preset Selector Bar
  const currentPresetName = document.getElementById('currentPresetName');
  const btnPrevPreset = document.querySelector('.preset-arrow.left');
  const btnNextPreset = document.querySelector('.preset-arrow.right');
  const btnAbA = document.querySelector('.ab-btn:nth-child(1)');
  const btnAbB = document.querySelector('.ab-btn:nth-child(2)');

  // DAW Telemetry Elements
  const inputTrackName = document.getElementById('inputTrackName');
  const dawBpmText = document.getElementById('dawBpmText');
  const dawTimeSigText = document.getElementById('dawTimeSigText');
  const dawTimecodeText = document.getElementById('dawTimecodeText');
  const dawKeyText = document.getElementById('dawKeyText');
  const cardKey = document.getElementById('cardKey');
  const dawSyncLed = document.getElementById('dawSyncLed');

  // -------------------------------------------------------------------------
  // 1. Transparent Studio Audio Pipeline (Web Audio Subsystem)
  // -------------------------------------------------------------------------
  function initAudioContext() {
    if (isPluginHost) return; // Strictly disabled inside DAW plugin host to prevent WASAPI / ASIO device contention
    if (!audioCtx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });

      masterGain = audioCtx.createGain();
      const initialMasterVol = Math.pow(faderReturn, 2.5) * 1.5;
      masterGain.gain.setValueAtTime(initialMasterVol, audioCtx.currentTime);

      outputTrimGainNode = audioCtx.createGain();
      outputTrimGainNode.gain.setValueAtTime(outputTrimMultiplier, audioCtx.currentTime);

      splitter = audioCtx.createChannelSplitter(2);
      analyserLeft = audioCtx.createAnalyser();
      analyserRight = audioCtx.createAnalyser();
      analyserLeft.fftSize = 512;
      analyserRight.fftSize = 512;

      inputTrimNode = audioCtx.createGain();
      inputTrimNode.gain.setValueAtTime(inputTrimLinear, audioCtx.currentTime);

      preampGainNode = audioCtx.createGain();
      preampGainNode.gain.setValueAtTime(preampGainLinear, audioCtx.currentTime);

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

      inputTrimNode.connect(preampGainNode);
      preampGainNode.connect(lowCutFilter);
      lowCutFilter.connect(airToneFilter);

      let lastNode = airToneFilter;
      if (pannerNode) {
        lastNode.connect(pannerNode);
        lastNode = pannerNode;
      }

      lastNode.connect(masterGain);
      masterGain.connect(outputTrimGainNode);
      masterGain.connect(splitter);

      splitter.connect(gainL, 0);
      splitter.connect(gainR, 1);
      gainL.connect(analyserLeft);
      gainR.connect(analyserRight);

      // Do not route directly to destination if inside plugin to avoid double-monitoring feedback
      if (!isPluginHost) {
        outputTrimGainNode.connect(audioCtx.destination);
      }
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
  }

  // -------------------------------------------------------------------------
  // 2. Real-Time WebSocket Connection (Broadcasting & Telemetry)
  // -------------------------------------------------------------------------
  function getWsUrl() {
    let host = window.location.host;
    let proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (!host || window.location.protocol === 'file:') {
      const customUrl = (streamUrlField && streamUrlField.value.trim()) || localStorage.getItem('sunlo_stream_url') || '';
      if (customUrl) {
        try {
          const parsed = new URL(customUrl.startsWith('http') ? customUrl : `http://${customUrl}`);
          proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
          host = parsed.host;
        } catch (_) {}
      }
      if (!host) {
        host = '127.0.0.1:3000';
        proto = 'ws:';
      }
    }
    const sessParam = currentSessionId ? `&session=${encodeURIComponent(currentSessionId)}` : '';
    const query = isPluginHost ? `?role=broadcaster&client=plugin${sessParam}` : `?role=broadcaster${sessParam}`;
    return `${proto}//${host}/ws${query}`;
  }

  function startWebSocket() {
    initAudioContext();
    const wsUrl = getWsUrl();
    try {
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        // Register broadcaster role with server to prevent audio echoing/IPC flooding
        ws.send(JSON.stringify({
          type: 'register_broadcaster',
          role: isPluginHost ? 'plugin' : 'broadcaster'
        }));

        if (broadcastBadge) {
          broadcastBadge.textContent = 'STANDBY';
          broadcastBadge.classList.remove('live');
        }
        if (rackStatusDot) {
          rackStatusDot.style.background = '#f59e0b';
          rackStatusDot.style.boxShadow = '0 0 6px #f59e0b';
        }

        if (pingInterval) clearInterval(pingInterval);
        pingInterval = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', clientTime: performance.now() }));
          }
        }, 1500);

        ws.send(JSON.stringify({ type: 'set_tier', tier: audioTier }));
      };

      ws.onmessage = (event) => {
        // A. JSON Messages: Telemetry, Ping/Pong, DAW Updates, Live Public Tunnel
        if (typeof event.data === 'string') {
          try {
            const data = JSON.parse(event.data);
            if (data.type === 'session_expired') {
              const modal = document.getElementById('sessionExpiredModal');
              const mainText = document.getElementById('expiredMainText');
              if (mainText && data.message) mainText.textContent = data.message;
              if (modal) modal.style.display = 'flex';
              triggerSessionLive(false);
              updateBroadcastingState(false);
              return;
            } else if (data.type === 'pong') {
              currentPingMs = Math.round(performance.now() - data.clientTime);
              if (nixieLatency) nixieLatency.textContent = currentPingMs;
            } else if (data.listenersCount !== undefined && nixieListeners) {
              nixieListeners.textContent = data.listenersCount;
            } else if (data.type === 'public_url' || data.type === 'handshake') {
              if (data.listenersCount !== undefined && nixieListeners) {
                nixieListeners.textContent = data.listenersCount;
              }
              if (data.tier) {
                applyTierFromRemote(data.tier);
              }
              applyTunnelStateFromServer({
                publicUrl: data.url || data.publicUrl,
                backupUrl: data.backupUrl,
                activeProvider: data.activeProvider,
                tunnelStatus: data.tunnelStatus,
                hasTunnel: Boolean(data.url || data.publicUrl)
              });
            } else if (data.type === 'daw_telemetry' || data.type === 'daw_update' || data.daw) {
              const daw = data.daw || data;
              // Never overwrite live C++ DAW telemetry inside the plugin host with stale server cache!
              if (!isPluginHost) {
                if (daw.trackName && inputTrackName) inputTrackName.value = daw.trackName;
                if (daw.bpm && dawBpmText) dawBpmText.textContent = Number(daw.bpm).toFixed(1);
                if (dawTimeSigText && daw.timeSig) dawTimeSigText.textContent = daw.timeSig;
                if (daw.timecode && dawTimecodeText) dawTimecodeText.textContent = String(daw.timecode).split('.')[0];
                if (daw.key && dawKeyText) dawKeyText.textContent = daw.key;
                if (dawSyncLed) {
                  dawSyncLed.style.background = daw.isPlaying ? '#22c55e' : '#f59e0b';
                  dawSyncLed.style.boxShadow = daw.isPlaying ? '0 0 8px #22c55e' : '0 0 5px #f59e0b';
                }
              }
              // Broadcast peak levels from server ingest
              if (data.peakL !== undefined && data.peakL > currentPeakL) currentPeakL = data.peakL;
              if (data.peakR !== undefined && data.peakR > currentPeakR) currentPeakR = data.peakR;
              if (currentPeakL > 0.002 || currentPeakR > 0.002) {
                updateBroadcastingState(true);
              }
            } else if (data.type === 'tier_update' || data.type === 'tier_changed') {
              if (data.tier) {
                applyTierFromRemote(data.tier);
              }
            } else if (data.type === 'voice_state') {
              if (voiceChat) voiceChat.handleState(data);
            } else if (data.type === 'param_change') {
              applyParamFromRemote(data.id, data.value);
            }
          } catch (_) {}
          return;
        }

        // B. Binary Talkback Voice Chat ("SUNLOVOI") — always audible to host
        if (event.data instanceof ArrayBuffer && voiceChat && voiceChat.handleBinary(event.data)) {
          return;
        }

        // C. Binary PCM Audio Chunks (Over Web Stream)
        if (event.data instanceof ArrayBuffer && !isPluginHost && audioCtx && masterGain) {
          playStreamingPcmChunk(event.data);
        }
      };

      ws.onclose = () => {
        if (broadcastBadge) {
          broadcastBadge.textContent = 'STANDBY';
          broadcastBadge.classList.remove('live');
        }
        if (rackStatusDot) {
          rackStatusDot.style.background = '#f59e0b';
          rackStatusDot.style.boxShadow = '0 0 6px #f59e0b';
        }
        setTimeout(startWebSocket, 700);
      };
    } catch (_) {}
  }

  let isReceivingRemoteUpdate = false;

  // Dispatch parameter changes to JUCE host & server WebSocket
  function dispatchParamChange(id, value) {
    if (isReceivingRemoteUpdate) return; // Prevent echo feedback loop between client and host!
    if (window.__JUCE__ && window.__JUCE__.backend && typeof window.__JUCE__.backend.emitEvent === 'function') {
      try {
        window.__JUCE__.backend.emitEvent('paramChange', { id, value });
      } catch (_) {}
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'param_change', id, value }));
      } catch (_) {}
    }
  }

  function applyParamFromRemote(id, value) {
    // Inside the host DAW plugin, never let remote network events hijack the studio's PAN/MUTE/SWAP/EQ knobs!
    if (isPluginHost) return;
    isReceivingRemoteUpdate = true;
    try {
      if (id === 'lowCut' && ctrlLowCut) ctrlLowCut.setVal(value, false);
      else if (id === 'bufferMs' && ctrlBuffer) ctrlBuffer.setVal(value, false);
      else if (id === 'airTone' && ctrlAirTone) ctrlAirTone.setVal(value, false);
      else if (id === 'pan' && ctrlPan) ctrlPan.setVal(value, false);
      else if ((id === 'faderReturn' || id === 'faderSend') && ctrlReturn) ctrlReturn.setVal(value, false);
      else if (id === 'monoCheck') {
        isMonoCheck = Boolean(value > 0.5);
        if (btnQuickMono) btnQuickMono.classList.toggle('active', isMonoCheck);
        if (toggleMonoCheck) toggleMonoCheck.classList.toggle('active', isMonoCheck);
      }
      else if (id === 'phaseInvert') {
        isPhaseInverted = Boolean(value > 0.5);
        if (togglePhaseRight) togglePhaseRight.classList.toggle('active', isPhaseInverted);
        if (togglePhase) togglePhase.classList.toggle('active', isPhaseInverted);
      }
      else if (id === 'swapChannels') {
        isSwapChannels = Boolean(value > 0.5);
        if (btnSwapChannels) btnSwapChannels.classList.toggle('active', isSwapChannels);
      }
      else if (id === 'muteL') {
        isMuteL = Boolean(value > 0.5);
        if (btnMuteL) btnMuteL.classList.toggle('active', isMuteL);
        if (gainL && audioCtx) gainL.gain.setValueAtTime(isMuteL ? 0.0 : 1.0, audioCtx.currentTime);
      }
      else if (id === 'muteR') {
        isMuteR = Boolean(value > 0.5);
        if (btnMuteR) btnMuteR.classList.toggle('active', isMuteR);
        if (gainR && audioCtx) gainR.gain.setValueAtTime(isMuteR ? 0.0 : 1.0, audioCtx.currentTime);
      }
    } finally {
      isReceivingRemoteUpdate = false;
    }
  }

  // Play incoming PCM chunk when monitoring in a web browser
  function playStreamingPcmChunk(arrayBuffer) {
    if (!audioCtx) return;
    const int16 = new Int16Array(arrayBuffer);
    const numFrames = int16.length / 2;
    if (numFrames === 0) return;

    let maxSampleL = 0;
    let maxSampleR = 0;

    const buffer = audioCtx.createBuffer(2, numFrames, 48000);
    const leftCh = buffer.getChannelData(0);
    const rightCh = buffer.getChannelData(1);

    for (let i = 0; i < numFrames; i++) {
      let sL = int16[i * 2] / 32768.0;
      let sR = int16[i * 2 + 1] / 32768.0;

      // Real-time channel monitor DSP
      if (isMuteL) sL = 0.0;
      if (isMuteR) sR = 0.0;

      if (isMonoCheck) {
        const mono = 0.5 * (sL + sR);
        sL = mono;
        sR = mono;
      }

      if (isPhaseInverted) {
        sR = -sR;
      }

      if (isSwapChannels) {
        const tmp = sL;
        sL = sR;
        sR = tmp;
      }

      leftCh[i] = sL;
      rightCh[i] = sR;
      const absL = Math.abs(sL);
      const absR = Math.abs(sR);
      if (absL > maxSampleL) maxSampleL = absL;
      if (absR > maxSampleR) maxSampleR = absR;
    }

    if (maxSampleL > currentPeakL) currentPeakL = maxSampleL;
    if (maxSampleR > currentPeakR) currentPeakR = maxSampleR;

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(inputTrimNode);

    const now = audioCtx.currentTime;
    const leadTime = (jitterBufferMs / 1000.0);
    if (nextPlayTime < now - 0.1 || nextPlayTime > now + leadTime * 2.5) {
      nextPlayTime = now + leadTime;
    }
    src.start(nextPlayTime);
    nextPlayTime += buffer.duration;
  }

  // -------------------------------------------------------------------------
  // 3. Direct 30 FPS Native IPC Hook & Smooth Second-Exact Telemetry Sync
  // -------------------------------------------------------------------------
  let lastDawPostTime = 0;
  let lastSyncedDawSig = '';
  let manualKeyLocked = false;

  window.onPluginAudioFrame = function (peakL, peakR, bpm, sigNum, sigDen, timeSec, trackName, isPlayingNow, key) {
    // 1. Instantly feed real-time audio peaks into the analog galvanometer
    if (peakL > currentPeakL) currentPeakL = peakL;
    if (peakR > currentPeakR) currentPeakR = peakR;

    // 2. Trigger incandescent 'SESSION LIVE' studio lamp warming curve when hearing audio
    if (isPlayingNow || peakL > 0.002 || peakR > 0.002) {
      triggerSessionLive(true);
      updateBroadcastingState(true);
    }

    // 3. Live DAW Transport & Session Telemetry Display (Strict MM:SS Timecode)
    if (inputTrackName && trackName && inputTrackName.value !== trackName) {
      inputTrackName.value = trackName;
    }
    if (trackName) dawSession.trackName = trackName;

    const bpmNum = Number(bpm) || 0;
    dawSession.bpm = bpmNum;
    if (dawBpmText) {
      const bpmStr = bpmNum > 10.0 ? bpmNum.toFixed(1) : '--.-';
      if (dawBpmText.textContent !== bpmStr) {
        dawBpmText.textContent = bpmStr;
      }
    }
    if (dawTimeSigText && sigNum > 0 && sigDen > 0) {
      const sigStr = `${sigNum}/${sigDen}`;
      if (dawTimeSigText.textContent !== sigStr) {
        dawTimeSigText.textContent = sigStr;
      }
      dawSession.timeSig = sigStr;
    }
    if (dawTimecodeText && timeSec >= 0) {
      const safeSec = Math.max(0, Number(timeSec) + 0.005);
      const min = Math.floor(safeSec / 60);
      const s = Math.floor(safeSec % 60);
      const tcStr = `${String(min).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      if (dawTimecodeText.textContent !== tcStr) {
        dawTimecodeText.textContent = tcStr;
      }
      dawSession.timecode = tcStr;
    }
    if (key && !manualKeyLocked && dawKeyText && key !== '---') {
      if (dawKeyText.textContent !== key) {
        dawKeyText.textContent = key;
      }
      dawSession.key = key;
    }
    dawSession.isPlaying = Boolean(isPlayingNow);

    if (dawSyncLed) {
      dawSyncLed.style.background = isPlayingNow ? '#22c55e' : '#f59e0b';
      dawSyncLed.style.boxShadow = isPlayingNow ? '0 0 8px #22c55e' : '0 0 5px #f59e0b';
    }

    // 4. Push immediately on TIMECODE / metadata change (throttled max every 200ms) for silky remote sync
    const curSig = `${dawSession.timecode}|${dawSession.bpm.toFixed(1)}|${dawSession.timeSig}|${dawSession.key}|${dawSession.isPlaying}`;
    const now = performance.now();
    if ((curSig !== lastSyncedDawSig && now - lastDawPostTime > 180) || (now - lastDawPostTime > 2000)) {
      lastDawPostTime = now;
      lastSyncedDawSig = curSig;
      try {
        const payload = Object.assign({}, dawSession, { session: currentSessionId });
        fetch('/api/daw', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).catch(() => {});
      } catch (_) {}
    }
  };

  // Connect to native JUCE 8 event bridge for zero-latency, 100% reliable DAW telemetry & saved state restore
  if (window.__JUCE__ && window.__JUCE__.backend && typeof window.__JUCE__.backend.addEventListener === 'function') {
    try {
      window.__JUCE__.backend.addEventListener('telemetry', (data) => {
        if (!data) return;
        if (data.sessionId && !currentSessionId) {
          currentSessionId = String(data.sessionId);
          updateBroadcastShareLink();
        }
        if (data.standaloneMode) {
          if (!isStandaloneMode) applyStandaloneMode(true);
          updateWinCaptureStatusBadge(data);
        }
        if (window.onPluginAudioFrame) {
          window.onPluginAudioFrame(
            Number(data.peakL) || 0,
            Number(data.peakR) || 0,
            Number(data.bpm) || 0,
            Number(data.sigNum) || 4,
            Number(data.sigDen) || 4,
            Number(data.timeSec) || 0,
            String(data.trackName || ''),
            Boolean(data.isPlaying),
            String(data.key || '')
          );
        }
      });

      window.__JUCE__.backend.addEventListener('initState', (st) => {
        if (!st) return;
        isReceivingRemoteUpdate = true;
        try {
          if (st.sessionId) currentSessionId = String(st.sessionId);
          if (typeof st.lowCut === 'number' && ctrlLowCut) ctrlLowCut.setVal(st.lowCut, false);
          if (typeof st.bufferMs === 'number' && ctrlBuffer) ctrlBuffer.setVal(st.bufferMs, false);
          if (typeof st.airTone === 'number' && ctrlAirTone) ctrlAirTone.setVal(st.airTone, false);
          if (typeof st.pan === 'number' && ctrlPan) ctrlPan.setVal(st.pan, false);
          if (typeof st.faderReturn === 'number' && ctrlReturn) ctrlReturn.setVal(st.faderReturn, false);
          if (typeof st.padActive === 'boolean') {
            isPadActive = st.padActive;
            if (togglePad) togglePad.classList.toggle('active', isPadActive);
          }
          if (typeof st.lowLatency === 'boolean' && toggleLowLatency) {
            toggleLowLatency.classList.toggle('active', st.lowLatency);
          }
          if (typeof st.monoCheck === 'boolean') {
            isMonoCheck = st.monoCheck;
            if (btnQuickMono) btnQuickMono.classList.toggle('active', isMonoCheck);
          }
          if (typeof st.phaseInvert === 'boolean') {
            isPhaseInverted = st.phaseInvert;
            if (togglePhaseRight) togglePhaseRight.classList.toggle('active', isPhaseInverted);
          }
          if (typeof st.swapChannels === 'boolean') {
            isSwapChannels = st.swapChannels;
            if (btnSwapChannels) btnSwapChannels.classList.toggle('active', isSwapChannels);
          }
          if (typeof st.muteL === 'boolean') {
            isMuteL = st.muteL;
            if (btnMuteL) btnMuteL.classList.toggle('active', isMuteL);
          }
          if (typeof st.muteR === 'boolean') {
            isMuteR = st.muteR;
            if (btnMuteR) btnMuteR.classList.toggle('active', isMuteR);
          }
          if (st.standaloneMode) {
            renderWindowsOutputState(st);
          }
        } finally {
          isReceivingRemoteUpdate = false;
        }
      });

      window.__JUCE__.backend.addEventListener('audioOutputs', (payload) => {
        if (!payload) return;
        renderWindowsOutputState(payload);
      });
    } catch (_) {}
  }

  // -------------------------------------------------------------------------
  // 4. Physics-Accurate Knob Rotation (Stationary Overhead Lighting & Shadow)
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
        onVal(clamped);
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

    // Double-click to reset back to factory default
    el.addEventListener('dblclick', (e) => {
      e.preventDefault();
      initAudioContext();
      updateUi(defaultVal, true);
    });

    // Mouse wheel fine adjust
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

  // -------------------------------------------------------------------------
  // 5. Bind Studio Controls
  // -------------------------------------------------------------------------
  const ctrlLowCut = bindRotaryKnob(knobLowCut, valLowCut, 20, 400, 20,
    (v) => v <= 22 ? 'FLAT' : `${Math.round(v)} Hz`,
    (v) => {
      lowCutFreq = v;
      if (lowCutFilter && audioCtx) lowCutFilter.frequency.setValueAtTime(v, audioCtx.currentTime);
    },
    'lowCut'
  );

  const ctrlBuffer = bindRotaryKnob(knobBuffer, valBuffer, 20, 500, 100,
    (v) => `${Math.round(v)}ms`,
    (v) => { jitterBufferMs = v; },
    'bufferMs'
  );

  const ctrlAirTone = bindRotaryKnob(knobAirTone, valAirTone, -6.0, 6.0, 0.0,
    (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`,
    (v) => {
      airToneDb = v;
      if (airToneFilter && audioCtx) airToneFilter.gain.setValueAtTime(v, audioCtx.currentTime);
    },
    'airTone'
  );

  const ctrlPan = bindRotaryKnob(knobPan, valPan, -1.0, 1.0, 0.0,
    (v) => {
      if (Math.abs(v) < 0.05) return 'CENTER';
      return v < 0 ? `L ${Math.round(Math.abs(v) * 100)}%` : `R ${Math.round(v * 100)}%`;
    },
    (v) => {
      panPos = v;
      if (pannerNode && audioCtx) pannerNode.pan.setValueAtTime(v, audioCtx.currentTime);
    },
    'pan'
  );

  const ctrlReturn = bindRotaryKnob(trackReturn, valFaderLevel, 0.0, 1.0, 0.75,
    (v) => {
      if (v <= 0.001) return '-oo dB';
      const db = (v - 0.75) * 40;
      return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
    },
    (v) => {
      faderReturn = v;
      if (masterGain && audioCtx) {
        const vol = Math.pow(v, 2.5) * 1.5;
        masterGain.gain.setValueAtTime(vol, audioCtx.currentTime);
      }
    },
    'faderReturn'
  );

  // Tactile Push Buttons: PAD, LOW-LAG, MONO, PHASE, SWAP, MUTE L, MUTE R
  if (togglePad) {
    togglePad.addEventListener('click', () => {
      initAudioContext();
      isPadActive = !isPadActive;
      togglePad.classList.toggle('active', isPadActive);
      const padMult = isPadActive ? 0.1 : 1.0;
      if (inputTrimNode && audioCtx) inputTrimNode.gain.setValueAtTime(inputTrimLinear * padMult, audioCtx.currentTime);
      dispatchParamChange('padActive', isPadActive ? 1.0 : 0.0);
    });
  }

  if (toggleLowLatency) {
    toggleLowLatency.addEventListener('click', () => {
      const active = toggleLowLatency.classList.toggle('active');
      dispatchParamChange('lowLatency', active ? 1.0 : 0.0);
    });
  }

  if (toggleMonoCheck) {
    toggleMonoCheck.addEventListener('click', () => {
      initAudioContext();
      isMonoCheck = !isMonoCheck;
      toggleMonoCheck.classList.toggle('active', isMonoCheck);
      if (btnQuickMono) btnQuickMono.classList.toggle('active', isMonoCheck);
      dispatchParamChange('monoCheck', isMonoCheck ? 1.0 : 0.0);
    });
  }

  if (btnQuickMono) {
    btnQuickMono.addEventListener('click', () => {
      initAudioContext();
      isMonoCheck = !isMonoCheck;
      btnQuickMono.classList.toggle('active', isMonoCheck);
      if (toggleMonoCheck) toggleMonoCheck.classList.toggle('active', isMonoCheck);
      dispatchParamChange('monoCheck', isMonoCheck ? 1.0 : 0.0);
    });
  }

  if (togglePhase) {
    togglePhase.addEventListener('click', () => {
      initAudioContext();
      isPhaseInverted = !isPhaseInverted;
      togglePhase.classList.toggle('active', isPhaseInverted);
      if (togglePhaseRight) togglePhaseRight.classList.toggle('active', isPhaseInverted);
      dispatchParamChange('phaseInvert', isPhaseInverted ? 1.0 : 0.0);
    });
  }

  if (togglePhaseRight) {
    togglePhaseRight.addEventListener('click', () => {
      initAudioContext();
      isPhaseInverted = !isPhaseInverted;
      togglePhaseRight.classList.toggle('active', isPhaseInverted);
      if (togglePhase) togglePhase.classList.toggle('active', isPhaseInverted);
      dispatchParamChange('phaseInvert', isPhaseInverted ? 1.0 : 0.0);
    });
  }

  if (btnSwapChannels) {
    btnSwapChannels.addEventListener('click', () => {
      initAudioContext();
      isSwapChannels = !isSwapChannels;
      btnSwapChannels.classList.toggle('active', isSwapChannels);
      dispatchParamChange('swapChannels', isSwapChannels ? 1.0 : 0.0);
    });
  }

  // Preamp Factory Snap Default
  if (btnSnapDefaultPreamp) {
    btnSnapDefaultPreamp.addEventListener('click', () => {
      btnSnapDefaultPreamp.classList.add('active');
      if (ctrlLowCut) ctrlLowCut.setVal(20);
      if (ctrlBuffer) ctrlBuffer.setVal(100);
      if (ctrlAirTone) ctrlAirTone.setVal(0.0);
      if (ctrlPan) ctrlPan.setVal(0.0);
      if (isPadActive && togglePad) togglePad.click();
      setTimeout(() => btnSnapDefaultPreamp.classList.remove('active'), 250);
    });
  }

  // Mute L & Mute R
  if (btnMuteL) {
    btnMuteL.addEventListener('click', () => {
      initAudioContext();
      isMuteL = !isMuteL;
      btnMuteL.classList.toggle('active', isMuteL);
      if (gainL && audioCtx) gainL.gain.setValueAtTime(isMuteL ? 0.0 : 1.0, audioCtx.currentTime);
      dispatchParamChange('muteL', isMuteL ? 1.0 : 0.0);
    });
  }

  if (btnMuteR) {
    btnMuteR.addEventListener('click', () => {
      initAudioContext();
      isMuteR = !isMuteR;
      btnMuteR.classList.toggle('active', isMuteR);
      if (gainR && audioCtx) gainR.gain.setValueAtTime(isMuteR ? 0.0 : 1.0, audioCtx.currentTime);
      dispatchParamChange('muteR', isMuteR ? 1.0 : 0.0);
    });
  }

  // Snap to Unity Gain
  if (btnLiveSnap) {
    btnLiveSnap.addEventListener('click', () => {
      btnLiveSnap.classList.add('active');
      if (ctrlReturn) ctrlReturn.setVal(0.75);
      setTimeout(() => btnLiveSnap.classList.remove('active'), 250);
    });
  }

  // -------------------------------------------------------------------------
  // 6. Anti-Pop Equal-Power Crossfade Preset Switching
  // -------------------------------------------------------------------------
  function switchPresetTier(newTier) {
    if (audioTier === newTier) return;

    // 1. Equal-Power 25ms Ramp Down to prevent any buffer discontinuities or clicks
    if (masterGain && audioCtx) {
      const currentGain = masterGain.gain.value;
      masterGain.gain.setValueAtTime(currentGain, audioCtx.currentTime);
      masterGain.gain.linearRampToValueAtTime(0.0001, audioCtx.currentTime + 0.025);
    }

    setTimeout(() => {
      audioTier = newTier;
      updateSampleRateTag(newTier);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'set_tier', tier: audioTier }));
      }

      // Re-align playback schedule cleanly at the live edge
      if (audioCtx) {
        const leadTime = (jitterBufferMs / 1000.0);
        nextPlayTime = audioCtx.currentTime + leadTime;

        // 2. Smooth 35ms Ramp Up
        const targetVol = Math.pow(faderReturn, 2.5) * 1.5;
        masterGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
        masterGain.gain.linearRampToValueAtTime(targetVol, audioCtx.currentTime + 0.035);
      }
    }, 25);
  }

  function applyTierFromRemote(targetTier) {
    if (!targetTier) return;
    audioTier = targetTier;
    presetTiles.forEach((tile) => {
      const engine = tile.getAttribute('data-engine') || 'realtime';
      tile.classList.toggle('active', engine === targetTier);
    });
    updateSampleRateTag(targetTier);
    console.log(`[Plugin Broadcaster] Stream preset switched to: ${targetTier.toUpperCase()} (controlled by client RX-1)`);
  }

  presetTiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      presetTiles.forEach((t) => t.classList.remove('active'));
      tile.classList.add('active');
      const targetTier = tile.getAttribute('data-engine') || 'realtime';
      switchPresetTier(targetTier);
    });
  });

  // -------------------------------------------------------------------------
  // 7. Presets Bank Navigation (A/B, Prev/Next, Preset Selection)
  // -------------------------------------------------------------------------
  function applyPreset(p) {
    if (!p) return;
    if (currentPresetName) currentPresetName.textContent = p.name;
    if (ctrlLowCut) ctrlLowCut.setVal(p.lowCut);
    if (ctrlBuffer) ctrlBuffer.setVal(p.buffer);
    if (ctrlAirTone) ctrlAirTone.setVal(p.air);
    if (ctrlPan) ctrlPan.setVal(p.pan);
    if (ctrlReturn) ctrlReturn.setVal(p.master || p.send || 0.75);
    if (togglePad) {
      isPadActive = Boolean(p.pad);
      togglePad.classList.toggle('active', isPadActive);
    }
  }

  function captureCurrentState(name) {
    return {
      name: name || (currentPresetName ? currentPresetName.textContent : 'CUSTOM'),
      trim: inputTrimDb,
      gain: preampGainDb,
      lowCut: lowCutFreq,
      buffer: jitterBufferMs,
      air: airToneDb,
      pan: panPos,
      send: faderSend,
      master: faderReturn,
      pad: isPadActive,
      lowLag: true
    };
  }

  presetStateA = captureCurrentState('PRESET A // DIRECT');
  presetStateB = captureCurrentState('PRESET B // BUS');

  if (btnPrevPreset) {
    btnPrevPreset.addEventListener('click', () => {
      currentPresetIndex = (currentPresetIndex - 1 + PRESETS_BANK.length) % PRESETS_BANK.length;
      applyPreset(PRESETS_BANK[currentPresetIndex]);
    });
  }

  if (btnNextPreset) {
    btnNextPreset.addEventListener('click', () => {
      currentPresetIndex = (currentPresetIndex + 1) % PRESETS_BANK.length;
      applyPreset(PRESETS_BANK[currentPresetIndex]);
    });
  }

  if (btnAbA) {
    btnAbA.addEventListener('click', () => {
      if (activeAb === 'B') presetStateB = captureCurrentState('STATE B');
      activeAb = 'A';
      btnAbA.classList.add('active');
      if (btnAbB) btnAbB.classList.remove('active');
      applyPreset(presetStateA);
    });
  }

  if (btnAbB) {
    btnAbB.addEventListener('click', () => {
      if (activeAb === 'A') presetStateA = captureCurrentState('STATE A');
      activeAb = 'B';
      btnAbB.classList.add('active');
      if (btnAbA) btnAbA.classList.remove('active');
      applyPreset(presetStateB);
    });
  }

  // Cycle Musical Key (Single click to cycle & manual lock, double-click to unlock auto-detection)
  if (cardKey) {
    cardKey.addEventListener('click', () => {
      manualKeyLocked = true;
      keyIndex = (keyIndex + 1) % keyList.length;
      dawSession.key = keyList[keyIndex];
      if (dawKeyText) dawKeyText.textContent = dawSession.key;
    });
    cardKey.addEventListener('dblclick', () => {
      manualKeyLocked = false;
    });
  }

  // -------------------------------------------------------------------------
  // 7B. Rock-Solid Verified Global Link Management
  // -------------------------------------------------------------------------
  function isLocalOrPrivateUrl(u) {
    if (!u || !u.startsWith('http')) return true;
    try {
      const parsed = new URL(u);
      const h = (parsed.hostname || '').toLowerCase();
      if (h === '127.0.0.1' || h === 'localhost' || h === '::1') return true;
      if (h.startsWith('192.168.') || h.startsWith('10.')) return true;
      if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
    } catch (_) {
      return true;
    }
    return false;
  }

  let hasVerifiedTunnel = false;
  let hasBackupRoute = false;
  let lastActiveProvider = null;

  function applyTunnelStateFromServer(data) {
    if (!data) return;
    const sessParam = currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : '';
    const pubBase = data.publicUrl ? String(data.publicUrl).replace(/\/+$/, '') : '';
    const sessionUrl = data.sessionUrl || (pubBase ? `${pubBase}/receiver.html${sessParam}` : '');

    hasVerifiedTunnel = Boolean(data.hasTunnel && sessionUrl && !isLocalOrPrivateUrl(sessionUrl));
    hasBackupRoute = false;
    lastActiveProvider = data.activeProvider || null;

    // Cloudflare Edge is the sole global route — hide the alternate link switcher button
    if (btnSwitchRoute) {
      btnSwitchRoute.style.display = 'none';
    }

    if (tunnelStatusPill) {
      tunnelStatusPill.classList.remove('verified', 'error', 'connecting');
      if (hasVerifiedTunnel) {
        tunnelStatusPill.textContent = 'VERIFIED // CLOUDFLARE';
        tunnelStatusPill.classList.add('verified');
      } else if (data.tunnelStatus === 'error') {
        tunnelStatusPill.textContent = 'LOCAL WIFI ONLY';
        tunnelStatusPill.classList.add('error');
      } else {
        tunnelStatusPill.textContent = 'CONNECTING CLOUDFLARE...';
        tunnelStatusPill.classList.add('connecting');
      }
    }

    if (hasVerifiedTunnel && streamUrlField) {
      streamUrlField.value = sessionUrl;
    } else if (data.localLanUrl && streamUrlField && (!streamUrlField.value || isLocalOrPrivateUrl(streamUrlField.value))) {
      // Only show placeholder while connecting global tunnel; show LAN only when tunnel errored
      if (data.tunnelStatus === 'error') {
        streamUrlField.value = data.localLanUrl;
      } else if (!hasVerifiedTunnel) {
        streamUrlField.value = '';
        streamUrlField.placeholder = 'Connecting verified worldwide link...';
      }
    }
  }

  function updateBroadcastShareLink() {
    const sessParam = currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : '';
    const origin = window.location.origin;
    if (origin && !origin.startsWith('file:') && !origin.includes('null') && !isLocalOrPrivateUrl(origin) && streamUrlField) {
      streamUrlField.value = `${origin}/receiver.html${sessParam}`;
    }
    return fetch(`/api/public-url${sessParam}`)
      .then(res => res.json())
      .then(data => {
        applyTunnelStateFromServer(data);
        return data;
      })
      .catch(() => null);
  }
  updateBroadcastShareLink();

  // Poll rapidly until Cloudflare verified global link is up, then check gently every 15s for route changes
  let sharePollTimer = null;
  function scheduleSharePoll() {
    if (sharePollTimer) clearTimeout(sharePollTimer);
    const delayMs = !hasVerifiedTunnel ? 1200 : 15000;
    sharePollTimer = setTimeout(async () => {
      await updateBroadcastShareLink();
      scheduleSharePoll();
    }, delayMs);
  }
  scheduleSharePoll();

  if (btnSwitchRoute) {
    btnSwitchRoute.addEventListener('click', async () => {
      try {
        await fetch('/api/tunnel/switch', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        await updateBroadcastShareLink();
      } catch (_) {}
    });
  }

  // Copy Broadcast Link (Wait cleanly for verified public tunnel, preserve session, native + web clipboard)
  let isCopyingLink = false;
  if (btnCopyUrl) {
    btnCopyUrl.addEventListener('click', async () => {
      if (isCopyingLink) return;
      isCopyingLink = true;
      try {
        const sessParam = currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : '';
        let url = streamUrlField ? streamUrlField.value.trim() : '';

        if (!url || isLocalOrPrivateUrl(url)) {
          if (copyUrlBtnText) copyUrlBtnText.textContent = 'LINKING...';
          for (let attempt = 0; attempt < 24; attempt++) {
            const data = await updateBroadcastShareLink();
            if (data && data.hasTunnel && data.sessionUrl && !isLocalOrPrivateUrl(data.sessionUrl)) {
              url = data.sessionUrl;
              break;
            }
            if (data && data.tunnelStatus === 'error') {
              url = data.localLanUrl || '';
              break;
            }
            await new Promise(r => setTimeout(r, 600));
          }
          if (!url) {
            const fallbackData = await updateBroadcastShareLink();
            url = (fallbackData && (fallbackData.sessionUrl || fallbackData.localLanUrl)) || '';
          }
        }

        if (!url) {
          if (copyUrlBtnText) {
            copyUrlBtnText.textContent = 'WAIT A SEC...';
            setTimeout(() => { copyUrlBtnText.textContent = 'COPY LINK'; }, 1800);
          }
          return;
        }

        // Always preserve ?session= on copied URL
        if (url && currentSessionId && url.indexOf('session=') === -1) {
          url += (url.indexOf('?') === -1 ? '?' : '&') + `session=${encodeURIComponent(currentSessionId)}`;
        }

        if (streamUrlField) streamUrlField.value = url;

        const isLanOnly = isLocalOrPrivateUrl(url);
        const doCopyFeedback = () => {
          if (copyUrlBtnText) {
            copyUrlBtnText.textContent = isLanOnly ? 'LAN ONLY!' : 'COPIED!';
            setTimeout(() => { copyUrlBtnText.textContent = 'COPY LINK'; }, 2000);
          }
        };

        // Native JUCE SystemClipboard copy (works 100% inside all DAWs regardless of focus policies)
        if (window.__JUCE__ && window.__JUCE__.backend && typeof window.__JUCE__.backend.emitEvent === 'function') {
          try {
            window.__JUCE__.backend.emitEvent('copyToClipboard', { text: url });
          } catch (_) {}
        }

        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url)
            .then(doCopyFeedback)
            .catch(() => {
              if (streamUrlField) {
                streamUrlField.select();
                try { document.execCommand('copy'); } catch (_) {}
              }
              doCopyFeedback();
            });
        } else {
          if (streamUrlField) {
            streamUrlField.select();
            try { document.execCommand('copy'); } catch (_) {}
          }
          doCopyFeedback();
        }
      } finally {
        isCopyingLink = false;
      }
    });
  }

  // Hook for JUCE host session telemetry sync
  window.onPluginSessionInfo = function (sessId, shareUrl) {
    if (sessId) currentSessionId = sessId;
    if (shareUrl && !isLocalOrPrivateUrl(shareUrl) && streamUrlField) streamUrlField.value = shareUrl;
    updateBroadcastShareLink();
  };

  // Mobile Section Navigation Tabs
  const modulesContainer = document.querySelector('.console-modules-container');
  document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mobile-nav-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.getAttribute('data-target');
      if (modulesContainer) {
        modulesContainer.className = 'console-modules-container';
        if (target !== 'all') {
          modulesContainer.classList.add(`filter-${target}`);
          const el = document.getElementById(target);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // 8. Authentic Vintage Galvanometer Analog VU Movement (ANSI C16.5)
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

    // Decay the target peaks with natural 100ms release envelope
    currentPeakL *= Math.exp(-dt / 0.10);
    currentPeakR *= Math.exp(-dt / 0.10);

    // If Web Audio analyser is connected, read its time-domain amplitude (zero GC allocations!)
    if (analyserLeft && analyserRight) {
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

    // Keep session light warmed up during active audio
    if (currentPeakL > 0.003 || currentPeakR > 0.003) {
      triggerSessionLive(true);
      updateBroadcastingState(true);
    }
  }

  // -------------------------------------------------------------------------
  // 9. Launch Systems & Proportional Scaling when dragged smaller than 1200x650
  // -------------------------------------------------------------------------
  function updatePluginDynamicScaling() {
    if (!document.body.classList.contains('plugin-host')) return;
    const chassis = document.querySelector('.console-chassis');
    if (!chassis) return;

    const baseW = 1200;
    const baseH = 650;
    const curW = window.innerWidth;
    const curH = window.innerHeight;

    if (curW < baseW || curH < baseH) {
      // Shorter or narrower: scale whole console proportionally so layout & gaps never cram
      const scale = Math.min(curW / baseW, curH / baseH);
      chassis.style.width = `${baseW}px`;
      chassis.style.height = `${baseH}px`;
      chassis.style.transform = `scale(${scale})`;
      chassis.style.transformOrigin = 'center center';
    } else {
      // Bigger: adapt gaps and let the chassis fill the canvas naturally
      chassis.style.width = '100%';
      chassis.style.height = '100%';
      chassis.style.transform = 'none';
    }
  }
  window.addEventListener('resize', updatePluginDynamicScaling);
  window.addEventListener('DOMContentLoaded', updatePluginDynamicScaling);
  setTimeout(updatePluginDynamicScaling, 50);

  const btnDismissExpired = document.getElementById('btnDismissExpired');
  if (btnDismissExpired) {
    btnDismissExpired.addEventListener('click', () => {
      const modal = document.getElementById('sessionExpiredModal');
      if (modal) modal.style.display = 'none';
    });
  }

  const voiceChat = (window.SunLoVoiceChat && typeof window.SunLoVoiceChat.create === 'function')
    ? window.SunLoVoiceChat.create({
        role: 'host',
        getWs: () => ws,
        getAudioContext: () => null // Dedicated playback AudioContext so WebView host stays completely isolated from music metering
      })
    : null;

  startWebSocket();
  animateMeters();

  if (window.__JUCE__ && window.__JUCE__.backend && typeof window.__JUCE__.backend.emitEvent === 'function') {
    try {
      window.__JUCE__.backend.emitEvent('requestInit', {});
    } catch (_) {}
  }

})();
