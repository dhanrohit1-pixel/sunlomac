#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "ServerLauncher.h"
#include <cmath>

MasterStreamerAudioProcessor::MasterStreamerAudioProcessor()
#if JUCE_WINDOWS || JUCE_MAC
    : AudioProcessor (juce::JUCEApplicationBase::isStandaloneApp()
                          ? BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true)
                          : BusesProperties()
                                .withInput  ("Input",  juce::AudioChannelSet::stereo(), true)
                                .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
#else
    : AudioProcessor (BusesProperties()
                          .withInput  ("Input",  juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
#endif
      audioFifo(65536),
      networkThread(audioFifo)
{
    // Generate a brand-new, unique cryptographic session ID for this instance
    currentSessionId = "sl_" + juce::Uuid().toString().toLowerCase().removeCharacters("-").substring(0, 8);

    ensurePreallocatedBuffers(2048);
    inputGainSmoothed.reset(currentSampleRate, 0.02);
    faderSendSmoothed.reset(currentSampleRate, 0.02);
    inputGainSmoothed.setCurrentAndTargetValue(1.0f);
    faderSendSmoothed.setCurrentAndTargetValue(1.0f);

    // Defer socket/server startup in DAW plugin mode so host plugin scanners (Ableton, auval, vst3_helper)
    // can inspect & destroy instances instantly without spawning background servers or blocking.
    if (isStandaloneApp())
    {
        ensureStreamingStarted();
#if JUCE_WINDOWS || JUCE_MAC
#if JUCE_MAC
        const juce::String srcTag ("MACOS AUDIO // ");
#else
        const juce::String srcTag ("WINDOWS AUDIO // ");
#endif
        setDawTrackName(srcTag + wasapiLoopback.getStatus().activeDeviceName);
        standaloneCaptureStarted = true;
        wasapiLoopback.startCapture(selectedWindowsOutputId,
            [this](const float* l, const float* r, int n, double sr)
            {
                processStandaloneLoopbackBlock(l, r, n, sr);
            });
        // UI/Message thread timer for periodic server/loopback status telemetry (2000 ms)
        startTimer(2000);
#endif
    }
}

void MasterStreamerAudioProcessor::ensureStreamingStarted()
{
    if (!streamingBootstrapped.exchange(true, std::memory_order_acq_rel))
    {
        // Only reuse cached public_tunnel_url.txt if the local server is already live on port 3000
        if (publicStreamUrl.isEmpty() && SunLoServerLauncher::isPortOpen("127.0.0.1", 3000, 60))
        {
            juce::File tunnelFile = juce::File::getSpecialLocation(juce::File::currentExecutableFile)
                                       .getParentDirectory().getChildFile("public_tunnel_url.txt");
#if JUCE_WINDOWS
            if (!tunnelFile.existsAsFile())
                tunnelFile = juce::File("C:\\Program Files\\Common Files\\VST3\\public_tunnel_url.txt");
            if (!tunnelFile.existsAsFile())
                tunnelFile = juce::File("C:\\Users\\Rohit Dhanorkar\\.gemini\\antigravity\\scratch\\master-streamer\\public_tunnel_url.txt");
#else
            if (!tunnelFile.existsAsFile())
                tunnelFile = juce::File::getSpecialLocation(juce::File::currentExecutableFile)
                                 .getParentDirectory().getParentDirectory().getChildFile("Resources/public_tunnel_url.txt");
            if (!tunnelFile.existsAsFile())
                tunnelFile = juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory)
                                 .getChildFile("Application Support/SUN LO/public_tunnel_url.txt");
#endif

            if (tunnelFile.existsAsFile())
            {
                juce::String url = tunnelFile.loadFileAsString().trim();
                if (url.isNotEmpty() && url.startsWithIgnoreCase("http"))
                    publicStreamUrl = url;
            }
        }
    }

    if (!networkThread.isStreamingRequested())
        networkThread.startStreaming(savedHost, savedPort, currentSessionId);
}

MasterStreamerAudioProcessor::~MasterStreamerAudioProcessor()
{
    stopTimer();
    wasapiLoopback.stopCapture();

    // Expire this session synchronously on NetworkThread before joining (zero detached threads on dlclose)
    if (currentSessionId.isNotEmpty() && networkThread.hasStarted())
        networkThread.expireAndStop(currentSessionId);
}

juce::String MasterStreamerAudioProcessor::getShareableStreamUrl() const
{
    juce::String base = publicStreamUrl.trim();
    if (base.isEmpty())
        base = "http://127.0.0.1:3000";
    base = base.trimCharactersAtEnd("/");
    return base + "/receiver.html?session=" + currentSessionId;
}

const juce::String MasterStreamerAudioProcessor::getName() const
{
    return "SUN LO";
}

bool MasterStreamerAudioProcessor::acceptsMidi() const
{
    return false;
}

bool MasterStreamerAudioProcessor::producesMidi() const
{
    return false;
}

bool MasterStreamerAudioProcessor::isMidiEffect() const
{
    return false;
}

double MasterStreamerAudioProcessor::getTailLengthSeconds() const
{
    return 0.0;
}

int MasterStreamerAudioProcessor::getNumPrograms()
{
    return 1;
}

int MasterStreamerAudioProcessor::getCurrentProgram()
{
    return 0;
}

void MasterStreamerAudioProcessor::setCurrentProgram(int)
{
}

const juce::String MasterStreamerAudioProcessor::getProgramName(int)
{
    return {};
}

void MasterStreamerAudioProcessor::changeProgramName(int, const juce::String&)
{
}

void MasterStreamerAudioProcessor::ensurePreallocatedBuffers(int minSamples)
{
    const int allocSamples = (std::max)(65536, minSamples * 8);
    if (preallocatedTransmitBuffer.getNumSamples() < allocSamples)
        preallocatedTransmitBuffer.setSize(2, allocSamples, false, false, true);
    if (preallocatedResampledBuffer.getNumSamples() < allocSamples)
        preallocatedResampledBuffer.setSize(2, allocSamples, false, false, true);
    if (preallocatedResampleInput.getNumSamples() < allocSamples)
    {
        preallocatedResampleInput.setSize(2, allocSamples, false, false, true);
        preallocatedResampleInput.clear();
    }
    if (preallocatedStandaloneInput.getNumSamples() < allocSamples)
        preallocatedStandaloneInput.setSize(2, allocSamples, false, false, true);
}

void MasterStreamerAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock)
{
    ensurePreallocatedBuffers(samplesPerBlock);

#if JUCE_WINDOWS || JUCE_MAC
    if (isStandaloneApp())
    {
        ensureStreamingStarted();
        if (!standaloneCaptureStarted)
        {
            standaloneCaptureStarted = true;
            wasapiLoopback.startCapture(getSelectedWindowsOutputId(),
                [this](const float* l, const float* r, int n, double sr)
                {
                    processStandaloneLoopbackBlock(l, r, n, sr);
                });
        }
        return;
    }
#endif

    currentSampleRate = (sampleRate > 1000.0) ? sampleRate : 48000.0;
    resamplingSpeedRatio = currentSampleRate / 48000.0;
    resamplerL.reset();
    resamplerR.reset();
    bufferedResampleFrames = 0;

    inputGainSmoothed.reset(currentSampleRate, 0.02);
    faderSendSmoothed.reset(currentSampleRate, 0.02);

    const float targetInputGain = juce::Decibels::decibelsToGain(inputGainDb.load(std::memory_order_relaxed) + fineTrimDb.load(std::memory_order_relaxed));
    inputGainSmoothed.setCurrentAndTargetValue(targetInputGain);

    const float padOffsetDb = padActive.load(std::memory_order_relaxed) ? -20.0f : 0.0f;
    const float rawFaderDb = faderSendDb.load(std::memory_order_relaxed);
    const float targetFaderGain = (rawFaderDb <= -95.0f) ? 0.0f : juce::Decibels::decibelsToGain(rawFaderDb + padOffsetDb);
    faderSendSmoothed.setCurrentAndTargetValue(targetFaderGain);

    ensureStreamingStarted();
    audioFifo.reset();
}

