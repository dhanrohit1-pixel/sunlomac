import SwiftUI

struct ContentView: View {
    @StateObject private var audio = AudioPlayerModel()
    @State private var inputUrl: String = "https://nato-mitchell-adapter-practices.trycloudflare.com"
    @State private var showCopiedAlert: Bool = false

    var body: some View {
        ZStack {
            // Background atmospheric dark gradient
            LinearGradient(
                gradient: Gradient(colors: [Color(hex: "18120c"), Color(hex: "0d0a07")]),
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()

            ScrollView {
                VStack(spacing: 18) {
                    // 1. Vintage Cabinet Header
                    VStack(spacing: 4) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("SUN BHAI")
                                    .font(.custom("Georgia", size: 26))
                                    .fontWeight(.bold)
                                    .foregroundColor(Color(hex: "fef08a"))
                                    .shadow(color: Color(hex: "f59e0b").opacity(0.3), radius: 6)

                                Text("VINTAGE VALVE BROADCASTER • MODEL SB-1")
                                    .font(.system(size: 8, weight: .bold, design: .monospaced))
                                    .foregroundColor(Color(hex: "d97706"))
                            }

                            Spacer()

                            // Ruby Jewel Pilot Light ("ON AIR")
                            VStack(spacing: 3) {
                                ZStack {
                                    Circle()
                                        .fill(Color(hex: "b8860b"))
                                        .frame(width: 24, height: 24)
                                    Circle()
                                        .fill(audio.isPlaying ? Color(hex: "dc2626") : Color(hex: "450a0a"))
                                        .frame(width: 18, height: 18)
                                        .shadow(color: audio.isPlaying ? Color.red : Color.clear, radius: 8)
                                    if audio.isPlaying {
                                        Circle()
                                            .fill(Color.white.opacity(0.8))
                                            .frame(width: 5, height: 5)
                                            .offset(x: -3, y: -3)
                                    }
                                }
                                Text("ON AIR")
                                    .font(.system(size: 8, weight: .bold, design: .monospaced))
                                    .foregroundColor(audio.isPlaying ? Color.red : Color(hex: "78350f"))
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 12)
                    }

                    // 2. Dual Analog Needle VU Meters
                    HStack(spacing: 12) {
                        AnalogMeterView(label: "CH 1 • LEFT", level: audio.leftMeterLevel)
                        AnalogMeterView(label: "CH 2 • RIGHT", level: audio.rightMeterLevel)
                    }
                    .frame(height: 120)
                    .padding(.horizontal, 16)

                    // 3. Radio Frequency Dial Glass
                    ZStack {
                        RoundedRectangle(cornerRadius: 8)
                            .fill(Color(hex: "090806"))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(hex: "785718"), lineWidth: 1.5))

                        VStack(spacing: 4) {
                            HStack {
                                Text("AM")
                                    .font(.system(size: 8, weight: .bold, design: .monospaced))
                                    .foregroundColor(Color(hex: "f59e0b"))
                                Text("540   700   900   1200   1400   1600 kHz")
                                    .font(.system(size: 8, weight: .semibold, design: .monospaced))
                                    .foregroundColor(Color(hex: "f59e0b").opacity(0.85))
                            }
                            Divider().background(Color(hex: "523b12"))
                            HStack {
                                Text("FM")
                                    .font(.system(size: 8, weight: .bold, design: .monospaced))
                                    .foregroundColor(Color(hex: "fcd34d"))
                                Text("88    92    96    100    104    108 MHz")
                                    .font(.system(size: 8, weight: .semibold, design: .monospaced))
                                    .foregroundColor(Color(hex: "fcd34d").opacity(0.85))
                            }
                        }
                        .padding(.horizontal, 12)

                        // Vertical Tuning Needle Line
                        Rectangle()
                            .fill(Color.orange)
                            .frame(width: 2, height: 44)
                            .shadow(color: .orange, radius: 4)
                            .offset(x: 35)
                    }
                    .frame(height: 54)
                    .padding(.horizontal, 16)

                    // 4. Live Edge Telemetry Indicator Bar (Unmistakable Status)
                    HStack {
                        HStack(spacing: 8) {
                            ZStack {
                                Circle()
                                    .stroke(audio.isLiveEdgeLocked ? Color(hex: "10b981") : Color(hex: "f59e0b"), lineWidth: 1.5)
                                    .frame(width: 14, height: 14)
                                Circle()
                                    .fill(audio.isLiveEdgeLocked ? Color(hex: "10b981") : Color(hex: "f59e0b"))
                                    .frame(width: 7, height: 7)
                                    .shadow(color: audio.isLiveEdgeLocked ? Color.green : Color.orange, radius: 4)
                            }
                            VStack(alignment: .leading, spacing: 1) {
                                Text(audio.isLiveEdgeLocked ? "⚡ LIVE EDGE: ON" : "⚠ LIVE EDGE: DRIFTED")
                                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                                    .foregroundColor(audio.isLiveEdgeLocked ? Color(hex: "34d399") : Color(hex: "f59e0b"))
                                Text(audio.isLiveEdgeLocked ? "LOCKED (<\(audio.estimatedLatencyMs)ms)" : "CLICK SNAP TO RESYNC")
                                    .font(.system(size: 8, weight: .medium, design: .monospaced))
                                    .foregroundColor(.gray)
                            }
                        }

                        Spacer()

                        Button(action: {
                            audio.snapToLiveEdge()
                        }) {
                            Text("⚡ SNAP TO LIVE")
                                .font(.system(size: 9, weight: .bold, design: .monospaced))
                                .foregroundColor(Color(hex: "fef08a"))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(LinearGradient(colors: [Color(hex: "78350f"), Color(hex: "451a03")], startPoint: .top, endPoint: .bottom))
                                .cornerRadius(6)
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color(hex: "d97706"), lineWidth: 1))
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Color(hex: "120e0a").opacity(0.8))
                    .cornerRadius(8)
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(hex: "3d2d18"), lineWidth: 1))
                    .padding(.horizontal, 16)

                    // 5. Auto Bitrate Mode Selector
                    VStack(alignment: .leading, spacing: 6) {
                        Text("LATENCY & BITRATE MODE:")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundColor(Color(hex: "b45309"))

                        HStack(spacing: 8) {
                            Button(action: { audio.setBitrateMode("auto") }) {
                                Text("⚡ AUTO (Lowest Latency)")
                                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                                    .foregroundColor(audio.bitrateMode == "auto" ? Color(hex: "fef08a") : .gray)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 8)
                                    .background(audio.bitrateMode == "auto" ? Color(hex: "78350f") : Color(hex: "18130d"))
                                    .cornerRadius(6)
                                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(audio.bitrateMode == "auto" ? Color(hex: "f59e0b") : Color(hex: "3f2f18"), lineWidth: 1))
                            }

                            Button(action: { audio.setBitrateMode("320k") }) {
                                Text("🎧 320K (Studio Hi-Fi)")
                                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                                    .foregroundColor(audio.bitrateMode == "320k" ? Color(hex: "fef08a") : .gray)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 8)
                                    .background(audio.bitrateMode == "320k" ? Color(hex: "78350f") : Color(hex: "18130d"))
                                    .cornerRadius(6)
                                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(audio.bitrateMode == "320k" ? Color(hex: "f59e0b") : Color(hex: "3f2f18"), lineWidth: 1))
                            }
                        }
                    }
                    .padding(.horizontal, 16)

                    // 6. Big Rocker Play/Stop Button
                    Button(action: {
                        audio.streamBaseUrl = inputUrl
                        audio.togglePlayback()
                    }) {
                        HStack {
                            Image(systemName: audio.isPlaying ? "stop.fill" : "play.fill")
                                .font(.system(size: 18))
                            Text(audio.isPlaying ? "STOP LISTENING" : "START LIVE MONITOR")
                                .font(.system(size: 14, weight: .bold, design: .monospaced))
                        }
                        .foregroundColor(audio.isPlaying ? .white : Color(hex: "fef08a"))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(
                            audio.isPlaying ?
                            LinearGradient(colors: [Color(hex: "b91c1c"), Color(hex: "7f1d1d")], startPoint: .top, endPoint: .bottom) :
                            LinearGradient(colors: [Color(hex: "78350f"), Color(hex: "3f1a04")], startPoint: .top, endPoint: .bottom)
                        )
                        .cornerRadius(10)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color(hex: "d97706"), lineWidth: 1.5))
                        .shadow(color: Color(hex: "b45309").opacity(0.3), radius: 6)
                    }
                    .padding(.horizontal, 16)

                    // 7. Stream URL Input & Copy Bar
                    VStack(alignment: .leading, spacing: 6) {
                        Text("BROADCAST STREAM LINK:")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundColor(Color(hex: "927339"))

                        HStack {
                            TextField("https://...", text: $inputUrl)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundColor(Color(hex: "fef08a"))
                                .padding(8)
                                .background(Color(hex: "0d0e12"))
                                .cornerRadius(6)
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color(hex: "3f3422"), lineWidth: 1))

                            Button(action: {
                                UIPasteboard.general.string = inputUrl
                                showCopiedAlert = true
                                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                                    showCopiedAlert = false
                                }
                            }) {
                                Text(showCopiedAlert ? "Copied!" : "Copy")
                                    .font(.system(size: 11, weight: .bold))
                                    .foregroundColor(.black)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .background(Color(hex: "d97706"))
                                    .cornerRadius(6)
                            }
                        }
                    }
                    .padding(.horizontal, 16)

                    Spacer(minLength: 20)
                }
                .padding(.vertical, 12)
            }
        }
    }
}

