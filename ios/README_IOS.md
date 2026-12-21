# SUN BHAI — iOS Companion Guide 📱📻

SUN BHAI provides **two full ways** to listen on iPhone and iPad:
1. **Option A: Instant Safari Web App (Recommended - Zero Installation)**
2. **Option B: Native SwiftUI iOS App (Xcode / Sideload)**

---

## ⚡ Option A: Instant iOS Web App (PWA)
You do **not** need a Mac or App Store developer account to run SUN BHAI as an iOS app on your iPhone. The server includes a dedicated Progressive Web App (PWA) designed specifically for iOS Safari with lock screen audio support.

### How to use on iPhone / iPad:
1. Open the public SUN BHAI link in **Safari** on your iPhone (e.g. `https://your-tunnel-url.trycloudflare.com`).
2. Tap the **Share** button (the square with an arrow pointing up at the bottom of Safari).
3. Scroll down and tap **"Add to Home Screen"** (➕).
4. Tap **Add** in the top-right corner.
5. Launch **"SUN BHAI"** directly from your iPhone Home Screen!

### Features on iOS Safari:
- 📻 **Full Vintage Radio GUI** tailored for mobile screens with touch-friendly controls.
- ⚡ **Auto Bitrate Mode (128k)**: Ultra-low buffer size (~150ms latency) optimized for mobile cellular and Wi-Fi networks.
- 🎧 **Studio Hi-Fi Mode (320k)**: Pure 320 kbps broadcast for pristine headphone listening.
- 🟢 **Live Edge Beacon & Snap Button**: Tells you immediately if you are live or if cellular lag built up, with a 1-tap resync button.
- 🔒 **Background & Lock Screen Playback**: Plays continuously when you lock your iPhone or switch apps. Control Play/Pause from the iOS Lock Screen and Control Center.

---

## 🛠️ Option B: Native SwiftUI iOS App (Xcode)

For developers or power users who want a standalone compiled iOS `.ipa` or want to run directly from Xcode.

### Requirements:
- Mac running macOS 13+ (Ventura or newer)
- Xcode 15 or 16
- iPhone / iPad running iOS 16.0+

### Project Structure:
```
ios/SunBhai/
├── SunBhaiApp.swift        # App entrypoint & AVAudioSession background configuration
├── ContentView.swift        # Full vintage analog radio UI in SwiftUI
├── AudioPlayerModel.swift   # Low-latency AVPlayer, stream switcher & NowPlayingCenter
└── Info.plist               # Background audio permission & network security
```

### Steps to Build in Xcode:
1. Open Xcode on your Mac.
2. Select **File > New > Project...**
3. Choose **iOS > App** and click **Next**.
4. Configure your project:
   - **Product Name:** `SunBhai`
   - **Team:** Your Apple Developer Account (or Personal Team)
   - **Organization Identifier:** `com.sunbhai`
   - **Interface:** `SwiftUI`
   - **Language:** `Swift`
5. Replace the generated source files with the files from `ios/SunBhai/`:
   - `SunBhaiApp.swift`
   - `ContentView.swift`
   - `AudioPlayerModel.swift`
6. In Xcode project settings under **Signing & Capabilities**:
   - Add **Background Modes** capability.
   - Check **Audio, AirPlay, and Picture in Picture**.
7. Connect your iPhone via USB, select your device in the Xcode toolbar, and click **Run** (⌘R).
8. Once launched, paste your SUN BHAI public link into the app and tap **CONNECT**!