void MasterStreamerAudioProcessor::releaseResources()
{
    if (isStandaloneApp())
        return;

    bufferedResampleFrames = 0;
    audioFifo.reset();
}

bool MasterStreamerAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const
{
#if JUCE_WINDOWS || JUCE_MAC
    if (isStandaloneApp() || juce::JUCEApplicationBase::isStandaloneApp())
    {
        return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo()
            && (layouts.getMainInputChannelSet().isDisabled()
                || layouts.getMainInputChannelSet() == juce::AudioChannelSet::stereo());
    }
#endif

    if (layouts.getMainOutputChannelSet() != juce::AudioChannelSet::mono()
     && layouts.getMainOutputChannelSet() != juce::AudioChannelSet::stereo())
        return false;

    if (layouts.getMainOutputChannelSet() != layouts.getMainInputChannelSet())
        return false;

    return true;
}

juce::String MasterStreamerAudioProcessor::getDawTrackName()
{
    const juce::ScopedLock sl(dawInfoLock);
    return currentTrackName;
}

void MasterStreamerAudioProcessor::setDawTrackName(const juce::String& name)
{
    const juce::ScopedLock sl(dawInfoLock);
    currentTrackName = name;
}

void MasterStreamerAudioProcessor::updateTrackProperties(const TrackProperties& properties)
{
    if (properties.name.isNotEmpty())
    {
        const juce::ScopedLock sl(dawInfoLock);
        currentTrackName = properties.name;
        parseKeyFromTrackName(properties.name);
    }
}

