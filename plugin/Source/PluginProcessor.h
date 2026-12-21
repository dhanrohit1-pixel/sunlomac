#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include "AudioFifo.h"
#include "NetworkThread.h"
#include "WasapiLoopback.h"
#include <atomic>

class MasterStreamerAudioProcessor : public juce::AudioProcessor,
                                     public juce::Timer
{
public:
    MasterStreamerAudioProcessor();
    ~MasterStreamerAudioProcessor() override;

    //==============================================================================
    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;

    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;

    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    void updateTrackProperties(const TrackProperties& properties) override;
    void timerCallback() override;

    //==============================================================================
    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override;

    //==============================================================================
    const juce::String getName() const override;

    bool acceptsMidi() const override;
    bool producesMidi() const override;
    bool isMidiEffect() const override;
    double getTailLengthSeconds() const override;

    //==============================================================================
    int getNumPrograms() override;
    int getCurrentProgram() override;
    void setCurrentProgram(int index) override;
    const juce::String getProgramName(int index) override;
    void changeProgramName(int index, const juce::String& newName) override;

    //==============================================================================
    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    //==============================================================================
    NetworkThread& getNetworkThread() noexcept { return networkThread; }
    
    // Thread-safe meter level queries for UI analog meters
    float getLeftPeakLevel() const noexcept { return leftPeak.load(std::memory_order_relaxed); }
    float getRightPeakLevel() const noexcept { return rightPeak.load(std::memory_order_relaxed); }

    // DAW Session Telemetry
    void updatePlayHeadInfo(int blockSamples = 512);
    float getDawBpm() const noexcept { return currentBpm.load(std::memory_order_relaxed); }
    int getTimeSigNum() const noexcept { return timeSigNumerator.load(std::memory_order_relaxed); }
    int getTimeSigDen() const noexcept { return timeSigDenominator.load(std::memory_order_relaxed); }
    bool getIsDawPlaying() const noexcept { return isHostPlaying.load(std::memory_order_relaxed); }
    float getDawTimeSec() const noexcept { return currentTimeSec.load(std::memory_order_relaxed); }
    juce::String getDawTrackName();
    void setDawTrackName(const juce::String& name);
    juce::String getMusicalKey() const;
    void setMusicalKey(const juce::String& key);

    // Radio Tuning & Carrier Physics
    float getBroadcastFrequency() const noexcept { return broadcastFrequency.load(std::memory_order_relaxed); }
    void setBroadcastFrequency(float freq);

    float getTuningFrequency() const noexcept { return tuningFrequency.load(std::memory_order_relaxed); }
    void setTuningFrequency(float freq);

    float getStaticMix() const noexcept { return staticMix.load(std::memory_order_relaxed); }
    void setStaticMix(float val) noexcept { staticMix.store(juce::jlimit(0.0f, 1.0f, val), std::memory_order_relaxed); }

    float getWhistleMix() const noexcept { return whistleMix.load(std::memory_order_relaxed); }
    void setWhistleMix(float val) noexcept { whistleMix.store(juce::jlimit(0.0f, 1.0f, val), std::memory_order_relaxed); }

    bool isStaticEngineActive() const noexcept { return staticEngineActive.load(std::memory_order_relaxed); }
    void setStaticEngineActive(bool active) noexcept { staticEngineActive.store(active, std::memory_order_relaxed); }

    bool isSquelchActive() const noexcept { return squelchActive.load(std::memory_order_relaxed); }
    void setSquelchActive(bool active) noexcept { squelchActive.store(active, std::memory_order_relaxed); }

    float getAnalogDrift() const noexcept { return analogDrift.load(std::memory_order_relaxed); }
    void setAnalogDrift(float val) noexcept { analogDrift.store(juce::jlimit(0.0f, 1.0f, val), std::memory_order_relaxed); }

    // Console Sound & Preamp Controls
    bool isMonoCheckActive() const noexcept { return monoCheckActive.load(std::memory_order_relaxed); }
    void setMonoCheckActive(bool active) noexcept { monoCheckActive.store(active, std::memory_order_relaxed); }

    bool isTransmitActive() const noexcept { return transmitActive.load(std::memory_order_relaxed); }
    void setTransmitActive(bool active);

    float getInputGainDb() const noexcept { return inputGainDb.load(std::memory_order_relaxed); }
    void setInputGainDb(float db) noexcept { inputGainDb.store(db, std::memory_order_relaxed); }

    float getFineTrimDb() const noexcept { return fineTrimDb.load(std::memory_order_relaxed); }
    void setFineTrimDb(float db) noexcept { fineTrimDb.store(db, std::memory_order_relaxed); }

    float getFaderSendDb() const noexcept { return faderSendDb.load(std::memory_order_relaxed); }
    void setFaderSendDb(float db) noexcept { faderSendDb.store(db, std::memory_order_relaxed); faderReturnDb.store(db, std::memory_order_relaxed); }

    float getFaderReturnDb() const noexcept { return faderReturnDb.load(std::memory_order_relaxed); }
    void setFaderReturnDb(float db) noexcept { faderReturnDb.store(db, std::memory_order_relaxed); faderSendDb.store(db, std::memory_order_relaxed); }

    float getLowCutFreq() const noexcept { return lowCutFreq.load(std::memory_order_relaxed); }
    void setLowCutFreq(float hz) noexcept { lowCutFreq.store(juce::jlimit(20.0f, 400.0f, hz), std::memory_order_relaxed); }

    float getAirToneDb() const noexcept { return airToneDb.load(std::memory_order_relaxed); }
    void setAirToneDb(float db) noexcept { airToneDb.store(juce::jlimit(-6.0f, 6.0f, db), std::memory_order_relaxed); }

    float getPanPos() const noexcept { return panPos.load(std::memory_order_relaxed); }
    void setPanPos(float p) noexcept { panPos.store(juce::jlimit(-1.0f, 1.0f, p), std::memory_order_relaxed); }

    bool isPadActive() const noexcept { return padActive.load(std::memory_order_relaxed); }
    void setPadActive(bool pad) noexcept { padActive.store(pad, std::memory_order_relaxed); }

    bool areFadersLinked() const noexcept { return fadersLinked.load(std::memory_order_relaxed); }
    void setFadersLinked(bool linked) noexcept { fadersLinked.store(linked, std::memory_order_relaxed); }

    bool isMuteLeft() const noexcept { return muteLeft.load(std::memory_order_relaxed); }
    void setMuteLeft(bool m) noexcept { muteLeft.store(m, std::memory_order_relaxed); }

    bool isMuteRight() const noexcept { return muteRight.load(std::memory_order_relaxed); }
    void setMuteRight(bool m) noexcept { muteRight.store(m, std::memory_order_relaxed); }

    bool isLowLatencyMode() const noexcept { return lowLatencyMode.load(std::memory_order_relaxed); }
    void setLowLatencyMode(bool lowLag) noexcept { lowLatencyMode.store(lowLag, std::memory_order_relaxed); }

    bool isDriveActive() const noexcept { return driveActive.load(std::memory_order_relaxed); }
    void setDriveActive(bool drv) noexcept { driveActive.store(drv, std::memory_order_relaxed); }

    bool isEqActive() const noexcept { return eqActive.load(std::memory_order_relaxed); }
    void setEqActive(bool eq) noexcept { eqActive.store(eq, std::memory_order_relaxed); }

    bool isPhaseInverted() const noexcept { return phaseInvert.load(std::memory_order_relaxed); }
    void setPhaseInverted(bool inv) noexcept { phaseInvert.store(inv, std::memory_order_relaxed); }

    bool isSwapChannelsActive() const noexcept { return swapChannelsActive.load(std::memory_order_relaxed); }
    void setSwapChannelsActive(bool swap) noexcept { swapChannelsActive.store(swap, std::memory_order_relaxed); }

    int getJitterBufferMs() const noexcept { return jitterBufferMs.load(std::memory_order_relaxed); }
    void setJitterBufferMs(int ms) noexcept { jitterBufferMs.store(ms, std::memory_order_relaxed); }

    int getAudioEngine() const noexcept { return audioEngine.load(std::memory_order_relaxed); }
    void setAudioEngine(int eng) noexcept { audioEngine.store(eng, std::memory_order_relaxed); }

    // Persistent settings
    juce::String getSavedHost() const { return savedHost; }
    int getSavedPort() const { return savedPort; }
    void setSavedSettings(const juce::String& host, int port);

    juce::String getPublicStreamUrl() const { return publicStreamUrl; }
    void setPublicStreamUrl(const juce::String& url) { publicStreamUrl = url; }

    juce::String getSessionId() const { return currentSessionId; }
    juce::String getShareableStreamUrl() const;

    bool isStandaloneApp() const noexcept { return wrapperType == wrapperType_Standalone; }
    juce::Array<WasapiOutputDevice> getAvailableWindowsOutputs() const;
    juce::String getSelectedWindowsOutputId() const;
    WasapiCaptureStatus getWindowsCaptureStatus() const;
    void selectWindowsOutput(const juce::String& deviceId);

    void syncTelemetryToServer();

private:
    AudioFifo audioFifo;
    NetworkThread networkThread;

    std::atomic<float> leftPeak { 0.0f };
    std::atomic<float> rightPeak { 0.0f };

    // DAW Telemetry
    std::atomic<float> currentBpm { 0.0f };
    std::atomic<int> timeSigNumerator { 4 };
    std::atomic<int> timeSigDenominator { 4 };
    std::atomic<bool> isHostPlaying { false };
    std::atomic<float> currentTimeSec { 0.0f };
    double lastPpqPosition { -1.0 };
    double accumulatedPpqDelta { 0.0 };
    double accumulatedTimeDeltaSec { 0.0 };
    juce::CriticalSection dawInfoLock;
    juce::String currentTrackName { "MASTER BUS // MIXDOWN" };
    std::atomic<int> detectedKeyIndex { -1 }; // -1 -> "NO INPUT" (Strictly Lock-Free, no guessing)

    // DAW Song Key & Host Chord Extraction (Studio One, FL Studio, Logic Pro, Ableton)
    void processMidiAndDawKey(const juce::MidiBuffer& midiMessages);
    void parseKeyFromTrackName(const juce::String& trackName);

    // Superheterodyne Radio Carrier & Static State
    std::atomic<float> broadcastFrequency { 98.5f };
    std::atomic<float> tuningFrequency { 98.5f };
    std::atomic<float> staticMix { 0.60f };
    std::atomic<float> whistleMix { 0.50f };
    std::atomic<bool> staticEngineActive { true };
    std::atomic<bool> squelchActive { true };
    std::atomic<float> analogDrift { 0.25f };

    // Console Preamp & Channel Strip
    std::atomic<bool> monoCheckActive { false };
    std::atomic<bool> transmitActive { true };
    std::atomic<float> inputGainDb { 0.0f };
    std::atomic<float> fineTrimDb { 0.0f };
    std::atomic<float> faderSendDb { 0.0f };
    std::atomic<float> faderReturnDb { 0.0f };
    std::atomic<bool> fadersLinked { true };
    std::atomic<bool> muteLeft { false };
    std::atomic<bool> muteRight { false };
    std::atomic<bool> lowLatencyMode { true };
    std::atomic<bool> padActive { false };
    std::atomic<float> lowCutFreq { 20.0f };
    std::atomic<float> airToneDb { 0.0f };
    std::atomic<float> panPos { 0.0f };
    std::atomic<bool> driveActive { true };
    std::atomic<bool> eqActive { true };
    std::atomic<bool> phaseInvert { false };
    std::atomic<bool> swapChannelsActive { false };
    std::atomic<int> jitterBufferMs { 100 };
    std::atomic<int> audioEngine { 0 };

    // Audio DSP Filter & Oscillator States
    juce::Random rng;
    double currentSampleRate { 48000.0 };
    double resamplingSpeedRatio { 1.0 };
    int bufferedResampleFrames { 0 };
    float whistlePhase { 0.0f };
    float staticFilterL { 0.0f };
    float staticFilterR { 0.0f };
    float bandpassL { 0.0f };
    float bandpassR { 0.0f };

    // Real-Time Anti-Pop Parameter Smoothing (20ms Linear De-zippering)
    juce::SmoothedValue<float, juce::ValueSmoothingTypes::Linear> inputGainSmoothed;
    juce::SmoothedValue<float, juce::ValueSmoothingTypes::Linear> faderSendSmoothed;

    // Real-Time Host Sample Rate Resamplers (Pristine 48.0 kHz Network Alignment)
    juce::LagrangeInterpolator resamplerL;
    juce::LagrangeInterpolator resamplerR;

    juce::String savedHost { "127.0.0.1" };
    int savedPort { 9000 };
    juce::String publicStreamUrl { "" };
    juce::String currentSessionId;

    // Real-time preallocated audio buffers to guarantee ZERO heap allocations in processBlock
    void ensurePreallocatedBuffers(int minSamples);
    void ensureStreamingStarted();
    void processStereoPipeline(float* left, float* right, bool isStereo, int numSamples);
    void processStandaloneLoopbackBlock(const float* leftIn, const float* rightIn, int numSamples, double inputSampleRate);

    std::atomic<bool> streamingBootstrapped { false };

    WasapiLoopbackCapture wasapiLoopback;
    juce::String selectedWindowsOutputId { "__default__" };
    bool standaloneCaptureStarted { false };
    std::atomic<double> lastStandaloneAudioMs { 0.0 };
    std::atomic<double> standaloneClockSec { 0.0 };

    juce::AudioBuffer<float> preallocatedTransmitBuffer;
    juce::AudioBuffer<float> preallocatedResampledBuffer;
    juce::AudioBuffer<float> preallocatedResampleInput;
    juce::AudioBuffer<float> preallocatedStandaloneInput;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(MasterStreamerAudioProcessor)
};
