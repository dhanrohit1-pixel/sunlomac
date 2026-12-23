#include "WasapiLoopback.h"

#if JUCE_WINDOWS

#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <mmsystem.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <vector>

namespace
{
// GUIDs defined inline to avoid external symbol/INITGUID linkage conflicts across translation units.
const PROPERTYKEY kPKeyDeviceFriendlyName = {
    { 0xa45c254e, 0xdf1c, 0x4efd, { 0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0 } }, 14
};

const GUID kSubtypePcm = {
    0x00000001, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 }
};

const GUID kSubtypeIeeeFloat = {
    0x00000003, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71 }
};

struct ScopedComInit
{
    bool shouldUninit = false;
    bool initialized = false;

    explicit ScopedComInit (DWORD coInitFlags = COINIT_MULTITHREADED)
    {
        HRESULT hr = CoInitializeEx (nullptr, coInitFlags);
        if (hr == S_OK || hr == S_FALSE)
        {
            shouldUninit = true;
            initialized = true;
        }
        else if (hr == RPC_E_CHANGED_MODE)
        {
            // Calling thread already initialized COM in another apartment mode (e.g. JUCE STA message thread).
            shouldUninit = false;
            initialized = true;
        }
    }

    ~ScopedComInit()
    {
        if (shouldUninit)
            CoUninitialize();
    }
};

struct ScopedMmcss
{
    using FnRevert = BOOL (WINAPI*) (HANDLE);
    using FnSet = HANDLE (WINAPI*) (LPCWSTR, LPDWORD);

    HMODULE avrtModule = nullptr;
    HANDLE taskHandle = nullptr;
    FnRevert revertFn = nullptr;

    ScopedMmcss()
    {
        avrtModule = LoadLibraryW (L"avrt.dll");
        if (avrtModule != nullptr)
        {
            auto setFn = reinterpret_cast<FnSet> (GetProcAddress (avrtModule, "AvSetMmThreadCharacteristicsW"));
            revertFn = reinterpret_cast<FnRevert> (GetProcAddress (avrtModule, "AvRevertMmThreadCharacteristics"));
            if (setFn != nullptr)
            {
                DWORD taskIndex = 0;
                taskHandle = setFn (L"Pro Audio", &taskIndex);
            }
        }
    }

    ~ScopedMmcss()
    {
        if (taskHandle != nullptr && revertFn != nullptr)
            revertFn (taskHandle);
        if (avrtModule != nullptr)
            FreeLibrary (avrtModule);
    }
};

template <typename T>
void safeRelease (T*& ptr)
{
    if (ptr != nullptr)
    {
        ptr->Release();
        ptr = nullptr;
    }
}

juce::String readEndpointId (IMMDevice* device)
{
    if (device == nullptr)
        return {};
    LPWSTR rawId = nullptr;
    if (FAILED (device->GetId (&rawId)) || rawId == nullptr)
        return {};
    juce::String result (rawId);
    CoTaskMemFree (rawId);
    return result;
}

juce::String readDeviceFriendlyName (IMMDevice* device, const juce::String& fallbackName)
{
    if (device == nullptr)
        return fallbackName;

    IPropertyStore* props = nullptr;
    if (FAILED (device->OpenPropertyStore (STGM_READ, &props)) || props == nullptr)
        return fallbackName;

    PROPVARIANT varName;
    PropVariantInit (&varName);
    juce::String name = fallbackName;

    if (SUCCEEDED (props->GetValue (kPKeyDeviceFriendlyName, &varName)))
    {
        if (varName.vt == VT_LPWSTR && varName.pwszVal != nullptr && varName.pwszVal[0] != L'\0')
            name = juce::String (varName.pwszVal);
        PropVariantClear (&varName);
    }

    safeRelease (props);
    return name;
}