static const char* const kMusicalKeyNames[24] = {
    "C MAJ",  "C MIN",
    "C# MAJ", "C# MIN",
    "D MAJ",  "D MIN",
    "D# MAJ", "D# MIN",
    "E MAJ",  "E MIN",
    "F MAJ",  "F MIN",
    "F# MAJ", "F# MIN",
    "G MAJ",  "G MIN",
    "G# MAJ", "G# MIN",
    "A MAJ",  "A MIN",
    "A# MAJ", "A# MIN",
    "B MAJ",  "B MIN"
};

juce::String MasterStreamerAudioProcessor::getMusicalKey() const
{
    const int idx = detectedKeyIndex.load(std::memory_order_relaxed);
    if (idx >= 0 && idx < 24)
        return kMusicalKeyNames[idx];
    return "NO INPUT";
}

void MasterStreamerAudioProcessor::setMusicalKey(const juce::String& key)
{
    if (key.equalsIgnoreCase("NO INPUT") || key.equalsIgnoreCase("DETECTING...") || key.equalsIgnoreCase("---") || key.isEmpty())
    {
        detectedKeyIndex.store(-1, std::memory_order_relaxed);
        return;
    }
    for (int i = 0; i < 24; ++i)
    {
        if (key.equalsIgnoreCase(kMusicalKeyNames[i]))
        {
            detectedKeyIndex.store(i, std::memory_order_relaxed);
            return;
        }
    }
}

void MasterStreamerAudioProcessor::setBroadcastFrequency(float freq)
{
    broadcastFrequency.store(freq, std::memory_order_relaxed);
    syncTelemetryToServer();
}

void MasterStreamerAudioProcessor::setTuningFrequency(float freq)
{
    tuningFrequency.store(freq, std::memory_order_relaxed);
}

void MasterStreamerAudioProcessor::setTransmitActive(bool active)
{
    transmitActive.store(active, std::memory_order_relaxed);
    if (active && !networkThread.isStreamingRequested())
        networkThread.startStreaming(savedHost, savedPort);
}

void MasterStreamerAudioProcessor::setSavedSettings(const juce::String& host, int port)
{
    savedHost = host;
    savedPort = port;
    if (networkThread.isStreamingRequested())
        networkThread.startStreaming(savedHost, savedPort, currentSessionId);
}

void MasterStreamerAudioProcessor::syncTelemetryToServer()
{
    const float freq = broadcastFrequency.load(std::memory_order_relaxed);
    const juce::String sess = currentSessionId;
    juce::Thread::launch([freq, sess]()
    {
        juce::URL url("http://127.0.0.1:3000/api/tune");
        url = url.withParameter("freq", juce::String(freq, 1));
        if (sess.isNotEmpty())
            url = url.withParameter("session", sess);
        url.readEntireTextStream(false);
    });
}

juce::Array<WasapiOutputDevice> MasterStreamerAudioProcessor::getAvailableWindowsOutputs() const
{
    return WasapiLoopbackCapture::enumerateOutputDevices();
}

juce::String MasterStreamerAudioProcessor::getSelectedWindowsOutputId() const
{
    const juce::ScopedLock sl(dawInfoLock);
    return selectedWindowsOutputId;
}

WasapiCaptureStatus MasterStreamerAudioProcessor::getWindowsCaptureStatus() const
{
    return wasapiLoopback.getStatus();
}

void MasterStreamerAudioProcessor::selectWindowsOutput(const juce::String& deviceId)
{
    const juce::String cleanId = deviceId.isEmpty() ? juce::String("__default__") : deviceId;
    {
        const juce::ScopedLock sl(dawInfoLock);
        selectedWindowsOutputId = cleanId;
    }

    if (isStandaloneApp())
    {
        wasapiLoopback.selectDevice(cleanId);
        const auto st = wasapiLoopback.getStatus();
        if (st.activeDeviceName.isNotEmpty())
#if JUCE_MAC
            setDawTrackName("MACOS AUDIO // " + st.activeDeviceName);
#else
            setDawTrackName("WINDOWS AUDIO // " + st.activeDeviceName);
#endif
    }
}

void MasterStreamerAudioProcessor::timerCallback()
{
#if JUCE_WINDOWS || JUCE_MAC
    if (isStandaloneApp())
    {
        const auto st = wasapiLoopback.getStatus();
        if (st.activeDeviceName.isNotEmpty())
#if JUCE_MAC
            setDawTrackName("MACOS AUDIO // " + st.activeDeviceName);
#else
            setDawTrackName("WINDOWS AUDIO // " + st.activeDeviceName);
#endif
    }
#endif
}

