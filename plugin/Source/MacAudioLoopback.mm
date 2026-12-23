#include "WasapiLoopback.h"

#if JUCE_MAC

#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>
#if defined(__MAC_OS_X_VERSION_MAX_ALLOWED) && __MAC_OS_X_VERSION_MAX_ALLOWED >= 140200
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#define SUNLO_HAS_PROCESS_TAP_SDK 1
#else
#define SUNLO_HAS_PROCESS_TAP_SDK 0
#endif

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <unistd.h>
#include <vector>

namespace
{
    static juce::String cfStringToJuce (CFStringRef cfStr)
    {
        if (cfStr == nullptr)
            return {};
        const CFIndex len = CFStringGetLength (cfStr);
        if (len <= 0)
            return {};
        const CFIndex maxSize = CFStringGetMaximumSizeForEncoding (len, kCFStringEncodingUTF8) + 1;
        std::vector<char> buf ((size_t) maxSize, 0);
        if (CFStringGetCString (cfStr, buf.data(), maxSize, kCFStringEncodingUTF8))
            return juce::String::fromUTF8 (buf.data());
        return {};
    }

    static bool getAudioObjectUInt32 (AudioObjectID obj,
                                      AudioObjectPropertySelector sel,
                                      AudioObjectPropertyScope scope,
                                      UInt32& outVal)
    {
        AudioObjectPropertyAddress addr = { sel, scope, kAudioObjectPropertyElementMain };
        if (! AudioObjectHasProperty (obj, &addr))
            return false;
        UInt32 size = sizeof (UInt32);
        return AudioObjectGetPropertyData (obj, &addr, 0, nullptr, &size, &outVal) == noErr;
    }

