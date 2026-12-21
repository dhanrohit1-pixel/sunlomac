import SwiftUI
import AVFoundation

@main
struct SunBhaiApp: App {
    init() {
        // Configure iOS audio session for background playback and speaker routing
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [.allowAirPlay, .defaultToSpeaker])
            try session.setActive(true)
        } catch {
            print("Failed to initialize AVAudioSession: \(error.localizedDescription)")
        }
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