void MasterStreamerAudioProcessor::parseKeyFromTrackName(const juce::String& trackName)
{
    if (trackName.isEmpty() || trackName.equalsIgnoreCase("MASTER BUS // MIXDOWN"))
        return;

    static const struct KeyToken {
        const char* token;
        int keyIndex;
    } sTokens[] = {
        { "c# maj", 2 }, { "c# min", 3 }, { "c#m", 3 }, { "db maj", 2 }, { "db min", 3 },
        { "d# maj", 6 }, { "d# min", 7 }, { "d#m", 7 }, { "eb maj", 6 }, { "eb min", 7 },
        { "f# maj", 12 }, { "f# min", 13 }, { "f#m", 13 }, { "gb maj", 12 }, { "gb min", 13 },
        { "g# maj", 16 }, { "g# min", 17 }, { "g#m", 17 }, { "ab maj", 16 }, { "ab min", 17 },
        { "a# maj", 20 }, { "a# min", 21 }, { "a#m", 21 }, { "bb maj", 20 }, { "bb min", 21 },
        { "c major", 0 }, { "c minor", 1 }, { "c maj", 0 }, { "c min", 1 }, { "cm", 1 },
        { "d major", 4 }, { "d minor", 5 }, { "d maj", 4 }, { "d min", 5 }, { "dm", 5 },
        { "e major", 8 }, { "e minor", 9 }, { "e maj", 8 }, { "e min", 9 }, { "em", 9 },
        { "f major", 10 }, { "f minor", 11 }, { "f maj", 10 }, { "f min", 11 }, { "fm", 11 },
        { "g major", 14 }, { "g minor", 15 }, { "g maj", 14 }, { "g min", 15 }, { "gm", 15 },
        { "a major", 18 }, { "a minor", 19 }, { "a maj", 18 }, { "a min", 19 }, { "am", 19 },
        { "b major", 22 }, { "b minor", 23 }, { "b maj", 22 }, { "b min", 23 }, { "bm", 23 }
    };

    const juce::String lower = trackName.toLowerCase();
    for (const auto& item : sTokens)
    {
        if (lower.containsWholeWord(item.token)
            || lower.contains(juce::String("[") + item.token)
            || lower.contains(juce::String("(") + item.token)
            || lower.contains(juce::String("-") + item.token)
            || lower.contains(juce::String("_") + item.token))
        {
            detectedKeyIndex.store(item.keyIndex, std::memory_order_relaxed);
            return;
        }
    }
}

void MasterStreamerAudioProcessor::processMidiAndDawKey(const juce::MidiBuffer& midiMessages)
{
    for (const auto metadata : midiMessages)
    {
        const auto msg = metadata.getMessage();

        // 1. Host Chord / Scale SysEx (Injected by VST3 Wrapper for Studio One Song Key / FL Studio)
        // Format: 0xF0 0x7D 'K' 'E' 'Y' <root 0..11> <isMinor 0/1> 0xF7
        if (msg.isSysEx())
        {
            const auto* data = msg.getSysExData();
            const int size = msg.getSysExDataSize();
            if (size >= 6 && data[0] == 0x7D && data[1] == 'K' && data[2] == 'E' && data[3] == 'Y')
            {
                const int root = data[4] % 12;
                const bool isMinor = data[5] != 0;
                detectedKeyIndex.store(root * 2 + (isMinor ? 1 : 0), std::memory_order_relaxed);
            }
        }
        // 2. Standard MIDI Key Signature Meta-Event (0xFF 0x59 0x02 <sf> <mi>)
        else if (msg.isMetaEvent())
        {
            const auto* raw = msg.getRawData();
            const int len = msg.getRawDataSize();
            if (len >= 5 && raw[0] == 0xFF && raw[1] == 0x59)
            {
                const int8_t sf = static_cast<int8_t>(raw[3]); // -7 to +7
                const uint8_t mi = raw[4]; // 0 = Major, 1 = Minor
                static const int sfToMajorRoot[15] = { 11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6, 1 };
                static const int sfToMinorRoot[15] = { 8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10 };
                const int sfIdx = juce::jlimit(0, 14, sf + 7);
                const int root = (mi == 1) ? sfToMinorRoot[sfIdx] : sfToMajorRoot[sfIdx];
                detectedKeyIndex.store(root * 2 + (mi == 1 ? 1 : 0), std::memory_order_relaxed);
            }
        }
    }
}

