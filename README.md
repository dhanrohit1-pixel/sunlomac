# SUN BHAI 📻
### Vintage Studio Broadcaster • Ultra-Low Latency Live DAW Master Bus Audio Relay

**SUN BHAI** is a complete, high-fidelity live audio streaming system designed for music producers, mixing engineers, mastering engineers, and musicians. It allows you to broadcast real-time audio directly from your DAW's master channel to any web browser worldwide with ultra-low latency (~200ms) without requiring listeners to install any software.

```
┌────────────────────────────────┐               ┌────────────────────────────────────────┐               ┌────────────────────────────────┐
│          DAW Master Bus        │               │         Node.js + FFmpeg Relay         │               │       Browser Web Player       │
│  (FL Studio, Ableton, Reaper)  │               │                                        │               │    (Desktop / iOS / Android)   │
│                                │               │  ┌──────────────┐   ┌───────────────┐  │               │                                │
│ ┌────────────────────────────┐ │  TCP Stream   │  │  TCP Ingest  │   │ FFmpeg Engine │  │  HTTP Stream  │ ┌────────────────────────────┐ │
│ │ SUN BHAI VST3              │ │  Raw s16le    │  │  Port 9000   │──>│ 320 kbps MP3  │──┼──────────────>│ │ HTML5 Web Player           │ │
│ │ • Vintage Radio GUI        │─┼──────────────>│  │ (NoDelay=1)  │   │(Zero-Latency) │  │  GET /stream  │ │ • ~200ms Live Edge sync    │ │
│ │ • Dual Analog VU Meters    │ │  Stereo PCM   │  └──────────────┘   └───────┬───────┘  │  (Chunked)    │ │ • Vintage Spectrum Visual  │ │
│ │ • "COPY STREAM LINK"       │ │  (5.3ms chunks)                             │          │               │ │ • Zero install for friend  │ │
│ │ • Lock-Free RingBuffer     │ │                                     ┌───────▼───────┐  │               │ └────────────────────────────┘ │
│ └────────────────────────────┘ │                                     │ HTTP Broadcast│  │               │                                │
│                                │                                     │ Port 3000     │  │               │                                │
└────────────────────────────────┘                                     └───────┬───────┴──┘               └────────────────────────────────┘
                                                                               │
                                                                   ┌───────────▼───────────┐
                                                                   │ Cloudflare Worldwide  │
                                                                   │ Encrypted HTTP/2 Edge │
                                                                   │ (Zero Port Forward)   │
                                                                   └───────────────────────┘
```

---

## What Makes SUN BHAI Special?

1. **Stunning Vintage Radio GUI**:
   - Crafted with a warm walnut wood chassis, brushed champagne faceplate, and brass corner screws.
   - Dual illuminated analog needle VU meters with ballistic galvanometer physics (fast attack, smooth spring damping decay).
   - Backlit amber glass radio frequency dial (AM 540-1600 kHz / FM 88-108 MHz).
   - Glowing faceted ruby pilot light that blazes bright scarlet when "ON AIR".
   - Heavy vintage toggle rocker switch for TRANSMIT / STANDBY.

2. **Direct "COPY STREAM LINK" Button**:
   - Right on the plugin interface! One click copies your live broadcast URL directly to your clipboard.
   - Flashes "COPIED TO CLIPBOARD!" so you can instantly paste it to WhatsApp, Discord, or Instagram to let your friends listen live.

3. **Ultra-Low Latency Pipeline (~200ms - 300ms)**:
   - **Plugin side:** Transmission buffer reduced to 256 samples (~5.3ms) with `TCP_NODELAY` enabled on the socket.
   - **Server side:** FFmpeg spawned with `-probesize 32 -analyzeduration 0 -fflags nobuffer+flush_packets -flags low_delay -tune zerolatency` and immediate packet flush.
   - **Browser side:** Custom live-edge auto sync loop in `app.js` monitors drift and smoothly locks the player to the live edge.

4. **1-Click Friend Distribution Package**:
   - Packaged as `SUN_BHAI_v1.0.zip` right on your Desktop!
   - Contains a 1-click installer: `Install_SUN_BHAI_VST3.bat`. Your friend simply double-clicks this file to install the VST3 plugin into their DAW without needing compilers, Visual Studio, or Git!
   - Also includes `SUN BHAI Standalone.exe` so you or your friend can test the vintage radio interface immediately without opening a DAW.

---

## How to Send to a Friend

### Option A: Your friend just wants to LISTEN
- No software required!
- Copy your broadcast link from the plugin or control center (`https://nato-mitchell-adapter-practices.trycloudflare.com`).
- Send the link to your friend. They open it on iPhone, Android, Mac, or Windows and click **Play**!

### Option B: Your friend is a producer who wants the VST3 plugin
- Send them the file on your Desktop: **`SUN_BHAI_v1.0.zip`**.
- They unzip it and double-click **`Install_SUN_BHAI_VST3.bat`**.
- The plugin is automatically installed to `C:\Program Files\Common Files\VST3\SUN BHAI.vst3`.
- They rescan plugins in FL Studio, Ableton, Reaper, or Cubase, and "SUN BHAI" is ready to use!

---

## Live System Status

- **Relay Server:** Port 9000 (TCP Ingest) & Port 3000 (HTTP Stream)
- **Active Public Link:** `https://nato-mitchell-adapter-practices.trycloudflare.com`
- **Control Center:** `SUN BHAI Control Center.exe` (Shortcut on Desktop)
- **Distribution Package:** `SUN_BHAI_v1.0.zip` (On Desktop)
- **Installed VST3:** `C:\Program Files\Common Files\VST3\SUN BHAI.vst3`