void readDeviceMixFormatInfo (IMMDevice* device, int& outChannels, int& outSampleRate)
{
    outChannels = 2;
    outSampleRate = 48000;
    if (device == nullptr)
        return;

    IAudioClient* client = nullptr;
    if (FAILED (device->Activate (__uuidof (IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**> (&client)))
        || client == nullptr)
        return;

    WAVEFORMATEX* wf = nullptr;
    if (SUCCEEDED (client->GetMixFormat (&wf)) && wf != nullptr)
    {
        outChannels = juce::jmax (1, static_cast<int> (wf->nChannels));
        outSampleRate = juce::jmax (8000, static_cast<int> (wf->nSamplesPerSec));
        CoTaskMemFree (wf);
    }
    safeRelease (client);
}

enum class SampleSampleEncoding
{
    Float32,
    Pcm16,
    Pcm24,
    Pcm32,
    Unsupported
};

SampleSampleEncoding detectEncoding (const WAVEFORMATEX* wf)
{
    if (wf == nullptr)
        return SampleSampleEncoding::Unsupported;

    if (wf->wFormatTag == WAVE_FORMAT_IEEE_FLOAT && wf->wBitsPerSample == 32)
        return SampleSampleEncoding::Float32;

    if (wf->wFormatTag == WAVE_FORMAT_PCM)
    {
        if (wf->wBitsPerSample == 16) return SampleSampleEncoding::Pcm16;
        if (wf->wBitsPerSample == 24) return SampleSampleEncoding::Pcm24;
        if (wf->wBitsPerSample == 32) return SampleSampleEncoding::Pcm32;
        return SampleSampleEncoding::Unsupported;
    }

    if (wf->wFormatTag == WAVE_FORMAT_EXTENSIBLE && wf->cbSize >= 22)
    {
        const auto* wfe = reinterpret_cast<const WAVEFORMATEXTENSIBLE*> (wf);
        if (IsEqualGUID (wfe->SubFormat, kSubtypeIeeeFloat) && wf->wBitsPerSample == 32)
            return SampleSampleEncoding::Float32;

        if (IsEqualGUID (wfe->SubFormat, kSubtypePcm))
        {
            if (wf->wBitsPerSample == 16) return SampleSampleEncoding::Pcm16;
            if (wf->wBitsPerSample == 24) return SampleSampleEncoding::Pcm24;
            if (wf->wBitsPerSample == 32) return SampleSampleEncoding::Pcm32;
        }
    }

    return SampleSampleEncoding::Unsupported;
}

inline float decodeChannelSample (const uint8_t* framePtr, int ch, SampleSampleEncoding enc, int bytesPerSample)
{
    const uint8_t* ptr = framePtr + (ch * bytesPerSample);
    switch (enc)
    {
        case SampleSampleEncoding::Float32:
        {
            float v = 0.0f;
            std::memcpy (&v, ptr, sizeof (float));
            return std::isfinite (v) ? v : 0.0f;
        }
        case SampleSampleEncoding::Pcm16:
        {
            int16_t v = 0;
            std::memcpy (&v, ptr, sizeof (int16_t));
            return static_cast<float> (v) * (1.0f / 32768.0f);
        }
        case SampleSampleEncoding::Pcm24:
        {
            int32_t v = (static_cast<int32_t> (ptr[0]))
                      | (static_cast<int32_t> (ptr[1]) << 8)
                      | (static_cast<int32_t> (static_cast<int8_t> (ptr[2])) << 16);
            return static_cast<float> (v) * (1.0f / 8388608.0f);
        }
        case SampleSampleEncoding::Pcm32:
        {
            int32_t v = 0;
            std::memcpy (&v, ptr, sizeof (int32_t));
            return static_cast<float> (v) * (1.0f / 2147483648.0f);
        }
        default:
            return 0.0f;
    }
}

void decodePacketToStereo (const uint8_t* data,
                           UINT32 numFrames,
                           int numChannels,
                           SampleSampleEncoding enc,
                           int blockAlign,
                           bool isSilent,
                           float* outL,
                           float* outR)
{
    if (isSilent || data == nullptr || enc == SampleSampleEncoding::Unsupported)
    {
        std::fill_n (outL, numFrames, 0.0f);
        std::fill_n (outR, numFrames, 0.0f);
        return;
    }

    const int bytesPerSample = (enc == SampleSampleEncoding::Pcm16) ? 2
                             : (enc == SampleSampleEncoding::Pcm24) ? 3
                             : 4;

    if (numChannels == 1)
    {
        for (UINT32 i = 0; i < numFrames; ++i)
        {
            const uint8_t* frame = data + i * static_cast<UINT32> (blockAlign);
            const float s = decodeChannelSample (frame, 0, enc, bytesPerSample);
            outL[i] = s;
            outR[i] = s;
        }
        return;
    }

    if (numChannels == 2)
    {
        if (enc == SampleSampleEncoding::Float32 && blockAlign == 8)
        {
            const float* f = reinterpret_cast<const float*> (data);
            for (UINT32 i = 0; i < numFrames; ++i)
            {
                const float l = f[i * 2];
                const float r = f[i * 2 + 1];
                outL[i] = std::isfinite (l) ? l : 0.0f;
                outR[i] = std::isfinite (r) ? r : 0.0f;
            }
        }
        else
        {
            for (UINT32 i = 0; i < numFrames; ++i)
            {
                const uint8_t* frame = data + i * static_cast<UINT32> (blockAlign);
                outL[i] = decodeChannelSample (frame, 0, enc, bytesPerSample);
                outR[i] = decodeChannelSample (frame, 1, enc, bytesPerSample);
            }
        }
        return;
    }

    // Multi-channel Windows spatial / 5.1 / 7.1 folddown to clean stereo (FL=0, FR=1, FC=2, LFE=3, BL=4, BR=5, SL=6, SR=7)
    for (UINT32 i = 0; i < numFrames; ++i)
    {
        const uint8_t* frame = data + i * static_cast<UINT32> (blockAlign);
        float l = decodeChannelSample (frame, 0, enc, bytesPerSample);
        float r = decodeChannelSample (frame, 1, enc, bytesPerSample);

        if (numChannels == 3)
        {
            const float center = 0.70710678f * decodeChannelSample (frame, 2, enc, bytesPerSample);
            l += center;
            r += center;
        }
        else if (numChannels == 4)
        {
            l += 0.5f * decodeChannelSample (frame, 2, enc, bytesPerSample);
            r += 0.5f * decodeChannelSample (frame, 3, enc, bytesPerSample);
        }
        else if (numChannels >= 5)
        {
            const float center = 0.70710678f * decodeChannelSample (frame, 2, enc, bytesPerSample);
            l += center + 0.5f * decodeChannelSample (frame, 4, enc, bytesPerSample);
            r += center;
            if (numChannels >= 6)
                r += 0.5f * decodeChannelSample (frame, 5, enc, bytesPerSample);
            if (numChannels >= 8)
            {
                l += 0.5f * decodeChannelSample (frame, 6, enc, bytesPerSample);
                r += 0.5f * decodeChannelSample (frame, 7, enc, bytesPerSample);
            }
        }

        outL[i] = l;
        outR[i] = r;
    }
}

juce::String queryDefaultOutputId (IMMDeviceEnumerator* enumerator)
{
    if (enumerator == nullptr)
        return {};
    IMMDevice* dev = nullptr;
    if (FAILED (enumerator->GetDefaultAudioEndpoint (eRender, eConsole, &dev)) || dev == nullptr)
        return {};
    auto id = readEndpointId (dev);
    safeRelease (dev);
    return id;
}

} // namespace