void MasterStreamerAudioProcessor::updatePlayHeadInfo(int blockSamples)
{
    if (auto* playHead = getPlayHead())
    {
        if (auto pos = playHead->getPosition())
        {
            // 1. Direct BPM from host if available
            bool bpmUpdated = false;
            if (auto bpm = pos->getBpm())
            {
                const double val = *bpm;
                if (val >= 20.0 && val <= 400.0)
                {
                    currentBpm.store(static_cast<float>(val), std::memory_order_relaxed);
                    bpmUpdated = true;
                }
            }

            // 2. Continuous PPQ-based BPM extraction (fallback using actual DAW blockSamples!)
            const double sr = currentSampleRate > 8000.0 ? currentSampleRate : (getSampleRate() > 8000.0 ? getSampleRate() : 48000.0);
            if (auto ppq = pos->getPpqPosition())
            {
                const double currentPpq = *ppq;
                if (pos->getIsPlaying())
                {
                    if (lastPpqPosition >= 0.0 && currentPpq > lastPpqPosition)
                    {
                        const double dPpq = currentPpq - lastPpqPosition;
                        const double safeBlock = (blockSamples > 0) ? static_cast<double>(blockSamples) : 512.0;
                        const double dt = safeBlock / sr;
                        if (dPpq > 0.0 && dPpq < 2.0)
                        {
                            accumulatedPpqDelta += dPpq;
                            accumulatedTimeDeltaSec += dt;
                            if (accumulatedTimeDeltaSec >= 0.25)
                            {
                                const double calcBpm = (accumulatedPpqDelta / accumulatedTimeDeltaSec) * 60.0;
                                if (!bpmUpdated && calcBpm >= 20.0 && calcBpm <= 400.0)
                                    currentBpm.store(static_cast<float>(calcBpm), std::memory_order_relaxed);
                                accumulatedPpqDelta = 0.0;
                                accumulatedTimeDeltaSec = 0.0;
                            }
                        }
                    }
                    lastPpqPosition = currentPpq;
                }
                else
                {
                    lastPpqPosition = currentPpq;
                    accumulatedPpqDelta = 0.0;
                    accumulatedTimeDeltaSec = 0.0;
                }
            }

            // 3. Time Signature
            if (auto sig = pos->getTimeSignature())
            {
                if (sig->numerator > 0 && sig->denominator > 0)
                {
                    timeSigNumerator.store(sig->numerator, std::memory_order_relaxed);
                    timeSigDenominator.store(sig->denominator, std::memory_order_relaxed);
                }
            }

            // 4. Transport State
            isHostPlaying.store(pos->getIsPlaying(), std::memory_order_relaxed);

            // 5. Monotonic Timeline Timecode (MM:SS)
            // Prioritize host timeline clock (getTimeInSeconds -> getTimeInSamples -> PPQ fallback)
            double resolvedSec = -1.0;
            bool hasClock = false;

            if (auto timeSec = pos->getTimeInSeconds())
            {
                hasClock = true;
                resolvedSec = (*timeSec > 0.0) ? *timeSec : 0.0;
            }

            if (resolvedSec <= 0.0)
            {
                if (auto timeSamples = pos->getTimeInSamples())
                {
                    hasClock = true;
                    const double secFromSamples = (*timeSamples > 0 && sr > 0.0)
                        ? (static_cast<double>(*timeSamples) / sr)
                        : 0.0;
                    if (secFromSamples > resolvedSec)
                        resolvedSec = secFromSamples;
                }
            }

            if (resolvedSec <= 0.0)
            {
                const float b = currentBpm.load(std::memory_order_relaxed);
                if (auto ppq = pos->getPpqPosition())
                {
                    if (*ppq > 0.0 && b > 20.0f)
                    {
                        hasClock = true;
                        resolvedSec = (*ppq) * (60.0 / static_cast<double>(b));
                    }
                }
            }

            if (hasClock)
            {
                if (resolvedSec < 0.0) resolvedSec = 0.0;
                currentTimeSec.store(static_cast<float>(resolvedSec), std::memory_order_relaxed);
            }
        }
    }
}

void MasterStreamerAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

#if JUCE_WINDOWS || JUCE_MAC
    // In Standalone mode, audio comes from native system loopback (WASAPI on Windows / CoreAudio Tap on macOS).
    // Silence the standalone playback output buffer immediately so there is ZERO speaker feedback loop.
    if (isStandaloneApp())
    {
        buffer.clear();
        return;
    }
#endif

    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();

    if (numSamples == 0 || numChannels == 0)
        return;

    // 1. Live DAW Session Telemetry extraction via AudioPlayHead (actual block size passed)
    updatePlayHeadInfo(numSamples);

    // 2. Direct DAW Song Key & Host Chord Extraction (Never guess from audio!)
    processMidiAndDawKey(midiMessages);

    float* left = buffer.getWritePointer(0);
    float* right = (numChannels > 1) ? buffer.getWritePointer(1) : left;
    processStereoPipeline(left, right, numChannels > 1, numSamples);

#if !(JUCE_WINDOWS || JUCE_MAC)
    if (isStandaloneApp())
        buffer.clear();
#endif
}

