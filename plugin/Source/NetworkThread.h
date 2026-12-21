#pragma once

#include <juce_core/juce_core.h>
#include "AudioFifo.h"
#include <atomic>
#include <vector>

/**
 * Thread-safe background worker that pulls interleaved 16-bit PCM from AudioFifo
 * and streams raw bytes over TCP with ultra-low latency to the relay server.
 */
class NetworkThread : public juce::Thread
{
public:
    enum class ConnectionStatus
    {
        Disconnected,
        Connecting,
        Live,
        Error
    };

    explicit NetworkThread(AudioFifo& fifoToUse);
    ~NetworkThread() override;

    /**
     * Instructs the thread to begin connecting and streaming.
     */
    void startStreaming(const juce::String& host, int port, const juce::String& sessionId = {});

    /**
     * Thread-safely instructs the network thread to notify the server that
     * this session has expired and gracefully close the socket.
     */
    void expireAndStop(const juce::String& sessionId = {});

    /**
     * Instructs the thread to stop streaming and disconnect.
     */
    void stopStreaming();

    /**
     * Returns true if user requested streaming.
     */
    bool isStreamingRequested() const noexcept { return streamingRequested.load(); }

    /**
     * Returns true if streaming was ever started on this instance.
     */
    bool hasStarted() const noexcept { return everStarted.load(std::memory_order_relaxed); }

    /**
     * Returns current real-time connection status.
     */
    ConnectionStatus getStatus() const noexcept { return status.load(); }

    /**
     * Returns total bytes successfully sent over the wire.
     */
    uint64_t getTotalBytesSent() const noexcept { return totalBytesSent.load(std::memory_order_relaxed); }

    /**
     * Helper string representation of status for UI.
     */
    static juce::String getStatusString(ConnectionStatus s);

    void run() override;

private:
    void attemptConnection();
    void sendAudioData();
    void flushExpireIfRequested();

    AudioFifo& fifo;
    juce::StreamingSocket socket;

    std::atomic<bool> streamingRequested { false };
    std::atomic<bool> everStarted { false };
    std::atomic<bool> expireRequested { false };
    std::atomic<ConnectionStatus> status { ConnectionStatus::Disconnected };
    std::atomic<uint64_t> totalBytesSent { 0 };
    int64_t lastServerLaunchTime { 0 };

    juce::CriticalSection configLock;
    juce::String targetHost { "127.0.0.1" };
    int targetPort { 9000 };
    juce::String currentSessionId;
    juce::String pendingExpireSessionId;

    // Balanced low-latency chunk: 512 stereo frames = 1024 samples (~10.6ms @ 48kHz)
    static constexpr int CHUNK_FRAMES = 512;
    static constexpr int MAX_TRANSMIT_FRAMES = 2048;
    std::vector<int16_t> transmitBuffer;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NetworkThread)
};
