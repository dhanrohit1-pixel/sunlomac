#pragma once

#include <juce_core/juce_core.h>
#include <vector>
#include <algorithm>
#include <cstring>
#include <cstdint>

#if defined(__ARM_NEON) || defined(__ARM_NEON__)
#include <arm_neon.h>
#endif

/**
 * Lock-free, real-time safe audio FIFO ring buffer.
 * Accepts float stereo audio from the DAW audio thread (processBlock)
 * and passes clamped, interleaved 16-bit signed PCM (s16le) to the network thread.
 */
class AudioFifo
{
public:
    /**
     * @param numFrames Capacity in stereo audio frames. Must be a power of 2 (e.g. 65536).
     */
    explicit AudioFifo(int numFrames = 65536)
        : fifo(numFrames),
          bufferSizeSamples(static_cast<size_t>(numFrames * 2)),
          ringBuffer(bufferSizeSamples, 0)
    {
    }

    ~AudioFifo() = default;

    // Non-copyable, non-movable
    AudioFifo(const AudioFifo&) = delete;
    AudioFifo& operator=(const AudioFifo&) = delete;

    /**
     * Resets read and write pointers.
     * Safe to call on connect/reconnect.
     */
    void reset() noexcept
    {
        fifo.reset();
    }

    /**
     * Returns the number of stereo frames ready to be read.
     */
    int getNumReady() const noexcept
    {
        return fifo.getNumReady();
    }

    /**
     * Returns the remaining capacity in stereo frames.
     */
    int getFreeSpace() const noexcept
    {
        return fifo.getFreeSpace();
    }

    /**
     * Pushes stereo float audio into the ring buffer as interleaved 16-bit PCM.
     * STRICTLY REAL-TIME SAFE: No allocations, no mutexes, no blocking calls.
     *
     * @param channelData Array of channel pointers from AudioBuffer::getArrayOfReadPointers()
     * @param numChannels Number of input channels (1 = mono duplicated, 2+ = stereo)
     * @param numSamples  Number of samples per channel to write
     */
    void write(const float* const* channelData, int numChannels, int numSamples) noexcept
    {
        if (numSamples <= 0 || channelData == nullptr || numChannels <= 0)
            return;

        int start1 = 0, size1 = 0, start2 = 0, size2 = 0;
        fifo.prepareToWrite(numSamples, start1, size1, start2, size2);

        if (size1 > 0)
            convertAndWrite(channelData, numChannels, 0, start1, size1);

        if (size2 > 0)
            convertAndWrite(channelData, numChannels, size1, start2, size2);

        fifo.finishedWrite(size1 + size2);
    }

    /**
     * Reads interleaved 16-bit PCM samples from the ring buffer into dest.
     * Called by the background network thread.
     *
     * @param dest Buffer to write samples into (must hold at least maxFrames * 2 int16_t)
     * @param maxFrames Maximum number of stereo frames to read
     * @return Actual number of stereo frames read
     */
    int read(int16_t* dest, int maxFrames) noexcept
    {
        if (dest == nullptr || maxFrames <= 0)
            return 0;

        int ready = fifo.getNumReady();
        int toRead = std::min(ready, maxFrames);
        if (toRead <= 0)
            return 0;

        int start1 = 0, size1 = 0, start2 = 0, size2 = 0;
        fifo.prepareToRead(toRead, start1, size1, start2, size2);

        if (size1 > 0)
        {
            const size_t offsetSamples = static_cast<size_t>(start1 * 2);
            const size_t countSamples = static_cast<size_t>(size1 * 2);
            std::memcpy(dest, &ringBuffer[offsetSamples], countSamples * sizeof(int16_t));
        }

        if (size2 > 0)
        {
            const size_t offsetSamples = static_cast<size_t>(start2 * 2);
            const size_t countSamples = static_cast<size_t>(size2 * 2);
            std::memcpy(dest + (size1 * 2), &ringBuffer[offsetSamples], countSamples * sizeof(int16_t));
        }

        fifo.finishedRead(size1 + size2);
        return size1 + size2;
    }

private:
    /**
     * Helper to convert float audio samples to clamped 16-bit signed PCM
     * and store them interleaved (L, R, L, R...) in the ring buffer.
     */
    void convertAndWrite(const float* const* channelData, int numChannels,
                         int sourceSampleOffset, int destFrameStart, int numFrames) noexcept
    {
        const float* left = channelData[0] + sourceSampleOffset;
        const float* right = (numChannels > 1 && channelData[1] != nullptr)
                                 ? (channelData[1] + sourceSampleOffset)
                                 : left;

        int16_t* dest = &ringBuffer[static_cast<size_t>(destFrameStart * 2)];
        int i = 0;

#if defined(__ARM_NEON) || defined(__ARM_NEON__)
        // Apple Silicon M-Series (M1..M5 Pro) NEON SIMD Vector Acceleration
        const float32x4_t vMin = vdupq_n_f32(-1.0f);
        const float32x4_t vMax = vdupq_n_f32(1.0f);
        const float32x4_t vScale = vdupq_n_f32(32767.0f);

        for (; i + 4 <= numFrames; i += 4)
        {
            // Load 4 left and 4 right float samples
            float32x4_t vl = vld1q_f32(left + i);
            float32x4_t vr = vld1q_f32(right + i);

            // Hardware clamp [-1.0f, 1.0f]
            vl = vminq_f32(vmaxq_f32(vl, vMin), vMax);
            vr = vminq_f32(vmaxq_f32(vr, vMin), vMax);

            // Scale to 16-bit range
            vl = vmulq_f32(vl, vScale);
            vr = vmulq_f32(vr, vScale);

            // Convert float to int32 with rounding
            int32x4_t il = vcvtq_s32_f32(vl);
            int32x4_t ir = vcvtq_s32_f32(vr);

            // Saturate and narrow int32 -> int16
            int16x4_t sl = vqmovn_s32(il);
            int16x4_t sr = vqmovn_s32(ir);

            // Interleave stereo (L0, R0, L1, R1, L2, R2, L3, R3) and store directly
            int16x4x2_t stereo = vzip_s16(sl, sr);
            vst1_s16(dest + i * 2, stereo.val[0]);
            vst1_s16(dest + i * 2 + 4, stereo.val[1]);
        }
#endif

        // Remainder or non-NEON loop
        for (; i < numFrames; ++i)
        {
            const float l = (std::max)(-1.0f, (std::min)(1.0f, left[i]));
            const float r = (std::max)(-1.0f, (std::min)(1.0f, right[i]));

            dest[i * 2]     = static_cast<int16_t>(l * 32767.0f);
            dest[i * 2 + 1] = static_cast<int16_t>(r * 32767.0f);
        }
    }

    juce::AbstractFifo fifo;
    const size_t bufferSizeSamples;
    std::vector<int16_t> ringBuffer;
};