void MasterStreamerAudioProcessor::processStandaloneLoopbackBlock(const float* leftIn,
                                                                  const float* rightIn,
                                                                  int numSamples,
                                                                  double inputSampleRate)
{
    juce::ScopedNoDenormals noDenormals;
    if (numSamples <= 0 || leftIn == nullptr || rightIn == nullptr)
        return;

    const double validRate = (inputSampleRate > 1000.0) ? inputSampleRate : 48000.0;
    if (std::abs(validRate - currentSampleRate) > 1.0)
    {
        currentSampleRate = validRate;
        resamplingSpeedRatio = currentSampleRate / 48000.0;
        resamplerL.reset();
        resamplerR.reset();
        bufferedResampleFrames = 0;

        const float gIn = inputGainSmoothed.getTargetValue();
        const float gOut = faderSendSmoothed.getTargetValue();
        inputGainSmoothed.reset(currentSampleRate, 0.02);
        faderSendSmoothed.reset(currentSampleRate, 0.02);
        inputGainSmoothed.setCurrentAndTargetValue(gIn);
        faderSendSmoothed.setCurrentAndTargetValue(gOut);
    }

    float rawPeak = 0.0f;
    int offset = 0;
    const int maxChunk = preallocatedStandaloneInput.getNumSamples();
    while (offset < numSamples)
    {
        const int chunk = (std::min)(numSamples - offset, maxChunk);
        float* bufL = preallocatedStandaloneInput.getWritePointer(0);
        float* bufR = preallocatedStandaloneInput.getWritePointer(1);
        std::memcpy(bufL, leftIn + offset, static_cast<size_t>(chunk) * sizeof(float));
        std::memcpy(bufR, rightIn + offset, static_cast<size_t>(chunk) * sizeof(float));

        for (int i = 0; i < chunk; ++i)
            rawPeak = (std::max)(rawPeak, (std::max)(std::abs(bufL[i]), std::abs(bufR[i])));

        processStereoPipeline(bufL, bufR, true, chunk);
        offset += chunk;
    }

    if (rawPeak > 0.0002f)
    {
        isHostPlaying.store(true, std::memory_order_relaxed);
        const double cur = standaloneClockSec.load(std::memory_order_relaxed)
                         + (static_cast<double>(numSamples) / validRate);
        standaloneClockSec.store(cur, std::memory_order_relaxed);
        currentTimeSec.store(static_cast<float>(cur), std::memory_order_relaxed);
        lastStandaloneAudioMs.store(juce::Time::getMillisecondCounterHiRes(), std::memory_order_relaxed);
    }
    else
    {
        const double lastMs = lastStandaloneAudioMs.load(std::memory_order_relaxed);
        if (juce::Time::getMillisecondCounterHiRes() - lastMs > 400.0)
            isHostPlaying.store(false, std::memory_order_relaxed);
    }
}

