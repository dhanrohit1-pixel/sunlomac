// ============================================================================
//   SUN LO (Model ST-1) - Studio Vintage Hardware Broadcaster Controller
//   Design Inspiration: Grit Factory Vintage Audio Hardware
//   Features:
//     - Instant Zero-Lag Multi-Tier Preset Streaming (Realtime / 320K / 128K)
//     - Superheterodyne Vintage Radio Tuner with Realistic Static & Whistle
//     - Analog Curved VU Meter Ballistics with Tungsten Illumination
//     - Live DAW Session Telemetry: Tempo/BPM, Key, Timecode & Track Name
//     - Neve-Style Tactile Buttons: Mono Check, Pad, Low-Lag, Phase, Snap
//     - Double-Click to Reset on All 14 Continuous Rotary Knobs
//     - Fixed Overhead Studio Lighting Knob Shadows
// ============================================================================

(function () {
  'use strict';

  // --- State Variables ---
  let isPlaying = false;
  let audioTier = 'realtime'; // 'realtime' (Lossless <40ms), '320k' (Studio HQ), '128k' (Eco Stream)
  let jitterBufferMs = 100;
  let receiverFreq = 98.5;       // Tuning dial frequency (MHz)
  let broadcastFreq = 98.5;      // Transmitter carrier frequency (MHz)
  let staticMixLevel = 0.6;      // Atmospheric static noise (0 - 1)
  let whistleLevel = 0.5;        // Carrier heterodyne whistle level (0 - 1)
  let ifBandwidth = 0.8;         // IF filter width (0 = narrow AM, 1 = wide FM)
  let staticEngineActive = true; // Radio static engine toggle
  let squelchActive = true;      // Auto squelch
  let isMonoCheck = false;       // Mono summing check
  let isPhaseInverted = false;   // 180 deg phase reverse
  let isMuteL = false;           // Left channel mute
  let isMuteR = false;           // Right channel mute
  let isPadActive = false;       // -20 dB Pad active
  let inputTrimGain = 1.0;       // Fine input trim gain
  let preampGainDb = 0.0;        // Broadcast preamp gain in dB
  let preampGainLinear = 1.0;    // Broadcast preamp linear multiplier
  let driveLevel = 0.2;          // Analog tube drive saturation
  let lowCutFreq = 20;           // High-pass filter frequency in Hz
  let airToneDb = 0.0;           // Air band high-shelf EQ in dB
  let faderSend = 0.75;          // Send level
  let faderReturn = 0.75;        // Return level
  let outputTrimMultiplier = 1.0;// Output trim multiplier
  let driftLevel = 0.25;         // Analog frequency drift
  let fadersLinked = true;       // Stereo fader ganging
  let isTransmitting = false;

  // DAW Session Metadata
  let dawSession = {
    trackName: 'MASTER BUS // MIXDOWN',
    bpm: 124.0,
    timeSig: '4/4',
    key: 'C MIN',
    timecode: '01:24.0',
    isPlaying: false
  };

  const keyList = ['C MIN', 'C# MIN', 'D MIN', 'D# MIN', 'E MIN', 'F MIN', 'F# MIN', 'G MIN', 'G# MIN', 'A MIN', 'A# MIN', 'B MIN', 'C MAJ', 'D MAJ', 'E MAJ', 'G MAJ', 'A MAJ'];
  let keyIndex = 0;

  // Web Audio Context & Nodes
  let audioCtx = null;
  let masterGain = null;
  let streamAudioGain = null;
  let streamBandpass = null;
  let lowCutFilter = null;
  let airToneFilter = null;
  let outputTrimGainNode = null;
  let splitter = null;
  let analyserLeft = null;
  let analyserRight = null;
  let streamProcessor = null;

  // Continuous Audio Streaming Ring Buffer (Zero GC)
  const RING_BUFFER_SIZE = 65536; // ~1.36s of 48kHz stereo audio
  const ringBufferL = new Float32Array(RING_BUFFER_SIZE);
  const ringBufferR = new Float32Array(RING_BUFFER_SIZE);
  let ringWritePos = 0;
  let ringReadPos = 0;
  let ringBufferedFrames = 0;
  let isBuffering = true;
  let consecutiveEmptyCycles = 0;

  // Superheterodyne Radio Static Generator Nodes
  let noiseSource = null;
  let noiseGain = null;
  let noiseFilter = null;
  let whistleOsc = null;
  let whistleGain = null;

  // WebSocket Connection
  let ws = null;
  let pingInterval = null;
  let currentPingMs = 0;

  // Meter Ballistics
  let needleAngleL = -38;
  let needleAngleR = -38;

  // DOM Elements
  const consoleChassis = document.getElementById('consoleChassis');
  const btnTogglePlay = document.getElementById('btnTogglePlay');
  const playSwitchGem = document.getElementById('playSwitchGem');
  const playSwitchCaption = document.getElementById('playSwitchCaption');
  const btnLiveSnap = document.getElementById('btnLiveSnap');
  const rackStatusDot = document.getElementById('rackStatusDot');
  const broadcastBadge = document.getElementById('broadcastBadge');
  const bannerText = document.getElementById('bannerText');

  const needleLeft = document.getElementById('needleLeft');
  const needleRight = document.getElementById('needleRight');

  const nixieLatency = document.getElementById('nixieLatency');
  const nixieListeners = document.getElementById('nixieListeners');
  const streamUrlField = document.getElementById('streamUrlField');
  const btnCopyUrl = document.getElementById('btnCopyUrl');
  const copyUrlBtnText = document.getElementById('copyUrlBtnText');

  // Tuning Elements
  const displayReceiverFreq = document.getElementById('displayReceiverFreq');
  const displayBroadcastFreq = document.getElementById('displayBroadcastFreq');
  const stereoLockLamp = document.getElementById('stereoLockLamp');
  const stereoLockText = document.getElementById('stereoLockText');
  const knobTuning = document.getElementById('knobTuning');
  const valTuning = document.getElementById('valTuning');
  const btnTuneDown = document.getElementById('btnTuneDown');
  const btnTuneUp = document.getElementById('btnTuneUp');
  const btnSnapTune = document.getElementById('btnSnapTune');
  const rfMeterFill = document.getElementById('rfMeterFill');
  const rfSignalPercent = document.getElementById('rfSignalPercent');

  // Knobs & Pots
  const knobInputGain = document.getElementById('knobInputGain');
  const valInputGain = document.getElementById('valInputGain');
  const potInputTrim = document.getElementById('potInputTrim');
  const valInputTrim = document.getElementById('valInputTrim');
  const knobDrive = document.getElementById('knobDrive');
  const valDrive = document.getElementById('valDrive');
  const knobLowCut = document.getElementById('knobLowCut');
  const valLowCut = document.getElementById('valLowCut');
  const knobBuffer = document.getElementById('knobBuffer');
  const valBuffer = document.getElementById('valBuffer');
  const knobAirTone = document.getElementById('knobAirTone');
  const valAirTone = document.getElementById('valAirTone');

  const trackSend = document.getElementById('trackSend');
  const capSend = document.getElementById('capSend');
  const trackReturn = document.getElementById('trackReturn');
  const valFaderLevel = document.getElementById('valFaderLevel');
  const potOutputTrim = document.getElementById('potOutputTrim');
  const valOutputTrim = document.getElementById('valOutputTrim');

  const potStaticMix = document.getElementById('potStaticMix');
  const valStaticMix = document.getElementById('valStaticMix');
  const potWhistle = document.getElementById('potWhistle');
  const valWhistle = document.getElementById('valWhistle');
  const potBandwidth = document.getElementById('potBandwidth');
  const valBandwidth = document.getElementById('valBandwidth');
  const potDrift = document.getElementById('potDrift');
  const valDrift = document.getElementById('valDrift');

  // Toggles
  const togglePad = document.getElementById('togglePad');
  const toggleLowLatency = document.getElementById('toggleLowLatency');
  const toggleMonoCheck = document.getElementById('toggleMonoCheck');
  const togglePhase = document.getElementById('togglePhase');
  const toggleSquelch = document.getElementById('toggleSquelch');
  const btnSnapDefaultPreamp = document.getElementById('btnSnapDefaultPreamp');

  const btnMuteL = document.getElementById('btnMuteL');
  const btnMuteR = document.getElementById('btnMuteR');
  const btnQuickMono = document.getElementById('btnQuickMono');
  const slideLink = document.getElementById('slideLink');
  const linkStateLabel = document.getElementById('linkStateLabel');

  // Stream Quality Presets Buttons
  const pillWs = document.getElementById('pillWs');
  const pill320k = document.getElementById('pill320k');
  const pill128k = document.getElementById('pill128k');
  const presetTiles = [pillWs, pill320k, pill128k];

  // DAW Telemetry Elements
  const dawSyncLed = document.getElementById('dawSyncLed');
  const inputTrackName = document.getElementById('inputTrackName');
  const dawBpmText = document.getElementById('dawBpmText');
  const dawTimeSigText = document.getElementById('dawTimeSigText');
  const dawTimecodeText = document.getElementById('dawTimecodeText');
  const dawKeyText = document.getElementById('dawKeyText');
  const cardKey = document.getElementById('cardKey');

  // -------------------------------------------------------------------------
  // 1. AudioContext & WebAudio Processing Pipeline
  // -------------------------------------------------------------------------
  function initAudioContext() {
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContextClass({ latencyHint: 'interactive' });

      // Master Gain
      masterGain = audioCtx.createGain();
      const initialMasterVol = Math.pow(faderReturn, 2.5) * 1.5;
      masterGain.gain.setValueAtTime(initialMasterVol, audioCtx.currentTime);

      // Output Trim Gain
      outputTrimGainNode = audioCtx.createGain();
      outputTrimGainNode.gain.setValueAtTime(outputTrimMultiplier, audioCtx.currentTime);

      // Splitter & Analysers for Dual VU Meters
      splitter = audioCtx.createChannelSplitter(2);
      analyserLeft = audioCtx.createAnalyser();
      analyserRight = audioCtx.createAnalyser();
      analyserLeft.fftSize = 512;
      analyserRight.fftSize = 512;

      // Carrier Reception & Filtering Nodes
      streamAudioGain = audioCtx.createGain();
      streamAudioGain.gain.setValueAtTime(1.0, audioCtx.currentTime);

      streamBandpass = audioCtx.createBiquadFilter();
      streamBandpass.type = 'lowpass';
      streamBandpass.frequency.setValueAtTime(20000, audioCtx.currentTime);

      // High-Pass Low Cut Filter (20Hz - 400Hz)
      lowCutFilter = audioCtx.createBiquadFilter();
      lowCutFilter.type = 'highpass';
      lowCutFilter.frequency.setValueAtTime(lowCutFreq, audioCtx.currentTime);
      lowCutFilter.Q.setValueAtTime(0.707, audioCtx.currentTime);

      // Air Tone High-Shelf EQ (-6dB to +6dB @ 10kHz)
      airToneFilter = audioCtx.createBiquadFilter();
      airToneFilter.type = 'highshelf';
      airToneFilter.frequency.setValueAtTime(10000, audioCtx.currentTime);
      airToneFilter.gain.setValueAtTime(airToneDb, audioCtx.currentTime);

      // Routing: Stream Processor -> Low Cut -> Air Tone -> Stream Audio Gain -> IF Bandpass -> Master Gain
      // Master Gain -> Output Trim Gain -> Destination & Splitter (Meters)
      streamAudioGain.connect(streamBandpass);
      streamBandpass.connect(masterGain);

      masterGain.connect(outputTrimGainNode);
      outputTrimGainNode.connect(audioCtx.destination);
      outputTrimGainNode.connect(splitter);
      splitter.connect(analyserLeft, 0);
      splitter.connect(analyserRight, 1);

      // 512-frame script processor: real-time streaming audio pipeline
      streamProcessor = audioCtx.createScriptProcessor(512, 0, 2);
      streamProcessor.onaudioprocess = function (e) {
        const outL = e.outputBuffer.getChannelData(0);
        const outR = e.outputBuffer.getChannelData(1);
        const count = outL.length;

        const preRollFrames = Math.max(960, Math.round(jitterBufferMs * 48 * 0.35));

        if (isBuffering) {
          if (ringBufferedFrames >= preRollFrames) {
            isBuffering = false;
            consecutiveEmptyCycles = 0;
          } else {
            outL.fill(0);
            outR.fill(0);
            return;
          }
        }

        const available = Math.min(count, ringBufferedFrames);

        if (available > 0) {
          consecutiveEmptyCycles = 0;
          const phase = isPhaseInverted ? -1.0 : 1.0;
          const pad = isPadActive ? 0.1 : 1.0;
          const gain = inputTrimGain * preampGainLinear * pad;

          for (let i = 0; i < available; i++) {
            let l = ringBufferL[ringReadPos] * gain;
            let r = ringBufferR[ringReadPos] * gain * phase;
            ringReadPos = (ringReadPos + 1) & (RING_BUFFER_SIZE - 1);

            // Analog Tube Drive Soft Saturation
            if (driveLevel > 0.02) {
              const driveFactor = 1.0 + driveLevel * 2.8;
              l = Math.tanh(l * driveFactor) / (1.0 + driveLevel * 0.4);
              r = Math.tanh(r * driveFactor) / (1.0 + driveLevel * 0.4);
            }

            // Mono Summing Check
            if (isMonoCheck) {
              const mono = (l + r) * 0.5;
              l = mono;
              r = mono;
            }

            // Channel Mutes
            outL[i] = isMuteL ? 0 : l;
            outR[i] = isMuteR ? 0 : r;
          }

          ringBufferedFrames -= available;

          if (available < count) {
            for (let i = available; i < count; i++) {
              outL[i] = 0;
              outR[i] = 0;
            }
          }
        } else {
          outL.fill(0);
          outR.fill(0);
          consecutiveEmptyCycles++;
          if (consecutiveEmptyCycles > 15) {
            isBuffering = true;
          }
        }
      };

      streamProcessor.connect(lowCutFilter);
      lowCutFilter.connect(airToneFilter);
      airToneFilter.connect(streamAudioGain);

      initSuperheterodyneStatic();
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
  }

  function initSuperheterodyneStatic() {
    if (!audioCtx) return;
    if (noiseSource) return;

    // 3-second continuous non-repeating pink noise + atmospheric crackle buffer
    const bufferSize = audioCtx.sampleRate * 3;
    const noiseBuffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;

    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      let pink = b0 + b1 + b2 + white * 0.5362;
      // Atmospheric radio dust crackle & lightning pops
      if (Math.random() < 0.0018) pink += (Math.random() * 2 - 1) * 3.2;
      if (Math.random() < 0.0004) pink += (Math.random() * 2 - 1) * 5.5;
      data[i] = pink * 0.14;
    }

    noiseSource = audioCtx.createBufferSource();
    noiseSource.buffer = noiseBuffer;
    noiseSource.loop = true;

    noiseFilter = audioCtx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.setValueAtTime(2000, audioCtx.currentTime);
    noiseFilter.Q.setValueAtTime(1.3, audioCtx.currentTime);

    noiseGain = audioCtx.createGain();
    noiseGain.gain.setValueAtTime(0.0, audioCtx.currentTime);

    noiseSource.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(masterGain);
    noiseSource.start();

    // Heterodyne Sweep Oscillator
    whistleOsc = audioCtx.createOscillator();
    whistleOsc.type = 'sine';
    whistleOsc.frequency.setValueAtTime(1200, audioCtx.currentTime);

    whistleGain = audioCtx.createGain();
    whistleGain.gain.setValueAtTime(0.0, audioCtx.currentTime);

    whistleOsc.connect(whistleGain);
    whistleGain.connect(masterGain);
    whistleOsc.start();

    updateRadioStaticMix();
  }

  // -------------------------------------------------------------------------
  // 2. Superheterodyne Tuning & RF Static Physics
  // -------------------------------------------------------------------------
  function updateRadioStaticMix() {
    if (!audioCtx || !streamAudioGain || !noiseGain || !whistleGain) return;

    const delta = Math.abs(receiverFreq - broadcastFreq);
    const now = audioCtx.currentTime;

    const rfPercent = Math.max(0, Math.min(100, Math.round((1.0 - Math.min(1.0, delta / 1.6)) * 100)));
    if (rfMeterFill) rfMeterFill.style.width = `${rfPercent}%`;
    if (rfSignalPercent) rfSignalPercent.textContent = `${rfPercent}%`;

    if (!staticEngineActive) {
      streamAudioGain.gain.setTargetAtTime(1.0, now, 0.04);
      streamBandpass.frequency.setTargetAtTime(20000, now, 0.04);
      noiseGain.gain.setTargetAtTime(0.0, now, 0.04);
      whistleGain.gain.setTargetAtTime(0.0, now, 0.04);
      setLockUI(true, 'BYPASS');
      return;
    }

    if (delta <= 0.12) {
      // In Lock: Crisp broadcast audio + authentic baseline vintage atmospheric airwave hiss
      streamAudioGain.gain.setTargetAtTime(1.0, now, 0.04);
      streamBandpass.frequency.setTargetAtTime(20000, now, 0.04);

      // Vintage atmospheric background hiss floor: clearly audible when staticMixLevel is turned up!
      const tunedHiss = staticMixLevel * 0.12;
      noiseGain.gain.setTargetAtTime(tunedHiss, now, 0.04);
      whistleGain.gain.setTargetAtTime(0.0, now, 0.04);

      setLockUI(true, 'LOCKED');
      if (valTuning) valTuning.textContent = `CARRIER: ${receiverFreq.toFixed(1)} MHz [TUNED]`;
    } else if (delta <= 1.5) {
      // Off-tune: Audio muffles, static hiss rises, heterodyne whistle beats
      const errRatio = (delta - 0.12) / 1.38;
      const audioVol = Math.max(0.02, Math.pow(1.0 - errRatio, 1.8));
      const cutoff = Math.max(800, 16000 * Math.pow(1.0 - errRatio, 1.5) * ifBandwidth);
      streamAudioGain.gain.setTargetAtTime(audioVol, now, 0.04);
      streamBandpass.frequency.setTargetAtTime(cutoff, now, 0.04);

      // Atmospheric static noise rises rapidly
      const noiseVol = (0.12 + errRatio * 0.45) * staticMixLevel;
      noiseGain.gain.setTargetAtTime(noiseVol, now, 0.04);

      // Heterodyne whistle beat frequency sweep
      const whistlePitch = Math.max(120, Math.min(3800, delta * 1750));
      whistleOsc.frequency.setTargetAtTime(whistlePitch, now, 0.02);

      const whistleVol = Math.max(0.0, (1.0 - errRatio * 0.75) * 0.22 * whistleLevel);
      whistleGain.gain.setTargetAtTime(whistleVol, now, 0.04);

      setLockUI(false, delta < 0.4 ? 'WEAK SIGNAL' : 'INTERFERENCE');
      if (valTuning) valTuning.textContent = `CARRIER: ${receiverFreq.toFixed(1)} MHz [STATIC]`;
    } else {
      // Completely Detuned: Audio silent, open airwave radio roar & static
      streamAudioGain.gain.setTargetAtTime(0.0, now, 0.04);

      // Squelch attenuates open static if active
      const squelchFactor = squelchActive ? 0.35 : 1.0;
      const noiseVol = 0.50 * staticMixLevel * squelchFactor;
      noiseGain.gain.setTargetAtTime(noiseVol, now, 0.04);
      whistleGain.gain.setTargetAtTime(0.0, now, 0.04);

      setLockUI(false, squelchActive ? 'SQUELCHED' : 'SEARCHING');
      if (valTuning) valTuning.textContent = `CARRIER: ${receiverFreq.toFixed(1)} MHz [DETUNED]`;
    }
  }

  function setLockUI(isLocked, text) {
    if (!stereoLockLamp || !stereoLockText) return;
    if (isLocked) {
      stereoLockLamp.className = 'stereo-lock-lamp';
      stereoLockText.textContent = text;
      stereoLockText.style.color = '#22c55e';
    } else {
      stereoLockLamp.className = 'stereo-lock-lamp detuned';
      stereoLockText.textContent = text;
      stereoLockText.style.color = '#ef4444';
    }
  }

  function setBroadcastFrequency(freq) {
    broadcastFreq = Math.max(88.0, Math.min(108.0, Math.round(freq * 10) / 10));
    if (displayBroadcastFreq) displayBroadcastFreq.textContent = `${broadcastFreq.toFixed(1)} MHz`;
    updateRadioStaticMix();
  }

  // -------------------------------------------------------------------------
  // 3. Real-Time WebSocket Web Audio Pipeline (Instant Multi-Tier Presets)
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
        host = 'arab-architecture-teach-monsters.trycloudflare.com';
        proto = 'wss:';
      }
    }
    return `${proto}//${host}/ws`;
  }

  function startWebSocketStream() {
    stopWebSocketStream();
    initAudioContext();

    const wsUrl = getWsUrl();
    console.log('[SUN LO] Connecting Real-Time WebSocket to', wsUrl);

    try {
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        console.log('[SUN LO] Connected to Real-Time Broadcast Stream');
        updateConnectionStatus(true);
        // Request selected quality tier immediately
        ws.send(JSON.stringify({ type: 'set_tier', tier: audioTier }));

        pingInterval = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
          }
        }, 2000);
      };

      ws.onmessage = (event) => {
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data);
            handleServerMessage(msg);
          } catch (e) {}
        } else if (event.data instanceof ArrayBuffer) {
          handleAudioPacket(event.data);
        }
      };

      ws.onclose = () => {
        console.log('[SUN LO] WebSocket connection closed');
        updateConnectionStatus(false);
        clearInterval(pingInterval);
        if (isPlaying) {
          setTimeout(startWebSocketStream, 1500);
        }
      };

      ws.onerror = (err) => {
        console.warn('[SUN LO] WebSocket error:', err);
      };
    } catch (e) {
      console.error('[SUN LO] Failed to start WebSocket:', e);
    }
  }

  function stopWebSocketStream() {
    if (pingInterval) {
      clearInterval(pingInterval);
      pingInterval = null;
    }
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
    ringBufferedFrames = 0;
    ringWritePos = 0;
    ringReadPos = 0;
    isBuffering = true;
    updateConnectionStatus(false);
  }

  // Handle incoming PCM Int16 or Float32 audio packets
  function handleAudioPacket(buffer) {
    if (!isPlaying) return;

    const int16View = new Int16Array(buffer);
    const totalSamples = int16View.length;
    const frames = totalSamples / 2;

    const availableSpace = RING_BUFFER_SIZE - ringBufferedFrames;
    const writeCount = Math.min(frames, availableSpace);

    for (let i = 0; i < writeCount; i++) {
      const idx = (ringWritePos + i) & (RING_BUFFER_SIZE - 1);
      ringBufferL[idx] = int16View[i * 2] / 32768.0;
      ringBufferR[idx] = int16View[i * 2 + 1] / 32768.0;
    }

    ringWritePos = (ringWritePos + writeCount) & (RING_BUFFER_SIZE - 1);
    ringBufferedFrames += writeCount;
  }

  function handleServerMessage(msg) {
    if (msg.type === 'pong' && msg.t) {
      currentPingMs = Math.round(performance.now() - msg.t);
      const displayMs = Math.max(12, Math.min(99, Math.round(currentPingMs + jitterBufferMs * 0.4)));
      if (nixieLatency) nixieLatency.textContent = displayMs;
    } else if (msg.type === 'status') {
      if (msg.frequency) setBroadcastFrequency(msg.frequency);
      if (msg.listenersCount !== undefined && nixieListeners) nixieListeners.textContent = msg.listenersCount;
      if (msg.daw) updateDawUI(msg.daw);
      setTransmitterState(msg.live);
    } else if (msg.type === 'tier_ack') {
      console.log('[SUN LO] Server acknowledged audio tier:', msg.tier);
    }
  }

  function updateConnectionStatus(connected) {
    if (rackStatusDot) {
      rackStatusDot.className = connected ? 'status-indicator-lamp live' : 'status-indicator-lamp';
    }
    if (broadcastBadge) {
      broadcastBadge.textContent = connected ? 'LIVE' : 'IDLE';
      broadcastBadge.className = connected ? 'insignia-badge live' : 'insignia-badge';
    }
  }

  function setTransmitterState(isLive) {
    isTransmitting = !!isLive;
    if (isTransmitting) {
      if (bannerText) bannerText.textContent = `ST-1 BROADCASTING LIVE // ${broadcastFreq.toFixed(1)} MHz`;
    } else {
      if (bannerText) bannerText.textContent = `ST-1 STANDBY // WAITING FOR DAW CARRIER`;
    }
  }

  function updateDawUI(daw) {
    if (!daw) return;
    dawSession = Object.assign(dawSession, daw);
    if (inputTrackName) inputTrackName.value = dawSession.trackName || 'MASTER BUS // MIXDOWN';
    if (dawBpmText) dawBpmText.textContent = (dawSession.bpm || 120.0).toFixed(1);
    if (dawTimeSigText) dawTimeSigText.textContent = dawSession.timeSig || '4/4';
    if (dawKeyText) dawKeyText.textContent = dawSession.key || 'C MIN';
    if (dawTimecodeText) dawTimecodeText.textContent = dawSession.timecode || '00:00.0';
    if (dawSyncLed) {
      dawSyncLed.style.background = dawSession.isPlaying ? '#22c55e' : '#eab308';
      dawSyncLed.style.boxShadow = dawSession.isPlaying ? '0 0 6px #22c55e' : '0 0 4px #eab308';
    }
  }

  // -------------------------------------------------------------------------
  // 4. Instant Multi-Tier Presets Switching (Zero-Lag)
  // -------------------------------------------------------------------------
  function switchPreset(targetTier) {
    if (audioTier === targetTier) return;
    audioTier = targetTier;

    presetTiles.forEach((tile) => {
      if (tile) tile.classList.toggle('active', tile.getAttribute('data-engine') === targetTier);
    });

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'set_tier', tier: targetTier }));
    }
  }

  presetTiles.forEach((tile) => {
    if (!tile) return;
    tile.addEventListener('click', () => {
      const target = tile.getAttribute('data-engine');
      switchPreset(target);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Playback Controller
  // -------------------------------------------------------------------------
  function startPlayback() {
    initAudioContext();
    isPlaying = true;
    if (playSwitchGem) playSwitchGem.classList.add('playing');
    if (playSwitchCaption) playSwitchCaption.textContent = 'LISTENING (CLICK TO STOP)';
    startWebSocketStream();
  }

  function stopPlayback() {
    isPlaying = false;
    if (playSwitchGem) playSwitchGem.classList.remove('playing');
    if (playSwitchCaption) playSwitchCaption.textContent = 'START LISTENING (PLAY)';
    stopWebSocketStream();
  }

  btnTogglePlay.addEventListener('click', () => {
    if (isPlaying) {
      stopPlayback();
    } else {
      startPlayback();
    }
  });

  btnLiveSnap.addEventListener('click', () => {
    const targetFrames = Math.max(480, Math.round(jitterBufferMs * 48 * 0.25));
    if (ringBufferedFrames > targetFrames) {
      const drop = ringBufferedFrames - targetFrames;
      ringReadPos = (ringReadPos + drop) & (RING_BUFFER_SIZE - 1);
      ringBufferedFrames = targetFrames;
    }
    isBuffering = false;
    consecutiveEmptyCycles = 0;
    const label = btnLiveSnap.querySelector('.btn-label');
    if (label) {
      label.textContent = 'SYNCED';
      setTimeout(() => { label.textContent = 'SNAP'; }, 800);
    }
  });

  // -------------------------------------------------------------------------
  // 6. Interactive Knobs & Pots (Spinnable Drag + Wheel + Double Click Reset)
  // -------------------------------------------------------------------------
  function bindRotaryKnob(el, readoutEl, minVal, maxVal, defaultVal, formatFn, onVal) {
    if (!el) return null;
    let isDragging = false;
    let startY = 0;
    let currentVal = defaultVal;

    const update = (v, fireCallback = true) => {
      currentVal = Math.max(minVal, Math.min(maxVal, v));
      el.setAttribute('data-val', currentVal);
      const norm = (currentVal - minVal) / (maxVal - minVal);
      const angle = -135 + norm * 270;
      el.style.transform = `rotate(${angle}deg)`;
      if (readoutEl) readoutEl.textContent = formatFn(currentVal);
      if (fireCallback && onVal) onVal(currentVal);
    };

    // Initialize with default value
    update(defaultVal, false);

    // Pointer events for vertical mouse drag
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      isDragging = true;
      startY = e.clientY;
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      document.body.classList.add('knob-dragging');
      initAudioContext();
    });

    el.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      e.preventDefault();
      const dy = startY - e.clientY; // Upward drag is positive (increase), downward is negative (decrease)
      startY = e.clientY;
      const range = maxVal - minVal;
      // 140px drag covers the entire range smoothly
      const delta = (dy / 140) * range;
      update(currentVal + delta, true);
    });

    const stopDrag = (e) => {
      if (isDragging) {
        isDragging = false;
        try { el.releasePointerCapture(e.pointerId); } catch (_) {}
        document.body.classList.remove('knob-dragging');
      }
    };

    el.addEventListener('pointerup', stopDrag);
    el.addEventListener('pointercancel', stopDrag);

    // Mouse wheel fine tuning
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const range = maxVal - minVal;
      const step = (range * 0.02) * (e.deltaY < 0 ? 1 : -1);
      update(currentVal + step, true);
      initAudioContext();
    }, { passive: false });

    // Double-click to reset back to factory default!
    el.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      update(defaultVal, true);
      if (readoutEl) {
        readoutEl.style.transition = 'color 0.15s ease';
        readoutEl.style.color = '#dc2626';
        setTimeout(() => { readoutEl.style.color = ''; }, 300);
      }
      initAudioContext();
    });

    return {
      setVal: (v) => update(v, true),
      reset: () => update(defaultVal, true),
      getVal: () => currentVal
    };
  }

  // --- Module 1 Knobs ---
  // Knob 1: Input Trim (-12 to +12 dB) [Default: 0 dB]
  const ctrlInputTrim = bindRotaryKnob(potInputTrim, valInputTrim, -12, 12, 0, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`, (v) => {
    inputTrimGain = Math.pow(10, v / 20.0);
  });

  // Knob 2: Broadcast Gain (-80 to +10 dB) [Default: 0 dB]
  const ctrlInputGain = bindRotaryKnob(knobInputGain, valInputGain, -80, 10, 0, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`, (v) => {
    preampGainDb = v;
    preampGainLinear = v <= -78 ? 0.0001 : Math.pow(10, v / 20.0);
  });

  // Knob 3: Drive & Saturation (0.0 to 1.0) [Default: 0.2 / WARM]
  const ctrlDrive = bindRotaryKnob(knobDrive, valDrive, 0.0, 1.0, 0.2, (v) => {
    if (v <= 0.02) return 'CLEAN';
    if (v < 0.35) return 'WARM';
    if (v < 0.70) return 'DRIVE';
    return 'HOT';
  }, (v) => {
    driveLevel = v;
  });

  // Knob 4: Low Cut Filter (20 to 400 Hz) [Default: 20 Hz / FLAT]
  const ctrlLowCut = bindRotaryKnob(knobLowCut, valLowCut, 20, 400, 20, (v) => v <= 22 ? 'FLAT' : `${Math.round(v)} Hz`, (v) => {
    lowCutFreq = v;
    if (lowCutFilter && audioCtx) {
      lowCutFilter.frequency.setTargetAtTime(v, audioCtx.currentTime, 0.02);
    }
  });

  // Knob 5: Jitter Buffer (50 to 500 ms) [Default: 100 ms]
  const ctrlBuffer = bindRotaryKnob(knobBuffer, valBuffer, 50, 500, 100, (v) => `${Math.round(v)}ms`, (v) => {
    jitterBufferMs = Math.round(v);
  });

  // Knob 6: Air Tone High Shelf EQ (-6 to +6 dB) [Default: 0 dB]
  const ctrlAirTone = bindRotaryKnob(knobAirTone, valAirTone, -6, 6, 0, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`, (v) => {
    airToneDb = v;
    if (airToneFilter && audioCtx) {
      airToneFilter.gain.setTargetAtTime(v, audioCtx.currentTime, 0.02);
    }
  });

  // --- Module 2 Knobs ---
  // Left Pot: Send Trim (0.0 to 1.0) [Default: 0.75 / 0.0 dB]
  let ctrlReturn = null;
  const ctrlSendTrim = bindRotaryKnob(trackSend, capSend, 0, 1, 0.75, (v) => {
    let dB = 0;
    if (v >= 0.75) dB = ((v - 0.75) / 0.25) * 10.0;
    else if (v > 0.05) dB = -40.0 + ((v - 0.05) / 0.70) * 40.0;
    else dB = -999;
    return dB <= -80 ? '-oo dB' : `${dB >= 0 ? '+' : ''}${dB.toFixed(1)} dB`;
  }, (v) => {
    faderSend = v;
    if (fadersLinked && ctrlReturn) {
      ctrlReturn.setVal(v);
    }
  });

  // Center Master Red Knob: Broadcast Level (0.0 to 1.0) [Default: 0.75 / 0.0 dB]
  ctrlReturn = bindRotaryKnob(trackReturn, valFaderLevel, 0, 1, 0.75, (v) => {
    let dB = 0;
    if (v >= 0.75) dB = ((v - 0.75) / 0.25) * 10.0;
    else if (v > 0.05) dB = -40.0 + ((v - 0.05) / 0.70) * 40.0;
    else dB = -999;
    return dB <= -80 ? '-oo dB' : `${dB >= 0 ? '+' : ''}${dB.toFixed(1)} dB`;
  }, (v) => {
    faderReturn = v;
    if (fadersLinked) {
      faderSend = v;
      if (ctrlSendTrim) ctrlSendTrim.setVal(v);
    }
    if (masterGain && audioCtx) {
      const gainVal = Math.pow(v, 2.5) * 1.5;
      masterGain.gain.setTargetAtTime(gainVal, audioCtx.currentTime, 0.02);
    }
  });

  // Right Pot: Master Output Trim (0.0 to 1.0) [Default: 0.75 / 0.0 dB]
  const ctrlOutputTrim = bindRotaryKnob(potOutputTrim, valOutputTrim, 0, 1, 0.75, (v) => {
    let dB = 0;
    if (v >= 0.75) dB = ((v - 0.75) / 0.25) * 6.0;
    else if (v > 0.05) dB = -30.0 + ((v - 0.05) / 0.70) * 30.0;
    else dB = -999;
    return dB <= -60 ? '-oo dB' : `${dB >= 0 ? '+' : ''}${dB.toFixed(1)} dB`;
  }, (v) => {
    outputTrimMultiplier = Math.pow(v / 0.75, 2.0);
    if (outputTrimGainNode && audioCtx) {
      outputTrimGainNode.gain.setTargetAtTime(outputTrimMultiplier, audioCtx.currentTime, 0.02);
    }
  });

  // --- Module 3 Knobs ---
  // Knob 10: Carrier Tuning (88.0 to 108.0 MHz) [Default: 98.5 MHz]
  const ctrlTuning = bindRotaryKnob(knobTuning, displayReceiverFreq, 88.0, 108.0, 98.5, (v) => `${v.toFixed(1)} MHz`, (v) => {
    receiverFreq = Math.round(v * 10) / 10;
    updateRadioStaticMix();
  });

  // Knob 11: Static Mix Level (0 to 100%) [Default: 60%]
  const ctrlStaticMix = bindRotaryKnob(potStaticMix, valStaticMix, 0, 100, 60, (v) => `${Math.round(v)}%`, (v) => {
    staticMixLevel = v / 100.0;
    updateRadioStaticMix();
  });

  // Knob 12: Whistle Beat Tone Level (0 to 100%) [Default: 50%]
  const ctrlWhistle = bindRotaryKnob(potWhistle, valWhistle, 0, 100, 50, (v) => `${Math.round(v)}%`, (v) => {
    whistleLevel = v / 100.0;
    updateRadioStaticMix();
  });

  // Knob 13: IF Bandwidth (0.1 to 1.0) [Default: 0.8 / WIDE FM]
  const ctrlBandwidth = bindRotaryKnob(potBandwidth, valBandwidth, 0.1, 1.0, 0.8, (v) => v > 0.6 ? 'WIDE FM' : (v > 0.35 ? 'MID FM' : 'NARROW AM'), (v) => {
    ifBandwidth = v;
    updateRadioStaticMix();
  });

  // Knob 14: Analog Frequency Drift (0 to 100%) [Default: 25%]
  const ctrlDrift = bindRotaryKnob(potDrift, valDrift, 0, 100, 25, (v) => `${Math.round(v)}%`, (v) => {
    driftLevel = v / 100.0;
  });

  // -------------------------------------------------------------------------
  // 7. Tactile Buttons & Reset Preamp Defaults
  // -------------------------------------------------------------------------
  function bindToggle(el, onChange) {
    if (!el) return;
    el.addEventListener('click', () => {
      const active = el.classList.toggle('active');
      if (onChange) onChange(active);
    });
  }

  bindToggle(togglePad, (active) => { isPadActive = active; });
  bindToggle(toggleLowLatency, (active) => {
    if (ctrlBuffer) ctrlBuffer.setVal(active ? 50 : 150);
  });
  bindToggle(togglePhase, (active) => { isPhaseInverted = active; });
  bindToggle(toggleSquelch, (active) => {
    squelchActive = active;
    updateRadioStaticMix();
  });

  function setMonoCheck(active) {
    isMonoCheck = active;
    if (toggleMonoCheck) toggleMonoCheck.classList.toggle('active', active);
    if (btnQuickMono) btnQuickMono.classList.toggle('active', active);
  }
  if (toggleMonoCheck) toggleMonoCheck.addEventListener('click', () => setMonoCheck(!isMonoCheck));
  if (btnQuickMono) btnQuickMono.addEventListener('click', () => setMonoCheck(!isMonoCheck));

  if (btnMuteL) {
    btnMuteL.addEventListener('click', () => {
      isMuteL = !isMuteL;
      btnMuteL.classList.toggle('active', isMuteL);
    });
  }
  if (btnMuteR) {
    btnMuteR.addEventListener('click', () => {
      isMuteR = !isMuteR;
      btnMuteR.classList.toggle('active', isMuteR);
    });
  }

  if (slideLink) {
    slideLink.addEventListener('click', () => {
      fadersLinked = !fadersLinked;
      slideLink.classList.toggle('active', fadersLinked);
      if (linkStateLabel) linkStateLabel.textContent = fadersLinked ? 'STEREO LINK' : 'UNLINKED';
    });
  }

  // Reset Input Preamp to Default Factory Settings
  if (btnSnapDefaultPreamp) {
    btnSnapDefaultPreamp.addEventListener('click', () => {
      if (ctrlInputTrim) ctrlInputTrim.reset();
      if (ctrlInputGain) ctrlInputGain.reset();
      if (ctrlDrive) ctrlDrive.reset();
      if (ctrlLowCut) ctrlLowCut.reset();
      if (ctrlBuffer) ctrlBuffer.reset();
      if (ctrlAirTone) ctrlAirTone.reset();

      isPadActive = false;
      if (togglePad) togglePad.classList.remove('active');
      setMonoCheck(false);
      isMuteL = false;
      isMuteR = false;
      if (btnMuteL) btnMuteL.classList.remove('active');
      if (btnMuteR) btnMuteR.classList.remove('active');

      const label = btnSnapDefaultPreamp.querySelector('.btn-label');
      if (label) {
        label.textContent = 'RESET!';
        setTimeout(() => { label.textContent = 'DEFAULT'; }, 800);
      }
    });
  }

  // Tuning Step Buttons
  if (btnTuneDown) btnTuneDown.addEventListener('click', () => { if (ctrlTuning) ctrlTuning.setVal(receiverFreq - 0.1); });
  if (btnTuneUp) btnTuneUp.addEventListener('click', () => { if (ctrlTuning) ctrlTuning.setVal(receiverFreq + 0.1); });
  if (btnSnapTune) btnSnapTune.addEventListener('click', () => { if (ctrlTuning) ctrlTuning.setVal(broadcastFreq); });

  // Cycle Musical Key
  if (cardKey) {
    cardKey.addEventListener('click', () => {
      keyIndex = (keyIndex + 1) % keyList.length;
      dawSession.key = keyList[keyIndex];
      if (dawKeyText) dawKeyText.textContent = dawSession.key;
    });
  }

  // APK and Local File URL Config
  if (streamUrlField) {
    const savedUrl = localStorage.getItem('sunlo_stream_url');
    if (savedUrl) streamUrlField.value = savedUrl;
    if (window.location.protocol === 'file:') {
      streamUrlField.removeAttribute('readonly');
      streamUrlField.placeholder = 'Enter DAW IP / Tunnel URL';
      streamUrlField.addEventListener('change', () => {
        localStorage.setItem('sunlo_stream_url', streamUrlField.value.trim());
        if (isPlaying) startWebSocketStream();
      });
    }
  }

  // Copy Broadcast Link
  if (btnCopyUrl) {
    btnCopyUrl.addEventListener('click', () => {
      const url = (streamUrlField && streamUrlField.value.trim()) || window.location.href;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => {
          if (copyUrlBtnText) {
            copyUrlBtnText.textContent = 'COPIED!';
            setTimeout(() => { copyUrlBtnText.textContent = 'COPY LINK'; }, 1800);
          }
        });
      } else {
        if (streamUrlField) streamUrlField.select();
        document.execCommand('copy');
        if (copyUrlBtnText) {
          copyUrlBtnText.textContent = 'COPIED!';
          setTimeout(() => { copyUrlBtnText.textContent = 'COPY LINK'; }, 1800);
        }
      }
    });
  }

  // -------------------------------------------------------------------------
  // 8. Responsive Scale Picker (1080p FIT)
  // -------------------------------------------------------------------------
  let activeScaleMode = 'fit';

  function applyScale(scaleVal) {
    if (!consoleChassis) return;
    if (window.innerWidth <= 880) {
      consoleChassis.style.transform = 'none';
      consoleChassis.style.maxWidth = '100%';
      return;
    }
    if (scaleVal === 'fit') {
      const availH = window.innerHeight - 20;
      const availW = window.innerWidth - 20;
      const baseW = 1080;
      const baseH = consoleChassis.scrollHeight || 640;
      const scale = Math.min(1.0, availH / baseH, availW / baseW);
      consoleChassis.style.transform = scale < 0.99 ? `scale(${scale.toFixed(3)})` : 'none';
      consoleChassis.style.maxWidth = `${baseW}px`;
    } else {
      const s = parseFloat(scaleVal);
      consoleChassis.style.transform = (s !== 1.0) ? `scale(${s})` : 'none';
      consoleChassis.style.maxWidth = `${Math.round(1080 * s)}px`;
    }
  }

  // Mobile Section Navigation Switcher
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

  document.querySelectorAll('.scale-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.scale-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeScaleMode = btn.getAttribute('data-scale');
      applyScale(activeScaleMode);
    });
  });

  window.addEventListener('resize', () => {
    if (activeScaleMode === 'fit') applyScale('fit');
  });

  setTimeout(() => applyScale('fit'), 100);

  // Background tab audio resume
  function ensureAudioActive() {
    if (audioCtx && isPlaying && audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ensureAudioActive(); });
  window.addEventListener('focus', ensureAudioActive);
  document.addEventListener('click', ensureAudioActive);

  // -------------------------------------------------------------------------
  // 9. Analog Curved VU Meter Ballistics Animation
  // -------------------------------------------------------------------------
  const dataL = new Uint8Array(256);
  const dataR = new Uint8Array(256);

  function animateMeters() {
    requestAnimationFrame(animateMeters);

    let pL = 0;
    let pR = 0;

    if (analyserLeft && analyserRight && isPlaying) {
      analyserLeft.getByteTimeDomainData(dataL);
      analyserRight.getByteTimeDomainData(dataR);

      let sumL = 0;
      let sumR = 0;
      for (let i = 0; i < dataL.length; i++) {
        const vl = (dataL[i] - 128) / 128.0;
        const vr = (dataR[i] - 128) / 128.0;
        sumL += vl * vl;
        sumR += vr * vr;
      }
      pL = Math.sqrt(sumL / dataL.length) * 2.8;
      pR = Math.sqrt(sumR / dataR.length) * 2.8;
    }

    // Map RMS (0 to 1.0) to VU scale (-38deg at rest to +38deg at peak)
    const targetAngleL = -38 + Math.min(1.0, pL) * 76;
    const targetAngleR = -38 + Math.min(1.0, pR) * 76;

    needleAngleL = (targetAngleL > needleAngleL)
      ? (needleAngleL * 0.35 + targetAngleL * 0.65)
      : (needleAngleL * 0.88 + targetAngleL * 0.12);

    needleAngleR = (targetAngleR > needleAngleR)
      ? (needleAngleR * 0.35 + targetAngleR * 0.65)
      : (needleAngleR * 0.88 + targetAngleR * 0.12);

    if (needleLeft) needleLeft.setAttribute('transform', `rotate(${needleAngleL}, 160, 140)`);
    if (needleRight) needleRight.setAttribute('transform', `rotate(${needleAngleR}, 160, 140)`);
  }

  animateMeters();

  // Initial Tuning Setup
  updateRadioStaticMix();

  // Fetch initial status from server
  fetch('/api/status')
    .then(r => r.json())
    .then(data => {
      if (data.frequency) setBroadcastFrequency(data.frequency);
      if (data.daw) updateDawUI(data.daw);
      if (data.listenersCount !== undefined && nixieListeners) nixieListeners.textContent = data.listenersCount;
      setTransmitterState(data.live);
    })
    .catch(() => {});

})();