WasapiLoopbackCapture::WasapiLoopbackCapture()
    : juce::Thread ("SUN LO WASAPI Loopback")
{
}

WasapiLoopbackCapture::~WasapiLoopbackCapture()
{
    stopCapture();
}

juce::Array<WasapiOutputDevice> WasapiLoopbackCapture::enumerateOutputDevices()
{
    juce::Array<WasapiOutputDevice> list;
    ScopedComInit com (COINIT_MULTITHREADED);
    if (! com.initialized)
        return list;

    IMMDeviceEnumerator* enumerator = nullptr;
    if (FAILED (CoCreateInstance (__uuidof (MMDeviceEnumerator),
                                  nullptr,
                                  CLSCTX_ALL,
                                  __uuidof (IMMDeviceEnumerator),
                                  reinterpret_cast<void**> (&enumerator)))
        || enumerator == nullptr)
    {
        return list;
    }

    const juce::String defaultId = queryDefaultOutputId (enumerator);
    juce::String defaultName = "Windows Default Output";
    int defaultChannels = 2;
    int defaultSampleRate = 48000;

    IMMDeviceCollection* collection = nullptr;
    if (SUCCEEDED (enumerator->EnumAudioEndpoints (eRender, DEVICE_STATE_ACTIVE, &collection)) && collection != nullptr)
    {
        UINT count = 0;
        collection->GetCount (&count);

        juce::Array<WasapiOutputDevice> physicalDevices;
        for (UINT i = 0; i < count; ++i)
        {
            IMMDevice* device = nullptr;
            if (SUCCEEDED (collection->Item (i, &device)) && device != nullptr)
            {
                WasapiOutputDevice info;
                info.id = readEndpointId (device);
                info.name = readDeviceFriendlyName (device, "Audio Output " + juce::String (static_cast<int> (i + 1)));
                info.isDefault = (defaultId.isNotEmpty() && info.id == defaultId);
                readDeviceMixFormatInfo (device, info.channels, info.sampleRate);

                if (info.isDefault)
                {
                    defaultName = info.name;
                    defaultChannels = info.channels;
                    defaultSampleRate = info.sampleRate;
                }

                if (info.id.isNotEmpty())
                    physicalDevices.add (info);

                safeRelease (device);
            }
        }
        safeRelease (collection);

        WasapiOutputDevice autoDefault;
        autoDefault.id = "__default__";
        autoDefault.name = "Windows Default (" + defaultName + ")";
        autoDefault.isDefault = true;
        autoDefault.channels = defaultChannels;
        autoDefault.sampleRate = defaultSampleRate;
        list.add (autoDefault);

        // Place actual physical devices after the dynamic default follow-mode entry
        for (const auto& d : physicalDevices)
            list.add (d);
    }

    safeRelease (enumerator);
    return list;
}