void MasterStreamerAudioProcessor::processStereoPipeline(float* left, float* right, bool isStereo, int numSamples)
{
    if (numSamples <= 0 || left == nullptr)
        return;

    if (!isStereo || right == nullptr)
        right = left;

    // 1. Preamp Broadcast Gain & Fine Input Trim with 20ms anti-pop de-zippering
    const float totalGainDb = inputGainDb.load(std::memory_order_relaxed)
                            + fineTrimDb.load(std::memory_order_relaxed);
    const float targetLinearGain = juce::Decibels::decibelsToGain(totalGainDb);
    inputGainSmoothed.setTargetValue(targetLinearGain);

    if (inputGainSmoothed.isSmoothing())
    {
        for (int i = 0; i < numSamples; ++i)
        {
            const float g = inputGainSmoothed.getNextValue();
            left[i] *= g;
            if (isStereo)
                right[i] *= g;
        }
    }
    else
    {
        const float g = inputGainSmoothed.getCurrentValue();
        if (std::abs(g - 1.0f) > 0.0001f)
        {
            juce::FloatVectorOperations::multiply(left, g, numSamples);
            if (isStereo)
                juce::FloatVectorOperations::multiply(right, g, numSamples);
        }
    }

    // 2. Channel Swap (Swap L and R channels)
    if (swapChannelsActive.load(std::memory_order_relaxed) && isStereo)
    {
        for (int i = 0; i < numSamples; ++i)
            std::swap(left[i], right[i]);
    }

    // 3. Phase Invert
    if (phaseInvert.load(std::memory_order_relaxed) && isStereo)
    {
        for (int i = 0; i < numSamples; ++i)
            right[i] = -right[i];
    }

    // 4. CHECK IN MONO (Sums channels directly for instant phase verification)
    if (monoCheckActive.load(std::memory_order_relaxed) && isStereo)
    {
        for (int i = 0; i < numSamples; ++i)
        {
            const float monoSum = (left[i] + right[i]) * 0.5f;
            left[i] = monoSum;
            right[i] = monoSum;
        }
    }

    // 5. Channel Mutes
    if (muteLeft.load(std::memory_order_relaxed))
        juce::FloatVectorOperations::clear(left, numSamples);
    if (muteRight.load(std::memory_order_relaxed) && isStereo)
        juce::FloatVectorOperations::clear(right, numSamples);

    // 6. Analog Peak VU Meter Ballistics
    float maxL = 0.0f;
    float maxR = 0.0f;
    for (int i = 0; i < numSamples; ++i)
    {
        maxL = std::max(maxL, std::abs(left[i]));
        if (isStereo)
            maxR = std::max(maxR, std::abs(right[i]));
    }
    if (!isStereo)
        maxR = maxL;
    leftPeak.store(maxL, std::memory_order_relaxed);
    rightPeak.store(maxR, std::memory_order_relaxed);

    // 7. Transmit to network FIFO with sample-rate normalization (STRICTLY REAL-TIME SAFE: ZERO HEAP ALLOCATIONS)
    if (transmitActive.load(std::memory_order_relaxed) && networkThread.isStreamingRequested())
    {
        const float rawFaderDb = faderSendDb.load(std::memory_order_relaxed);
        const float padOffsetDb = padActive.load(std::memory_order_relaxed) ? -20.0f : 0.0f;
        const float targetFaderGain = (rawFaderDb <= -95.0f) ? 0.0f : juce::Decibels::decibelsToGain(rawFaderDb + padOffsetDb);
        faderSendSmoothed.setTargetValue(targetFaderGain);

        const int framesToProcess = (std::min)(numSamples, preallocatedTransmitBuffer.getNumSamples());
        std::memcpy(preallocatedTransmitBuffer.getWritePointer(0), left, static_cast<size_t>(framesToProcess) * sizeof(float));
        std::memcpy(preallocatedTransmitBuffer.getWritePointer(1), isStereo ? right : left, static_cast<size_t>(framesToProcess) * sizeof(float));

        if (faderSendSmoothed.isSmoothing())
        {
            float* tL = preallocatedTransmitBuffer.getWritePointer(0);
            float* tR = preallocatedTransmitBuffer.getWritePointer(1);
            for (int i = 0; i < framesToProcess; ++i)
            {
                const float g = faderSendSmoothed.getNextValue();
                tL[i] *= g;
                tR[i] *= g;
            }
        }
        else
        {
            const float g = faderSendSmoothed.getCurrentValue();
            if (g <= 0.00001f)
            {
                preallocatedTransmitBuffer.clear(0, framesToProcess);
            }
            else if (std::abs(g - 1.0f) > 0.0001f)
            {
                preallocatedTransmitBuffer.applyGain(0, 0, framesToProcess, g);
                preallocatedTransmitBuffer.applyGain(1, 0, framesToProcess, g);
            }
        }

        // Resample to 48000 Hz cleanly across blocks if host sample rate != 48000.0 (Supports 44.1k, 88.2k, 96k, 192k)
        if (std::abs(currentSampleRate - 48000.0) > 1.0)
        {
            const int maxInCap = preallocatedResampleInput.getNumSamples();
            const int copyCount = (std::min)(framesToProcess, maxInCap - bufferedResampleFrames);

            if (copyCount > 0)
            {
                std::memcpy(preallocatedResampleInput.getWritePointer(0) + bufferedResampleFrames,
                            preallocatedTransmitBuffer.getReadPointer(0),
                            static_cast<size_t>(copyCount) * sizeof(float));
                std::memcpy(preallocatedResampleInput.getWritePointer(1) + bufferedResampleFrames,
                            preallocatedTransmitBuffer.getReadPointer(1),
                            static_cast<size_t>(copyCount) * sizeof(float));
                bufferedResampleFrames += copyCount;
            }

            if (bufferedResampleFrames >= 12)
            {
                // Leave an 8-sample safety margin so 4-point LagrangeInterpolator never reads past valid buffered input
                const int usableIn = bufferedResampleFrames - 8;
                const int maxOutFrames = preallocatedResampledBuffer.getNumSamples();
                const int toProduce = (std::min)(maxOutFrames,
                    static_cast<int>(std::floor(static_cast<double>(usableIn) / resamplingSpeedRatio)));

                if (toProduce > 0)
                {
                    float* inL = preallocatedResampleInput.getWritePointer(0);
                    float* inR = preallocatedResampleInput.getWritePointer(1);
                    float* outL = preallocatedResampledBuffer.getWritePointer(0);
                    float* outR = preallocatedResampledBuffer.getWritePointer(1);

                    const int usedL = resamplerL.process(resamplingSpeedRatio, inL, outL, toProduce);
                    const int usedR = resamplerR.process(resamplingSpeedRatio, inR, outR, toProduce);
                    const int used = (std::min)(bufferedResampleFrames, (std::max)(usedL, usedR));

                    audioFifo.write(preallocatedResampledBuffer.getArrayOfReadPointers(), 2, toProduce);

                    const int rem = bufferedResampleFrames - used;
                    if (rem > 0 && used > 0)
                    {
                        std::memmove(inL, inL + used, static_cast<size_t>(rem) * sizeof(float));
                        std::memmove(inR, inR + used, static_cast<size_t>(rem) * sizeof(float));
                    }
                    bufferedResampleFrames = (rem > 0) ? rem : 0;
                }
            }
        }
        else
        {
            audioFifo.write(preallocatedTransmitBuffer.getArrayOfReadPointers(), 2, framesToProcess);
        }
    }
}