    static double getDeviceSampleRate (AudioDeviceID devID)
    {
        AudioObjectPropertyAddress addr = {
            kAudioDevicePropertyNominalSampleRate,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        Float64 sr = 0.0;
        UInt32 size = sizeof (sr);
        if (AudioObjectGetPropertyData (devID, &addr, 0, nullptr, &size, &sr) == noErr && sr > 1000.0)
            return (double) sr;
        return 48000.0;
    }

    static juce::String getDeviceStringProp (AudioDeviceID devID, AudioObjectPropertySelector sel)
    {
        AudioObjectPropertyAddress addr = { sel, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
        CFStringRef cfStr = nullptr;
        UInt32 size = sizeof (cfStr);
        if (AudioObjectGetPropertyData (devID, &addr, 0, nullptr, &size, &cfStr) == noErr && cfStr != nullptr)
        {
            juce::String res = cfStringToJuce (cfStr);
            CFRelease (cfStr);
            return res;
        }
        return {};
    }

    static int getDeviceChannelCount (AudioDeviceID devID, AudioObjectPropertyScope scope)
    {
        AudioObjectPropertyAddress addr = {
            kAudioDevicePropertyStreamConfiguration,
            scope,
            kAudioObjectPropertyElementMain
        };
        UInt32 size = 0;
        if (AudioObjectGetPropertyDataSize (devID, &addr, 0, nullptr, &size) != noErr || size == 0)
            return 0;
        std::vector<uint8_t> raw (size, 0);
        if (AudioObjectGetPropertyData (devID, &addr, 0, nullptr, &size, raw.data()) != noErr)
            return 0;
        const auto* list = reinterpret_cast<const AudioBufferList*> (raw.data());
        int total = 0;
        for (UInt32 i = 0; i < list->mNumberBuffers; ++i)
            total += (int) list->mBuffers[i].mNumberChannels;
        return total;
    }

    static AudioDeviceID getDefaultDevice (AudioObjectPropertySelector sel)
    {
        AudioObjectPropertyAddress addr = { sel, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
        AudioDeviceID devID = kAudioObjectUnknown;
        UInt32 size = sizeof (devID);
        if (AudioObjectGetPropertyData (kAudioObjectSystemObject, &addr, 0, nullptr, &size, &devID) != noErr)
            return kAudioObjectUnknown;
        return devID;
    }

    static AudioDeviceID findDeviceByUID (const juce::String& uid)
    {
        if (uid.isEmpty())
            return kAudioObjectUnknown;

        AudioObjectPropertyAddress addr = {
            kAudioHardwarePropertyDevices,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        UInt32 size = 0;
        if (AudioObjectGetPropertyDataSize (kAudioObjectSystemObject, &addr, 0, nullptr, &size) != noErr || size == 0)
            return kAudioObjectUnknown;
        const UInt32 count = size / sizeof (AudioDeviceID);
        std::vector<AudioDeviceID> devs (count);
        if (AudioObjectGetPropertyData (kAudioObjectSystemObject, &addr, 0, nullptr, &size, devs.data()) != noErr)
            return kAudioObjectUnknown;

        for (AudioDeviceID id : devs)
        {
            if (getDeviceStringProp (id, kAudioDevicePropertyDeviceUID) == uid)
                return id;
        }
        return kAudioObjectUnknown;
    }

    static bool supportsProcessTapRuntime()
    {
#if SUNLO_HAS_PROCESS_TAP_SDK
        if (@available (macOS 14.2, *))
            return true;
#endif
        return false;
    }

#if SUNLO_HAS_PROCESS_TAP_SDK
    API_AVAILABLE(macos(14.2))
    static AudioObjectID translatePidToProcessObject (pid_t targetPid)
    {
        AudioObjectPropertyAddress addr = {
            kAudioHardwarePropertyTranslatePIDToProcessObject,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        pid_t pid = targetPid;
        AudioObjectID procObj = kAudioObjectUnknown;
        UInt32 size = sizeof (procObj);
        if (AudioObjectGetPropertyData (kAudioObjectSystemObject, &addr, sizeof (pid_t), &pid, &size, &procObj) != noErr)
            return kAudioObjectUnknown;
        return procObj;
    }

    struct RunningAudioApp
    {
        pid_t pid = 0;
        AudioObjectID objectId = kAudioObjectUnknown;
        juce::String name;
        juce::String bundleId;
        bool isRunningOutput = false;
    };

    API_AVAILABLE(macos(14.2))
    static juce::Array<RunningAudioApp> enumerateRunningAudioApps()
    {
        juce::Array<RunningAudioApp> result;
        const pid_t selfPid = getpid();

        AudioObjectPropertyAddress addr = {
            kAudioHardwarePropertyProcessObjectList,
            kAudioObjectPropertyScopeGlobal,
            kAudioObjectPropertyElementMain
        };
        UInt32 size = 0;
        if (AudioObjectGetPropertyDataSize (kAudioObjectSystemObject, &addr, 0, nullptr, &size) != noErr || size == 0)
            return result;

        const UInt32 count = size / sizeof (AudioObjectID);
        std::vector<AudioObjectID> objs (count);
        if (AudioObjectGetPropertyData (kAudioObjectSystemObject, &addr, 0, nullptr, &size, objs.data()) != noErr)
            return result;

        @autoreleasepool
        {
            for (AudioObjectID obj : objs)
            {
                UInt32 pidVal = 0;
                if (! getAudioObjectUInt32 (obj, kAudioProcessPropertyPID, kAudioObjectPropertyScopeGlobal, pidVal))
                    continue;
                const pid_t pid = (pid_t) pidVal;
                if (pid <= 0 || pid == selfPid)
                    continue;

                UInt32 runningOut = 0;
                getAudioObjectUInt32 (obj, kAudioProcessPropertyIsRunningOutput, kAudioObjectPropertyScopeGlobal, runningOut);

                juce::String bundleId = getDeviceStringProp (obj, kAudioProcessPropertyBundleID);
                NSRunningApplication* app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];

                // Skip invisible helper daemons unless they are actively playing audio
                const bool isRegularApp = (app != nil && app.activationPolicy == NSApplicationActivationPolicyRegular);
                if (! isRegularApp && runningOut == 0)
                    continue;

                juce::String displayName;
                if (app != nil && app.localizedName != nil && app.localizedName.length > 0)
                    displayName = juce::String::fromUTF8 ([app.localizedName UTF8String]);
                else if (bundleId.isNotEmpty())
                    displayName = bundleId.fromLastOccurrenceOf (".", false, false);
                else
                    continue;

                if (displayName.equalsIgnoreCase ("SUN LO") || bundleId.startsWithIgnoreCase ("com.sunlo."))
                    continue;

                RunningAudioApp entry;
                entry.pid = pid;
                entry.objectId = obj;
                entry.name = displayName;
                entry.bundleId = bundleId;
                entry.isRunningOutput = (runningOut != 0);
                result.add (entry);
            }
        }

        // Put actively playing apps first, then alphabetical
        std::sort (result.begin(), result.end(), [] (const RunningAudioApp& a, const RunningAudioApp& b)
        {
            if (a.isRunningOutput != b.isRunningOutput)
                return a.isRunningOutput;
            return a.name.compareIgnoreCase (b.name) < 0;
        });

        return result;
    }
#endif

    struct MacAudioCaptureContext
    {
        WasapiLoopbackCapture::AudioCallback callback;
        std::vector<float> leftScratch;
        std::vector<float> rightScratch;
        std::atomic<bool> active { false };
        std::atomic<int> inFlight { 0 };
        std::atomic<double> sampleRate { 48000.0 };
        std::atomic<int> channels { 2 };
    };

    static OSStatus macCoreAudioIOProc (AudioDeviceID /*inDevice*/,
                                        const AudioTimeStamp* /*inNow*/,
                                        const AudioBufferList* inInputData,
                                        const AudioTimeStamp* /*inInputTime*/,
                                        AudioBufferList* /*outOutputData*/,
                                        const AudioTimeStamp* /*inOutputTime*/,
                                        void* inClientData)
    {
        auto* ctx = static_cast<MacAudioCaptureContext*> (inClientData);
        if (ctx == nullptr || ! ctx->active.load (std::memory_order_acquire) || inInputData == nullptr)
            return noErr;

        ctx->inFlight.fetch_add (1, std::memory_order_acq_rel);
        if (ctx->active.load (std::memory_order_relaxed) && inInputData->mNumberBuffers > 0)
        {
            const AudioBuffer& buf0 = inInputData->mBuffers[0];
            if (buf0.mData != nullptr && buf0.mDataByteSize >= sizeof (float) && buf0.mNumberChannels > 0)
            {
                const int maxFrames = (int) ctx->leftScratch.size();
                int numFrames = 0;

                if (inInputData->mNumberBuffers >= 2 && inInputData->mBuffers[1].mData != nullptr)
                {
                    // Non-interleaved stereo (separate L and R buffers)
                    const AudioBuffer& buf1 = inInputData->mBuffers[1];
                    const int ch0Frames = (int) (buf0.mDataByteSize / (sizeof (float) * buf0.mNumberChannels));
                    const int ch1Frames = (int) (buf1.mDataByteSize / (sizeof (float) * buf1.mNumberChannels));
                    numFrames = juce::jmin (maxFrames, juce::jmin (ch0Frames, ch1Frames));
                    const float* srcL = static_cast<const float*> (buf0.mData);
                    const float* srcR = static_cast<const float*> (buf1.mData);
                    if (buf0.mNumberChannels == 1 && buf1.mNumberChannels == 1)
                    {
                        std::memcpy (ctx->leftScratch.data(), srcL, (size_t) numFrames * sizeof (float));
                        std::memcpy (ctx->rightScratch.data(), srcR, (size_t) numFrames * sizeof (float));
                    }
                    else
                    {
                        for (int i = 0; i < numFrames; ++i)
                        {
                            ctx->leftScratch[(size_t) i] = srcL[(size_t) i * buf0.mNumberChannels];
                            ctx->rightScratch[(size_t) i] = srcR[(size_t) i * buf1.mNumberChannels];
                        }
                    }
                }
                else
                {
                    // Interleaved mono, stereo, or multi-channel
                    const int ch = (int) buf0.mNumberChannels;
                    numFrames = juce::jmin (maxFrames, (int) (buf0.mDataByteSize / (sizeof (float) * (UInt32) ch)));
                    const float* src = static_cast<const float*> (buf0.mData);
                    if (ch == 1)
                    {
                        std::memcpy (ctx->leftScratch.data(), src, (size_t) numFrames * sizeof (float));
                        std::memcpy (ctx->rightScratch.data(), src, (size_t) numFrames * sizeof (float));
                    }
                    else
                    {
                        for (int i = 0; i < numFrames; ++i)
                        {
                            ctx->leftScratch[(size_t) i] = src[(size_t) i * (size_t) ch];
                            ctx->rightScratch[(size_t) i] = src[(size_t) i * (size_t) ch + 1];
                        }
                    }
                }

                if (numFrames > 0 && ctx->callback)
                    ctx->callback (ctx->leftScratch.data(),
                                   ctx->rightScratch.data(),
                                   numFrames,
                                   ctx->sampleRate.load (std::memory_order_relaxed));
            }
        }
        ctx->inFlight.fetch_sub (1, std::memory_order_acq_rel);
        return noErr;
    }

    static MacAudioCaptureContext gCaptureCtx;
} // namespace

WasapiLoopbackCapture::WasapiLoopbackCapture()
    : juce::Thread ("SUN LO macOS CoreAudio Loopback")
{
    gCaptureCtx.leftScratch.assign (8192, 0.0f);
    gCaptureCtx.rightScratch.assign (8192, 0.0f);
    status.activeDeviceName = supportsProcessTapRuntime()
        ? "System Output (All Apps)"
        : "macOS Audio Input";
}

WasapiLoopbackCapture::~WasapiLoopbackCapture()
{
    stopCapture();
}

juce::Array<WasapiOutputDevice> WasapiLoopbackCapture::enumerateOutputDevices()
{
    juce::Array<WasapiOutputDevice> devices;

    const AudioDeviceID defOut = getDefaultDevice (kAudioHardwarePropertyDefaultOutputDevice);
    const double defOutSr = (defOut != kAudioObjectUnknown) ? getDeviceSampleRate (defOut) : 48000.0;

    if (supportsProcessTapRuntime())
    {
        WasapiOutputDevice sysAll;
        sysAll.id = "__default__";
        sysAll.name = "System Output (All Apps)";
        sysAll.isDefault = true;
        sysAll.channels = 2;
        sysAll.sampleRate = juce::roundToInt (defOutSr);
        devices.add (sysAll);

#if SUNLO_HAS_PROCESS_TAP_SDK
        if (@available (macOS 14.2, *))
        {
            const auto apps = enumerateRunningAudioApps();
            for (const auto& a : apps)
            {
                WasapiOutputDevice item;
                item.id = "app:" + juce::String ((int64_t) a.pid);
                item.name = a.name + (a.isRunningOutput ? " [Playing]" : " (App)");
                item.isDefault = false;
                item.channels = 2;
                item.sampleRate = juce::roundToInt (defOutSr);
                devices.add (item);
            }
        }
#endif
    }

    // Also include every CoreAudio input device (BlackHole, Loopback, Soundflower, Interfaces, Mic)
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize (kAudioObjectSystemObject, &addr, 0, nullptr, &size) == noErr && size > 0)
    {
        const UInt32 count = size / sizeof (AudioDeviceID);
        std::vector<AudioDeviceID> devs (count);
        if (AudioObjectGetPropertyData (kAudioObjectSystemObject, &addr, 0, nullptr, &size, devs.data()) == noErr)
        {
            const AudioDeviceID defIn = getDefaultDevice (kAudioHardwarePropertyDefaultInputDevice);
            for (AudioDeviceID id : devs)
            {
                const int inCh = getDeviceChannelCount (id, kAudioDevicePropertyScopeInput);
                if (inCh <= 0)
                    continue;
                const juce::String uid = getDeviceStringProp (id, kAudioDevicePropertyDeviceUID);
                const juce::String name = getDeviceStringProp (id, kAudioObjectPropertyName);
                if (uid.isEmpty() || name.isEmpty())
                    continue;
                // Hide our own private aggregate tap devices if any linger
                if (name.startsWith ("SUN LO Tap Aggregate"))
                    continue;

                WasapiOutputDevice item;
                item.id = "input:" + uid;
                item.name = "Input: " + name;
                item.isDefault = (! supportsProcessTapRuntime() && id == defIn);
                item.channels = inCh;
                item.sampleRate = juce::roundToInt (getDeviceSampleRate (id));
                devices.add (item);
            }
        }
    }

    return devices;
}

void WasapiLoopbackCapture::startCapture (const juce::String& deviceId, AudioCallback callback)
{
    {
        const juce::ScopedLock sl (stateLock);
        requestedDeviceId = deviceId.isEmpty() ? juce::String ("__default__") : deviceId;
        audioCallback = std::move (callback);
        status.requestedDeviceId = requestedDeviceId;
        status.lastError.clear();
    }

    deviceGeneration.fetch_add (1, std::memory_order_acq_rel);
    if (! isThreadRunning())
        startThread (juce::Thread::Priority::normal);
}

void WasapiLoopbackCapture::stopCapture()
{
    signalThreadShouldExit();
    gCaptureCtx.active.store (false, std::memory_order_release);
    deviceGeneration.fetch_add (1, std::memory_order_acq_rel);
    stopThread (3000);
}

void WasapiLoopbackCapture::selectDevice (const juce::String& deviceId)
{
    {
        const juce::ScopedLock sl (stateLock);
        requestedDeviceId = deviceId.isEmpty() ? juce::String ("__default__") : deviceId;
        status.requestedDeviceId = requestedDeviceId;
        status.lastError.clear();
    }
    deviceGeneration.fetch_add (1, std::memory_order_acq_rel);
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
    while (! threadShouldExit())
    {
        const uint32_t currentGen = deviceGeneration.load (std::memory_order_acquire);
        juce::String reqId;
        AudioCallback cb;
        {
            const juce::ScopedLock sl (stateLock);
            reqId = requestedDeviceId;
            cb = audioCallback;
        }

        AudioDeviceID captureDeviceID = kAudioObjectUnknown;
        AudioObjectID createdTapID = kAudioObjectUnknown;
        AudioDeviceID createdAggregateID = kAudioObjectUnknown;
        AudioDeviceIOProcID ioProcID = nullptr;
        juce::String openedName;
        double openedRate = 48000.0;
        int openedChannels = 2;
        juce::String openError;

        auto cleanup = [&]()
        {
            gCaptureCtx.active.store (false, std::memory_order_release);
            if (captureDeviceID != kAudioObjectUnknown && ioProcID != nullptr)
            {
                AudioDeviceStop (captureDeviceID, ioProcID);
                // Wait briefly for any in-flight real-time callback to exit
                for (int w = 0; w < 100 && gCaptureCtx.inFlight.load (std::memory_order_acquire) > 0; ++w)
                    juce::Thread::sleep (2);
                AudioDeviceDestroyIOProcID (captureDeviceID, ioProcID);
                ioProcID = nullptr;
            }
            if (createdAggregateID != kAudioObjectUnknown)
            {
                AudioHardwareDestroyAggregateDevice (createdAggregateID);
                createdAggregateID = kAudioObjectUnknown;
            }
#if SUNLO_HAS_PROCESS_TAP_SDK
            if (@available (macOS 14.2, *))
            {
                if (createdTapID != kAudioObjectUnknown)
                {
                    AudioHardwareDestroyProcessTap (createdTapID);
                    createdTapID = kAudioObjectUnknown;
                }
            }
#endif
            captureDeviceID = kAudioObjectUnknown;
        };

        // Case 1: Explicit CoreAudio Input Device ("input:<uid>") OR macOS < 14.2 fallback
        const bool isInputMode = reqId.startsWith ("input:") || ! supportsProcessTapRuntime();
        if (isInputMode)
        {
            if (reqId.startsWith ("input:"))
                captureDeviceID = findDeviceByUID (reqId.fromFirstOccurrenceOf ("input:", false, false));

            if (captureDeviceID == kAudioObjectUnknown)
            {
                // Prefer BlackHole / Loopback / Soundflower virtual devices if present on macOS < 14.2
                const auto allDevs = enumerateOutputDevices();
                for (const auto& d : allDevs)
                {
                    if (d.id.startsWith ("input:")
                        && (d.name.containsIgnoreCase ("BlackHole")
                            || d.name.containsIgnoreCase ("Loopback")
                            || d.name.containsIgnoreCase ("Soundflower")))
                    {
                        captureDeviceID = findDeviceByUID (d.id.fromFirstOccurrenceOf ("input:", false, false));
                        break;
                    }
                }
            }

            if (captureDeviceID == kAudioObjectUnknown)
                captureDeviceID = getDefaultDevice (kAudioHardwarePropertyDefaultInputDevice);

            if (captureDeviceID == kAudioObjectUnknown)
            {
                openError = supportsProcessTapRuntime()
                    ? "Selected CoreAudio input device was not found."
                    : "macOS < 14.2 requires BlackHole or a CoreAudio input device.";
            }
            else
            {
                openedName = getDeviceStringProp (captureDeviceID, kAudioObjectPropertyName);
                if (openedName.isEmpty()) openedName = "CoreAudio Input";
                openedRate = getDeviceSampleRate (captureDeviceID);
                openedChannels = juce::jmax (1, getDeviceChannelCount (captureDeviceID, kAudioDevicePropertyScopeInput));
            }
        }
#if SUNLO_HAS_PROCESS_TAP_SDK
        else if (@available (macOS 14.2, *))
        {
            @autoreleasepool
            {
                CATapDescription* tapDesc = nil;
                if (reqId.startsWith ("app:"))
                {
                    const pid_t targetPid = (pid_t) reqId.fromFirstOccurrenceOf ("app:", false, false).getLargeIntValue();
                    const AudioObjectID targetObj = (targetPid > 0) ? translatePidToProcessObject (targetPid) : kAudioObjectUnknown;
                    if (targetObj == kAudioObjectUnknown)
                    {
                        openError = "Selected app is no longer running audio.";
                    }
                    else
                    {
                        tapDesc = [[CATapDescription alloc] initStereoMixdownOfProcesses:@[ @(targetObj) ]];
                        NSRunningApplication* app = [NSRunningApplication runningApplicationWithProcessIdentifier:targetPid];
                        openedName = (app != nil && app.localizedName != nil)
                            ? juce::String::fromUTF8 ([app.localizedName UTF8String])
                            : juce::String ("Selected App");
                    }
                }
                else
                {
                    const AudioObjectID selfObj = translatePidToProcessObject (getpid());
                    NSArray<NSNumber*>* excluded = (selfObj != kAudioObjectUnknown) ? @[ @(selfObj) ] : @[];
                    tapDesc = [[CATapDescription alloc] initStereoGlobalTapButExcludeProcesses:excluded];
                    openedName = "System Output (All Apps)";
                }

                if (tapDesc != nil && openError.isEmpty())
                {
                    NSUUID* tapUUID = [NSUUID UUID];
                    [tapDesc setUUID:tapUUID];
                    [tapDesc setName:@"SUN LO System Audio Tap"];
                    [tapDesc setMuteBehavior:CATapUnmuted];
                    [tapDesc setPrivate:YES];

                    OSStatus tapStatus = AudioHardwareCreateProcessTap (tapDesc, &createdTapID);
                    if (tapStatus != noErr || createdTapID == kAudioObjectUnknown)
                    {
                        openError = "System Audio Tap failed (OSStatus " + juce::String ((int) tapStatus)
                                  + "). Check System Settings > Privacy & Security > Screen & System Audio Recording.";
                    }
                    else
                    {
                        NSString* aggUID = [NSString stringWithFormat:@"com.sunlo.tap-aggregate.%@", [NSUUID UUID].UUIDString];
                        NSDictionary* tapEntry = @{
                            @kAudioSubTapUIDKey: tapUUID.UUIDString,
                            @kAudioSubTapDriftCompensationKey: @YES
                        };
                        NSDictionary* aggDesc = @{
                            @kAudioAggregateDeviceUIDKey: aggUID,
                            @kAudioAggregateDeviceNameKey: @"SUN LO Tap Aggregate",
                            @kAudioAggregateDeviceIsPrivateKey: @YES,
                            @kAudioAggregateDeviceSubDeviceListKey: @[],
                            @kAudioAggregateDeviceTapListKey: @[ tapEntry ],
                            @kAudioAggregateDeviceTapAutoStartKey: @YES
                        };

                        OSStatus aggStatus = AudioHardwareCreateAggregateDevice ((__bridge CFDictionaryRef) aggDesc, &createdAggregateID);
                        if (aggStatus != noErr || createdAggregateID == kAudioObjectUnknown)
                        {
                            openError = "Failed to create CoreAudio tap aggregate device (OSStatus " + juce::String ((int) aggStatus) + ").";
                        }
                        else
                        {
                            captureDeviceID = createdAggregateID;
                            openedRate = getDeviceSampleRate (captureDeviceID);
                            openedChannels = 2;

                            // Prefer tap stream format sample rate when available
                            AudioObjectPropertyAddress fmtAddr = {
                                kAudioTapPropertyFormat,
                                kAudioObjectPropertyScopeGlobal,
                                kAudioObjectPropertyElementMain
                            };
                            AudioStreamBasicDescription asbd {};
                            UInt32 fmtSize = sizeof (asbd);
                            if (AudioObjectGetPropertyData (createdTapID, &fmtAddr, 0, nullptr, &fmtSize, &asbd) == noErr
                                && asbd.mSampleRate > 1000.0)
                            {
                                openedRate = (double) asbd.mSampleRate;
                            }
                        }
                    }
                }
            }
        }
#endif

        if (captureDeviceID != kAudioObjectUnknown && openError.isEmpty())
        {
            gCaptureCtx.callback = cb;
            gCaptureCtx.sampleRate.store (openedRate, std::memory_order_relaxed);
            gCaptureCtx.channels.store (openedChannels, std::memory_order_relaxed);
            gCaptureCtx.active.store (true, std::memory_order_release);

            OSStatus ioErr = AudioDeviceCreateIOProcID (captureDeviceID, macCoreAudioIOProc, &gCaptureCtx, &ioProcID);
            if (ioErr != noErr || ioProcID == nullptr)
            {
                openError = "AudioDeviceCreateIOProcID failed (OSStatus " + juce::String ((int) ioErr) + ").";
            }
            else
            {
                OSStatus startErr = AudioDeviceStart (captureDeviceID, ioProcID);
                if (startErr != noErr)
                {
                    openError = "AudioDeviceStart failed (OSStatus " + juce::String ((int) startErr) + ").";
                }
            }
        }

        if (openError.isNotEmpty())
        {
            cleanup();
            {
                const juce::ScopedLock sl (stateLock);
                status.capturing = false;
                status.lastError = openError;
                if (openedName.isNotEmpty())
                    status.activeDeviceName = openedName;
            }

            // Wait before retry or device change
            for (int i = 0; i < 15 && ! threadShouldExit(); ++i)
            {
                if (deviceGeneration.load (std::memory_order_acquire) != currentGen)
                    break;
                juce::Thread::sleep (100);
            }
            continue;
        }

        {
            const juce::ScopedLock sl (stateLock);
            status.activeDeviceId = reqId;
            status.activeDeviceName = openedName;
            status.activeSampleRate = juce::roundToInt (openedRate);
            status.activeChannels = openedChannels;
            status.capturing = true;
            status.lastError.clear();
        }

        while (! threadShouldExit() && deviceGeneration.load (std::memory_order_acquire) == currentGen)
        {
            // Keep nominal sample rate fresh if macOS switches audio clock
            const double liveSr = getDeviceSampleRate (captureDeviceID);
            if (liveSr > 1000.0 && std::abs (liveSr - gCaptureCtx.sampleRate.load (std::memory_order_relaxed)) > 1.0)
            {
                gCaptureCtx.sampleRate.store (liveSr, std::memory_order_relaxed);
                const juce::ScopedLock sl (stateLock);
                status.activeSampleRate = juce::roundToInt (liveSr);
            }
            juce::Thread::sleep (250);
        }

        cleanup();
    }

    const juce::ScopedLock sl (stateLock);
    status.capturing = false;
}

#endif // JUCE_MAC