void WasapiLoopbackCapture::startCapture (const juce::String& deviceId, AudioCallback callback)
{
    stopCapture();

    {
        const juce::ScopedLock sl (stateLock);
        audioCallback = std::move (callback);
        requestedDeviceId = deviceId.isEmpty() ? juce::String ("__default__") : deviceId;
        status.requestedDeviceId = requestedDeviceId;
        status.lastError.clear();
    }

    deviceGeneration.fetch_add (1, std::memory_order_release);
    startThread (juce::Thread::Priority::highest);
}

void WasapiLoopbackCapture::stopCapture()
{
    signalThreadShouldExit();
    deviceGeneration.fetch_add (1, std::memory_order_release);
    stopThread (2500);

    const juce::ScopedLock sl (stateLock);
    status.capturing = false;
    audioCallback = nullptr;
}

void WasapiLoopbackCapture::selectDevice (const juce::String& deviceId)
{
    {
        const juce::ScopedLock sl (stateLock);
        requestedDeviceId = deviceId.isEmpty() ? juce::String ("__default__") : deviceId;
        status.requestedDeviceId = requestedDeviceId;
        status.lastError.clear();
    }
    deviceGeneration.fetch_add (1, std::memory_order_release);
}

juce::String WasapiLoopbackCapture::getRequestedDeviceId() const
{
    const juce::ScopedLock sl (stateLock);
    return requestedDeviceId;
}

WasapiCaptureStatus WasapiLoopbackCapture::getStatus() const
{
    const juce::ScopedLock sl (stateLock);
    return status;
}

