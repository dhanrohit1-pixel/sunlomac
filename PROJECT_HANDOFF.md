# SUN LO (Model ST-1) — Project Handoff Guide

**Last Updated:** 2026-12-24  
**Repository:** `https://github.com/dhanrohit1-pixel/sunlomac.git`  
**Current Version:** `v3.4.1` (server/relay/voice) · `v3.3.1` (macOS Standalone CoreAudio Tap)  
**Active Branches:**
- `main` (`ce43d3d`) — Standard edition (Windows + macOS VST3/AU/Standalone + Render cloud relay)
- `bef-special-edition` (`4d293d8`) — Special floral macOS edition (`SUN LO Bef Edition`, `com.sunlo.befedition`, `Bef1` / `aufx Bef1 SnLo`), synced with `v3.4.1` voice & relay fixes

> **Note for the next AI agent:** Always keep the local repo checked out on **`main`** after touching `bef-special-edition`. Never commit `.env` secrets, `.exe`/`.dll`/`.pkg`/`.zip`, or `node_modules/`. Always verify live behavior (don't claim physical DAW/mic audio was heard from automated tests).

---

## 1. What SUN LO Does

**SUN LO (Model ST-1)** is a real-time, studio-quality DAW & system-audio streaming plugin + browser receiver with built-in two-way **Talkback voice chat**:

- **Formats:**
  - **Windows:** VST3 + Standalone `.exe` (with WASAPI Loopback capture & selectable output device dropdown).
  - **macOS:** Universal 2 (`arm64;x86_64`) VST3, AU (`aufx St1a SnLo`), and Standalone `SUN LO.app` (native CoreAudio Process Tap on macOS 14.2+ for zero-driver system/per-app audio + CoreAudio input fallback for macOS 11–14.1).
  - **Web Receiver:** Pre-compressed single-bundle `receiver.html` served directly from the permanent cloud relay (`https://sunlo-relay.onrender.com`).
- **Audio Streaming Quality:**
  - Local TCP ingest from plugin → Node server on `127.0.0.1:9000` (`s16le`, `48000 Hz`, stereo).
  - Local HTTP/WebSocket control & UI server on `127.0.0.1:3000`.
  - FFmpeg **`libopus`** (`-application audio -compression_level 10`, `20 ms` frames):
    - `128k` (`opus_eco`)
    - `256k` (`opus_hq`, default `realtime`)
    - `320k` (`opus_master`)
  - Fallback `ws_adpcm` keeps **`48 kHz` stereo** for `realtime` and `320k` (`96 KB` buffer cap).
- **Two-Way Talkback Voice Chat (`SUNLOVOI` protocol, `v3.4.1`):**
  - `16 kHz` mono IMA ADPCM (`640`-sample / `40 ms` frames, ~67 kbps per active speaker).
  - Exact fractional-phase linear resampler + `7 kHz` anti-aliasing LPF (zero pitch drift at any TX/RX sample rate: `8k–192k` → `44.1k`/`48k`).
  - **True multi-speaker mixer (`v3.4.0`):** byte `9` carries unique `speakerId` (`1` = host, `2..254` = listeners), stamped by both client and relay/server; `SunLoVoicePlaybackWorklet` maintains an independent jitter buffer (`Map<speakerId, SpeakerStream>`, `80 ms` prefill, `300 ms` lag trim) per speaker, mixes simultaneously with `1 / sqrt(N)` scaling + C1-continuous `tanh` soft-limiter (zero kink/clipping), and uses a `96 KB` voice buffer cap.
  - **DAW-safe host capture (`v3.4.1`):** In host plugin mode (`role === 'host'`), OS-level `echoCancellation`, `noiseSuppression`, `autoGainControl`, and forced mono `channelCount: 1` are **disabled** so macOS `WKWebView` never activates Voice Processing I/O (VPIO) or hijacks/silences Logic Pro audio interfaces. Auto-`getUserMedia()` probing on dropdown click/focus is also disabled in host mode. Our pure JS vocal DSP (85 Hz HPF + 3.6 kHz presence + compressor + adaptive noise gate) remains active. Browser listeners keep native NS/AEC/AGC enabled.
  - Controls: selectable mic input, `LATCH` / `HOLD` (PTT), `NC`, `GATE`, `0–200%` voice output volume + mute, music auto-ducking, active speaker counter (`HOST TALKING`, `PEER TALKING`, `2 TALKING`, etc.).

---

## 2. Live Cloud Relay Infrastructure (Permanent — No `cloudflared` Needed!)

- **Live Relay URL:** `https://sunlo-relay.onrender.com`
- **Health endpoint:** `https://sunlo-relay.onrender.com/health` (`{"status":"ok","app":"SUN LO","role":"cloud-relay",...}`)
- **WebSocket endpoint:** `wss://sunlo-relay.onrender.com/ws`
- **Hosting:** Render (`Free` tier, Node 22, Service ID `srv-dclsmgc0916s73aeu4a0`, Blueprint `SUN LO for MacOS`, auto-deploys from `main` via `render.yaml`).
- **Config file (committed in both branches):** `server/relay_config.json`
  ```json
  {
    "relayUrl": "https://sunlo-relay.onrender.com",
    "relaySecret": ""
  }
  ```
- **Why we moved off `cloudflared`:** Account-less `trycloudflare.com` quick tunnels suffered repeated `HTTP 530 / error code: 1016` outages on both macOS and Windows. Outbound `wss://` uplink to Render bypasses `cloudflared` completely and generates instant `<0.5s` links.
- **Render Free tier caveat:** Spins down after **15 minutes of inactivity** (~50s cold wake on first request). To keep it warm 24/7 for free, point an uptime monitor (e.g. UptimeRobot) at `https://sunlo-relay.onrender.com/health` every 10 min, or upgrade to Render Starter.

---

## 3. Repository Map (Key Files Only)

| Path | Purpose |
|---|---|
| `plugin/CMakeLists.txt` | JUCE 8.0.3 plugin build (`VST3`, `AU`, `Standalone`), `OBJCXX` on Apple, `NSAudioCaptureUsageDescription` plist, WebView2 static link on Windows |
| `plugin/Source/PluginProcessor.{h,cpp}` | Audio DSP, stereo pass-through pipeline, DAW telemetry, session ID (`sl_xxxxxxxx`), standalone loopback routing |
| `plugin/Source/PluginEditor.{h,cpp}` | JUCE `WebBrowserComponent` host (`1200×650`), server boot thread, standalone `MAC AUDIO` / `WIN OUT` bar injection |
| `plugin/Source/ServerLauncher.h` | Locates `server/server.js`, checks `/health` (`>= 3.1.0` + `tcpListening: true`), spawns detached Node server (`4s` cold-start wait) |
| `plugin/Source/NetworkThread.{h,cpp}` | Sends stereo PCM over TCP `127.0.0.1:9000` with session binding & inline expiry on plugin teardown |
| `plugin/Source/WasapiLoopback.{h,cpp}` | Windows WASAPI Loopback capture (stubbed on non-Win/non-Mac via `#elif !JUCE_MAC`) |
| `plugin/Source/MacAudioLoopback.mm` | macOS native capture: CoreAudio Process Tap (macOS 14.2+, all system audio excluding self + per-app stereo mixdown) + CoreAudio input devices (BlackHole/Loopback/interfaces/mic) for macOS 11+ |
| `server/server.js` | Local host engine (`v3.3.0`, TCP 9000 / HTTP 3000, Opus/ADPCM encoding, outbound `wss://` relay uplink, `speakerId` stamping, `96 KB` voice buffer) |
| `server/relay_config.json` | Baked permanent Render relay URL (`https://sunlo-relay.onrender.com`) |
| `server/public/app.js` | Host plugin/standalone UI JS (`MAC AUDIO`/`COREAUDIO` on Mac, `WIN OUT`/`WASAPI` on Win) |
| `server/public/voice-chat.js` | Shared two-way Talkback voice engine (`v3.4.1`, **keep identical with `relay/public/voice-chat.js`!**) |
| `server/public/receiver.{html,js}` | Browser listener UI & WebAudio Opus/ADPCM decoder |
| `relay/relay.js` | Pure zero-transcode cloud relay deployed on Render (`speakerId` allocation/stamping, `96 KB` voice cap, session isolation) |
| `relay/public/` | Web assets served by Render (sync `voice-chat.js` whenever updating `server/public/voice-chat.js`) |
| `render.yaml` | Render Blueprint manifest for `sunlo-relay` |
| `macos/build_macos_pkg.sh` | Zero-command Universal 2 (`arm64;x86_64`) `.pkg` builder (VST3 + AU + Standalone + Node + FFmpeg + cloudflared) |
| `macos/build_macos_standalone_pkg.sh` | Lightweight Standalone-only `.pkg` builder (**no DAW plugins, no `cloudflared`**; supports `MACOS_ARCHS="arm64"` or `"arm64;x86_64"`) |
| `.github/workflows/build-macos.yml` | GitHub Actions workflow for full Universal `.pkg` |
| `.github/workflows/build-macos-standalone.yml` | GitHub Actions workflow for lightweight Standalone `.pkg` |
| `codemagic.yaml` | Codemagic free `mac_mini_m2` workflows (both full suite & `arm64` Standalone `.pkg`) |

> **Important sync rule:** Whenever you edit `server/public/voice-chat.js` (or `receiver.html`/`receiver.js`/`style.css`), copy it to `relay/public/` before pushing to `main` so Render auto-deploys the matching web client.

---

## 4. Major Features & Bug Fixes History (Chronological)

- **`f6d3e4e` (v3.0.0):** Added built-in two-way Talkback voice chat with selectable mic, Latch/Hold PTT, and auto-ducking.
- **`6af5aec` (v3.1.0):** Discord-like voice DSP (NC, smart adaptive gate, `0–200%` volume limiter), mic auto-unlock, balanced UI redesign.
- **`c0883e1` (v3.1.1):** Fixed pitched-up browser voice via exact fractional-phase resampler + `7 kHz` anti-aliasing LPF.
- **`0b8635d` (v3.2.0):** Fixed degraded DAW playback quality — upgraded Opus to `-application audio -compression_level 10` (`128k`/`256k`/`320k`, `20 ms`), raised cap to `80 KB`, kept `48 kHz` stereo ADPCM fallback (`96 KB`).
- **`2e2c91d` (`bef-special-edition`):** Finalized **Bef Special Edition** (Ibanez JEM-inspired pink/lavender floral obsidian brushed aluminum `jem_floral_master.jpg`, unified smoked-glass panels, borderless white labels, unique ID `com.sunlo.befedition` / `Bef1`).
- **`e3cc97b` / `ef31f07`:** Added Codemagic free `mac_mini_m2` build pipeline (workaround when GitHub Actions macOS queues stalled).
- **`4bd3e53` / `58c7c54` / `aeff470` / `2fde73a` (v3.3.0):** Added & configured permanent Render Cloud WebSocket Relay (`https://sunlo-relay.onrender.com`).
- **`2cd491c` (v3.3.1):** Added native **macOS Standalone app** (`MacAudioLoopback.mm` CoreAudio Process Tap + per-app selector + `NSAudioCaptureUsageDescription` + `4s` server boot wait + lightweight `build_macos_standalone_pkg.sh` without `cloudflared`).
- **`0bd2a46` / `83d22bc` (v3.4.0):** Fixed multi-user voice chat glitch/stutter (per-speaker jitter buffers, byte-9 `speakerId` stamping, `1/sqrt(N)` + C1-continuous `tanh` soft-limiter, `96 KB` voice buffer cap, deduplicated UI updates). Verified with 3/4/5-speaker DSP tests (`zeroDrops: 0`) and live Render 2-listener ID stamping (`[2, 3]`).
- **`ce43d3d` / `4d293d8` (v3.4.1):** Fixed **Logic Pro interface mic dropout** (flat line when recording with SUN LO on master bus) by disabling OS-level `echoCancellation`/`noiseSuppression`/`autoGainControl`/`channelCount: 1` and auto-mic probing in host mode (`role === 'host'`). User confirmed Logic Pro recording works cleanly after applying!

---

## 5. Setting Up on the New Laptop

1. **Clone the repo (Windows PowerShell):**
   ```powershell
   git clone https://github.com/dhanrohit1-pixel/sunlomac.git master-streamer
   cd master-streamer
   git fetch origin bef-special-edition:bef-special-edition
   ```
2. **Install Node dependencies (not committed in Git):**
   ```powershell
   cd server
   npm install
   cd ..
   ```
3. **Copy gitignored local files from Studio PC only if rebuilding Windows C++ VST3/Standalone locally:**
   - `nuget_packages/` (WebView2 SDK cache used by `plugin/CMakeLists.txt`)
   - `server/bin/` (local Windows `ffmpeg.exe` if not already on `PATH`)
   - Local Windows server install dir (after building): `C:\Program Files\Common Files\VST3\server\` (copy `server.js`, `relay_config.json`, `public/`, `node_modules/`).
   - Start Windows server persistently via WMI (`Invoke-CimMethod Win32_Process Create`) — plain `Start-Process` gets reaped when a tool shell exits.
   - Note: PowerShell 5.1 uses `;` (not `&&` / `||`).

---

## 6. Building macOS Installers (CI — No Mac Needed)

- **GitHub Actions:** `https://github.com/dhanrohit1-pixel/sunlomac/actions`
  - **Full suite (VST3 + AU + Standalone `.pkg`):** `Build macOS Universal Installer (.pkg)` (`main` or `bef-special-edition`).
  - **Standalone-only lightweight `.pkg`:** `Build macOS Standalone App (.pkg)` (`arch: arm64` recommended for M1–M5 Macs, or `arm64;x86_64`).
- **Codemagic:** `codemagic.yaml` has matching free `mac_mini_m2` workflows (`build-macos-sunlo` and `build-macos-standalone`).
- **Quick hotfix command for already-installed Macs (no `.pkg` rebuild needed for `server.js` / `voice-chat.js` / `relay_config.json`):**
  ```bash
  sudo curl -fsSL https://raw.githubusercontent.com/dhanrohit1-pixel/sunlomac/main/server/server.js -o "/Library/Application Support/SUN LO/server/server.js" && sudo curl -fsSL https://raw.githubusercontent.com/dhanrohit1-pixel/sunlomac/main/server/relay_config.json -o "/Library/Application Support/SUN LO/server/relay_config.json" && sudo curl -fsSL https://raw.githubusercontent.com/dhanrohit1-pixel/sunlomac/main/server/public/voice-chat.js -o "/Library/Application Support/SUN LO/server/public/voice-chat.js" && pkill -f 'server/server.js' || true
  ```
  *(Replace `SUN LO` with `SUN LO Bef Edition` for Bef Edition.)*

---

## 7. Open / Optional Next Steps

- Run fresh CI builds (GitHub Actions or Codemagic) on `main` and `bef-special-edition` when ready to ship clean zero-command `.pkg` installers with `v3.4.1` baked in.
- Test-compile the new **macOS Standalone (`v3.3.1`, `MacAudioLoopback.mm`)** workflow on GitHub Actions / Codemagic — it was written from Windows and verified statically, not yet compiled on a Mac.
- Optional size reduction for full `.pkg`: remove `cloudflared` from `macos/build_macos_pkg.sh` (and the matching `test -x` checks in `build-macos.yml` and `codemagic.yaml`) to save **~80 MB** from the `.pkg` (~40 MB on disk) now that Render handles all routing.
- Consider adding a free uptime ping (every 10 min) to `https://sunlo-relay.onrender.com/health` if you want zero 50-second cold wakes on Render Free tier.
- On the local repo, note `server/public/voice-chat.js` should always be kept in sync with `relay/public/voice-chat.js` and local VST3 server files.