// Vintage Analog Needle VU Meter Subview
struct AnalogMeterView: View {
    let label: String
    let level: Float

    var body: some View {
        GeometryReader { geo in
            ZStack {
                // Aged Parchment Face
                RoundedRectangle(cornerRadius: 8)
                    .fill(LinearGradient(colors: [Color(hex: "faf5e8"), Color(hex: "ebdaba")], startPoint: .top, endPoint: .bottom))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color(hex: "6e531c"), lineWidth: 1.5))

                // Arc Markings
                VStack(spacing: 2) {
                    Text(label)
                        .font(.system(size: 8, weight: .bold, design: .monospaced))
                        .foregroundColor(Color(hex: "78350f"))
                        .padding(.top, 6)

                    Text("VU")
                        .font(.custom("Georgia", size: 10))
                        .fontWeight(.bold)
                        .foregroundColor(Color(hex: "3f2e15"))

                    Spacer()
                }

                // Needle Line
                let angle = Double(min(max(level, 0.0), 1.0)) * 70.0 - 35.0
                Rectangle()
                    .fill(Color(hex: "dc2626"))
                    .frame(width: 1.5, height: geo.size.height * 0.7)
                    .offset(y: -geo.size.height * 0.35)
                    .rotationEffect(.degrees(angle), anchor: .bottom)
                    .position(x: geo.size.width / 2, y: geo.size.height * 0.95)

                // Bakelite Pivot Hub
                Circle()
                    .fill(Color(hex: "18181b"))
                    .frame(width: 22, height: 22)
                    .position(x: geo.size.width / 2, y: geo.size.height * 0.95)

                Circle()
                    .fill(Color(hex: "d4af37"))
                    .frame(width: 8, height: 8)
                    .position(x: geo.size.width / 2, y: geo.size.height * 0.95)
            }
        }
    }
}

extension Color {
    init(hex: String) {
        let scanner = Scanner(string: hex)
        var rgbValue: UInt64 = 0
        scanner.scanHexInt64(&rgbValue)
        let r = Double((rgbValue & 0xFF0000) >> 16) / 255.0
        let g = Double((rgbValue & 0x00FF00) >> 8) / 255.0
        let b = Double(rgbValue & 0x0000FF) / 255.0
        self.init(red: r, green: g, blue: b)
    }
}