void MasterStreamerAudioProcessor::getStateInformation(juce::MemoryBlock& destData)
{
    juce::XmlElement xml("SunLoPluginSettings");
    xml.setAttribute("host", savedHost);
    xml.setAttribute("port", savedPort);
    xml.setAttribute("url", publicStreamUrl);
    xml.setAttribute("freq", broadcastFrequency.load());
    xml.setAttribute("gain", inputGainDb.load());
    xml.setAttribute("trim", fineTrimDb.load());
    xml.setAttribute("send", faderSendDb.load());
    xml.setAttribute("return", faderReturnDb.load());
    xml.setAttribute("lowCut", lowCutFreq.load());
    xml.setAttribute("airTone", airToneDb.load());
    xml.setAttribute("pan", panPos.load());
    xml.setAttribute("bufferMs", jitterBufferMs.load());
    xml.setAttribute("pad", padActive.load());
    xml.setAttribute("lowLag", lowLatencyMode.load());
    xml.setAttribute("mono", monoCheckActive.load());
    xml.setAttribute("swap", swapChannelsActive.load());
    xml.setAttribute("phase", phaseInvert.load());
    xml.setAttribute("muteL", muteLeft.load());
    xml.setAttribute("muteR", muteRight.load());
    xml.setAttribute("key", getMusicalKey());
    xml.setAttribute("track", getDawTrackName());
    if (isStandaloneApp())
        xml.setAttribute("winOutput", getSelectedWindowsOutputId());

    copyXmlToBinary(xml, destData);
}

void MasterStreamerAudioProcessor::setStateInformation(const void* data, int sizeInBytes)
{
    std::unique_ptr<juce::XmlElement> xmlState(getXmlFromBinary(data, sizeInBytes));
    if (xmlState != nullptr && xmlState->hasTagName("SunLoPluginSettings"))
    {
        savedHost = xmlState->getStringAttribute("host", savedHost);
        savedPort = xmlState->getIntAttribute("port", savedPort);
        publicStreamUrl = xmlState->getStringAttribute("url", publicStreamUrl);
        broadcastFrequency.store((float)xmlState->getDoubleAttribute("freq", 98.5), std::memory_order_relaxed);
        inputGainDb.store((float)xmlState->getDoubleAttribute("gain", 0.0), std::memory_order_relaxed);
        fineTrimDb.store((float)xmlState->getDoubleAttribute("trim", 0.0), std::memory_order_relaxed);
        const float sendVal = (float)xmlState->getDoubleAttribute("send", xmlState->getDoubleAttribute("return", 0.0));
        faderSendDb.store(sendVal, std::memory_order_relaxed);
        faderReturnDb.store(sendVal, std::memory_order_relaxed);
        lowCutFreq.store((float)xmlState->getDoubleAttribute("lowCut", 20.0), std::memory_order_relaxed);
        airToneDb.store((float)xmlState->getDoubleAttribute("airTone", 0.0), std::memory_order_relaxed);
        panPos.store((float)xmlState->getDoubleAttribute("pan", 0.0), std::memory_order_relaxed);
        jitterBufferMs.store(xmlState->getIntAttribute("bufferMs", 100), std::memory_order_relaxed);
        padActive.store(xmlState->getBoolAttribute("pad", false), std::memory_order_relaxed);
        lowLatencyMode.store(xmlState->getBoolAttribute("lowLag", true), std::memory_order_relaxed);
        monoCheckActive.store(xmlState->getBoolAttribute("mono", false), std::memory_order_relaxed);
        swapChannelsActive.store(xmlState->getBoolAttribute("swap", false), std::memory_order_relaxed);
        phaseInvert.store(xmlState->getBoolAttribute("phase", false), std::memory_order_relaxed);
        muteLeft.store(xmlState->getBoolAttribute("muteL", false), std::memory_order_relaxed);
        muteRight.store(xmlState->getBoolAttribute("muteR", false), std::memory_order_relaxed);
        if (isStandaloneApp())
        {
            detectedKeyIndex.store(-1, std::memory_order_relaxed);
            const juce::String savedWinOut = xmlState->getStringAttribute("winOutput", "__default__");
            selectWindowsOutput(savedWinOut);
        }
        else
        {
            setMusicalKey(xmlState->getStringAttribute("key", "NO INPUT"));
            setDawTrackName(xmlState->getStringAttribute("track", "MASTER BUS // MIXDOWN"));
        }
    }
}

juce::AudioProcessorEditor* MasterStreamerAudioProcessor::createEditor()
{
    ensureStreamingStarted();
    return new MasterStreamerAudioProcessorEditor(*this);
}

bool MasterStreamerAudioProcessor::hasEditor() const
{
    return true;
}

//==============================================================================
// This creates new instances of the plugin..
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new MasterStreamerAudioProcessor();
}