void WasapiLoopbackCapture::run()
{
    ScopedComInit com (COINIT_MULTITHREADED);
    ScopedMmcss mmcss;
    timeBeginPeriod (1);

    IMMDeviceEnumerator* enumerator = nullptr;
    if (! com.initialized
        || FAILED (CoCreateInstance (__uuidof (MMDeviceEnumerator),
                                     nullptr,
                                     CLSCTX_ALL,
                                     __uuidof (IMMDeviceEnumerator),
                                     reinterpret_cast<void**> (&enumerator)))
        || enumerator == nullptr)
    {
        const juce::ScopedLock sl (stateLock);
        status.capturing = false;
        status.lastError = "Failed to initialize Windows WASAPI device enumerator";
        timeEndPeriod (1);
        return;
    }

    LARGE_INTEGER qpcFreq {};
    QueryPerformanceFrequency (&qpcFreq);
    const double invQpcFreq = qpcFreq.QuadPart > 0 ? (1.0 / static_cast<double> (qpcFreq.QuadPart)) : (1.0 / 10000000.0);

    std::vector<float> leftScratch (16384, 0.0f);
    std::vector<float> rightScratch (16384, 0.0f);

    while (! threadShouldExit())
    {
        const uint32_t targetGen = deviceGeneration.load (std::memory_order_acquire);
        juce::String targetId;
        AudioCallback cb;
        {
            const juce::ScopedLock sl (stateLock);
            targetId = requestedDeviceId;
            cb = audioCallback;
        }

        IMMDevice* device = nullptr;
        HRESULT hr = E_FAIL;
        const bool followDefault = (targetId.isEmpty() || targetId == "__default__");

        if (followDefault)
            hr = enumerator->GetDefaultAudioEndpoint (eRender, eConsole, &device);
        else
            hr = enumerator->GetDevice (targetId.toWideCharPointer(), &device);

        if (FAILED (hr) || device == nullptr)
        {
            // Fallback to default endpoint if saved device is unplugged
            if (! followDefault)
                hr = enumerator->GetDefaultAudioEndpoint (eRender, eConsole, &device);

            if (FAILED (hr) || device == nullptr)
            {
                const juce::ScopedLock sl (stateLock);
                status.capturing = false;
                status.lastError = "No active Windows playback device found";
                for (int w = 0; w < 25 && ! threadShouldExit() && deviceGeneration.load (std::memory_order_acquire) == targetGen; ++w)
                    Sleep (20);
                continue;
            }
        }

        const juce::String openedId = readEndpointId (device);
        const juce::String openedName = readDeviceFriendlyName (device, "Windows Audio Output");

        IAudioClient* audioClient = nullptr;
        IAudioCaptureClient* captureClient = nullptr;
        WAVEFORMATEX* mixFormat = nullptr;

        hr = device->Activate (__uuidof (IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**> (&audioClient));
        if (SUCCEEDED (hr) && audioClient != nullptr)
            hr = audioClient->GetMixFormat (&mixFormat);

        if (SUCCEEDED (hr) && mixFormat != nullptr)
        {
            // 100ms loopback buffer gives smooth jitter-free reads
            hr = audioClient->Initialize (AUDCLNT_SHAREMODE_SHARED,
                                          AUDCLNT_STREAMFLAGS_LOOPBACK,
                                          1000000,
                                          0,
                                          mixFormat,
                                          nullptr);
            if (FAILED (hr))
            {
                hr = audioClient->Initialize (AUDCLNT_SHAREMODE_SHARED,
                                              AUDCLNT_STREAMFLAGS_LOOPBACK,
                                              0,
                                              0,
                                              mixFormat,
                                              nullptr);
            }
        }

        if (SUCCEEDED (hr) && audioClient != nullptr)
            hr = audioClient->GetService (__uuidof (IAudioCaptureClient), reinterpret_cast<void**> (&captureClient));

        const SampleSampleEncoding encoding = detectEncoding (mixFormat);
        if (FAILED (hr) || captureClient == nullptr || encoding == SampleSampleEncoding::Unsupported)
        {
            {
                const juce::ScopedLock sl (stateLock);
                status.capturing = false;
                status.lastError = "Could not open loopback stream on " + openedName;
            }
            if (mixFormat != nullptr) CoTaskMemFree (mixFormat);
            safeRelease (captureClient);
            safeRelease (audioClient);
            safeRelease (device);

            for (int w = 0; w < 25 && ! threadShouldExit() && deviceGeneration.load (std::memory_order_acquire) == targetGen; ++w)
                Sleep (20);
            continue;
        }

        const int sampleRate = juce::jmax (8000, static_cast<int> (mixFormat->nSamplesPerSec));
        const int numChannels = juce::jmax (1, static_cast<int> (mixFormat->nChannels));
        const int blockAlign = juce::jmax (1, static_cast<int> (mixFormat->nBlockAlign));

        hr = audioClient->Start();
        if (FAILED (hr))
        {
            {
                const juce::ScopedLock sl (stateLock);
                status.capturing = false;
                status.lastError = "Failed to start WASAPI loopback capture";
            }
            CoTaskMemFree (mixFormat);
            safeRelease (captureClient);
            safeRelease (audioClient);
            safeRelease (device);
            Sleep (250);
            continue;
        }

        {
            const juce::ScopedLock sl (stateLock);
            status.requestedDeviceId = targetId;
            status.activeDeviceId = openedId;
            status.activeDeviceName = openedName;
            status.activeSampleRate = sampleRate;
            status.activeChannels = numChannels;
            status.capturing = true;
            status.lastError.clear();
        }

        LARGE_INTEGER lastEmitQpc {};
        QueryPerformanceCounter (&lastEmitQpc);
        int defaultCheckCounter = 0;

        while (! threadShouldExit() && deviceGeneration.load (std::memory_order_acquire) == targetGen)
        {
            bool deviceError = false;
            bool emittedAudioThisPass = false;

            for (;;)
            {
                UINT32 packetLength = 0;
                hr = captureClient->GetNextPacketSize (&packetLength);
                if (FAILED (hr))
                {
                    deviceError = true;
                    break;
                }
                if (packetLength == 0)
                    break;

                BYTE* data = nullptr;
                UINT32 numFrames = 0;
                DWORD flags = 0;
                hr = captureClient->GetBuffer (&data, &numFrames, &flags, nullptr, nullptr);
                if (FAILED (hr))
                {
                    deviceError = true;
                    break;
                }

                if (numFrames > 0)
                {
                    if (leftScratch.size() < numFrames)
                    {
                        leftScratch.resize (numFrames, 0.0f);
                        rightScratch.resize (numFrames, 0.0f);
                    }

                    const bool isSilent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
                    decodePacketToStereo (data,
                                          numFrames,
                                          numChannels,
                                          encoding,
                                          blockAlign,
                                          isSilent,
                                          leftScratch.data(),
                                          rightScratch.data());

                    if (cb)
                        cb (leftScratch.data(), rightScratch.data(), static_cast<int> (numFrames), static_cast<double> (sampleRate));

                    emittedAudioThisPass = true;
                }

                hr = captureClient->ReleaseBuffer (numFrames);
                if (FAILED (hr))
                {
                    deviceError = true;
                    break;
                }
            }

            if (deviceError)
                break;

            LARGE_INTEGER nowQpc {};
            QueryPerformanceCounter (&nowQpc);

            if (emittedAudioThisPass)
            {
                lastEmitQpc = nowQpc;
            }
            else
            {
                // When no Windows app renders audio, WASAPI loopback produces 0 packets.
                // Pace exact 1x stereo silence blocks so WebSocket VU/meter decay & stream clocks run smoothly.
                const double elapsedSec = static_cast<double> (nowQpc.QuadPart - lastEmitQpc.QuadPart) * invQpcFreq;
                if (elapsedSec >= 0.020)
                {
                    const int chunkFrames = juce::jlimit (64, 4096, static_cast<int> (std::floor (elapsedSec * static_cast<double> (sampleRate))));
                    if (leftScratch.size() < static_cast<size_t> (chunkFrames))
                    {
                        leftScratch.resize (static_cast<size_t> (chunkFrames), 0.0f);
                        rightScratch.resize (static_cast<size_t> (chunkFrames), 0.0f);
                    }
                    std::fill_n (leftScratch.data(), chunkFrames, 0.0f);
                    std::fill_n (rightScratch.data(), chunkFrames, 0.0f);

                    if (cb)
                        cb (leftScratch.data(), rightScratch.data(), chunkFrames, static_cast<double> (sampleRate));

                    const double consumedQpcTicks = (static_cast<double> (chunkFrames) / static_cast<double> (sampleRate)) * static_cast<double> (qpcFreq.QuadPart);
                    lastEmitQpc.QuadPart += static_cast<LONGLONG> (consumedQpcTicks);
                    if ((nowQpc.QuadPart - lastEmitQpc.QuadPart) * invQpcFreq > 0.100)
                        lastEmitQpc = nowQpc;
                }
            }

            // Periodically verify whether Windows default playback device changed while in follow-default mode
            if (followDefault && ++defaultCheckCounter >= 120)
            {
                defaultCheckCounter = 0;
                const juce::String currentDefaultId = queryDefaultOutputId (enumerator);
                if (currentDefaultId.isNotEmpty() && currentDefaultId != openedId)
                    break;
            }

            Sleep (6);
        }

        audioClient->Stop();
        CoTaskMemFree (mixFormat);
        safeRelease (captureClient);
        safeRelease (audioClient);
        safeRelease (device);
    }

    safeRelease (enumerator);
    timeEndPeriod (1);

    const juce::ScopedLock sl (stateLock);
    status.capturing = false;
}

#elif !JUCE_MAC

WasapiLoopbackCapture::WasapiLoopbackCapture()
    : juce::Thread ("SUN LO WASAPI Stub")
{
}

WasapiLoopbackCapture::~WasapiLoopbackCapture()
{
    stopCapture();
}

juce::Array<WasapiOutputDevice> WasapiLoopbackCapture::enumerateOutputDevices()
{
    return {};
}

void WasapiLoopbackCapture::startCapture (const juce::String&, AudioCallback) {}
void WasapiLoopbackCapture::stopCapture() {}
void WasapiLoopbackCapture::selectDevice (const juce::String&) {}
juce::String WasapiLoopbackCapture::getRequestedDeviceId() const { return {}; }
WasapiCaptureStatus WasapiLoopbackCapture::getStatus() const { return {}; }
void WasapiLoopbackCapture::run() {}

#endif
