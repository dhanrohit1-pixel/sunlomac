#pragma once

#include <juce_core/juce_core.h>
#include <atomic>
#include <functional>

struct WasapiOutputDevice
{
    juce::String id;       // "__default__" or WASAPI endpoint ID
    juce::String name;     // Human-readable Windows endpoint name
    bool isDefault = false;
    int channels = 2;
    int sampleRate = 48000;
};

struct WasapiCaptureStatus
{
    juce::String requestedDeviceId { "__default__" };
    juce::String activeDeviceId;
    juce::String activeDeviceName { "Windows Default Output" };
    int activeSampleRate = 48000;
    int activeChannels = 2;
    bool capturing = false;
    juce::String lastError;
};

class WasapiLoopbackCapture : private juce::Thread
{
public:
    using AudioCallback = std::function<void (const float* left,
                                              const float* right,
                                              int numSamples,
                                              double sampleRate)>;

    WasapiLoopbackCapture();
    ~WasapiLoopbackCapture() override;

    static juce::Array<WasapiOutputDevice> enumerateOutputDevices();

    void startCapture (const juce::String& deviceId, AudioCallback callback);
    void stopCapture();
    void selectDevice (const juce::String& deviceId);

    juce::String getRequestedDeviceId() const;
    WasapiCaptureStatus getStatus() const;

private:
    void run() override;

    mutable juce::CriticalSection stateLock;
    AudioCallback audioCallback;
    juce::String requestedDeviceId { "__default__" };
    WasapiCaptureStatus status;
    std::atomic<uint32_t> deviceGeneration { 1 };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (WasapiLoopbackCapture)
};
