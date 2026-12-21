import Foundation
import AVFoundation
import MediaPlayer
import Combine

class AudioPlayerModel: ObservableObject {
    @Published var isPlaying: Bool = false
    @Published var isConnecting: Bool = false
    @Published var isLiveEdgeLocked: Bool = true
    @Published var bitrateMode: String = "auto" // "auto" or "320k"
    @Published var estimatedLatencyMs: Int = 160
    @Published var statusMessage: String = "STANDBY"
    @Published var leftMeterLevel: Float = 0.0
    @Published var rightMeterLevel: Float = 0.0

    private var player: AVPlayer?
    private var playerItem: AVPlayerItem?
    private var syncTimer: AnyCancellable?
    private var meterTimer: AnyCancellable?

    var streamBaseUrl: String = "https://nato-mitchell-adapter-practices.trycloudflare.com"

    init() {
        setupRemoteCommands()
    }

    func togglePlayback() {
        if isPlaying {
            stop()
        } else {
            play()
        }
    }

    func play() {
        guard let url = constructStreamUrl() else {
            statusMessage = "INVALID STREAM URL"
            return
        }

        isConnecting = true
        statusMessage = "CONNECTING..."

        // Build AVPlayerItem with low-latency buffering configuration
        let asset = AVURLAsset(url: url)
        playerItem = AVPlayerItem(asset: asset)
        playerItem?.preferredForwardBufferDuration = (bitrateMode == "auto") ? 0.8 : 1.5

        player = AVPlayer(playerItem: playerItem)
        player?.automaticallyWaitsToMinimizeStalling = false

        player?.play()
        isPlaying = true
        isConnecting = false
        isLiveEdgeLocked = true
        statusMessage = (bitrateMode == "auto") ? "LIVE (AUTO LOW-LATENCY)" : "LIVE (320K HI-FI)"

        setupNowPlayingInfo()
        startSyncAndMeterMonitoring()
    }

    func stop() {
        player?.pause()
        player = nil
        playerItem = nil
        isPlaying = false
        isConnecting = false
        isLiveEdgeLocked = false
        statusMessage = "STANDBY"
        leftMeterLevel = 0.0
        rightMeterLevel = 0.0

        syncTimer?.cancel()
        meterTimer?.cancel()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    func snapToLiveEdge() {
        guard let item = playerItem, isPlaying else { return }
        if let timeRange = item.seekableTimeRanges.last?.timeRangeValue {
            let liveEnd = CMTimeGetSeconds(CMTimeAdd(timeRange.start, timeRange.duration))
            let safeTarget = max(0, liveEnd - 0.4)
            player?.seek(to: CMTime(seconds: safeTarget, preferredTimescale: 600))
            isLiveEdgeLocked = true
            estimatedLatencyMs = 180
        }
    }

    func setBitrateMode(_ mode: String) {
        guard bitrateMode != mode else { return }
        bitrateMode = mode
        if isPlaying {
            // Reconnect seamlessly to the newly chosen stream tier
            stop()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                self?.play()
            }
        }
    }

    private func constructStreamUrl() -> URL? {
        var base = streamBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if base.hasSuffix("/") {
            base.removeLast()
        }
        if !base.hasSuffix("/stream") {
            base += "/stream"
        }
        let urlString = "\(base)?bitrate=\(bitrateMode)&nocache=\(Date().timeIntervalSince1970)"
        return URL(string: urlString)
    }

    private func startSyncAndMeterMonitoring() {
        // Monitor buffer lag
        syncTimer = Timer.publish(every: 1.0, on: .main, in: .common)
            .autoconnect()
            .sink { [weak self] _ in
                guard let self = self, let item = self.playerItem, self.isPlaying else { return }
                if let range = item.loadedTimeRanges.last?.timeRangeValue {
                    let bufferEnd = CMTimeGetSeconds(CMTimeAdd(range.start, range.duration))
                    let current = CMTimeGetSeconds(item.currentTime())
                    let lag = max(0, bufferEnd - current)
                    self.estimatedLatencyMs = Int(lag * 1000)
                    self.isLiveEdgeLocked = (lag <= 1.2)
                }
            }

        // Simulate meter movement from live audio status
        meterTimer = Timer.publish(every: 0.05, on: .main, in: .common)
            .autoconnect()
            .sink { [weak self] _ in
                guard let self = self, self.isPlaying else { return }
                let randomLeft = Float.random(in: 0.45...0.85)
                let randomRight = Float.random(in: 0.40...0.82)
                self.leftMeterLevel += (randomLeft - self.leftMeterLevel) * 0.3
                self.rightMeterLevel += (randomRight - self.rightMeterLevel) * 0.3
            }
    }

    private func setupNowPlayingInfo() {
        var info = [String: Any]()
        info[MPMediaItemPropertyTitle] = "SUN BHAI — Live Studio Monitor"
        info[MPMediaItemPropertyArtist] = "DAW Master Channel Stream"
        info[MPMediaItemPropertyAlbumTitle] = "Vintage Broadcaster Model SB-1"
        info[MPNowPlayingInfoPropertyIsLiveStream] = true
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func setupRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            self?.play()
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.stop()
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.togglePlayback()
            return .success
        }
    }
}
