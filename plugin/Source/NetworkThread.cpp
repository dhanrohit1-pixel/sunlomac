#include "NetworkThread.h"

#if JUCE_WINDOWS
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <mmsystem.h>
#include <timeapi.h>
#pragma comment(lib, "winmm.lib")
#elif JUCE_MAC
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <errno.h>
#endif

#include "ServerLauncher.h"

NetworkThread::NetworkThread(AudioFifo& fifoToUse)
    : juce::Thread("SunLo_NetworkThread"),
      fifo(fifoToUse),
      transmitBuffer(static_cast<size_t>(MAX_TRANSMIT_FRAMES * 2), 0)
{
}

NetworkThread::~NetworkThread()
{
    streamingRequested.store(false);
    signalThreadShouldExit();
    notify();
    stopThread(2000);
}

void NetworkThread::startStreaming(const juce::String& host, int port, const juce::String& sessionId)
{
    {
        const juce::ScopedLock sl(configLock);
        targetHost = host.trim().isEmpty() ? "127.0.0.1" : host.trim();
        targetPort = (port > 0 && port <= 65535) ? port : 9000;
        if (sessionId.isNotEmpty())
            currentSessionId = sessionId.trim();
    }

    everStarted.store(true, std::memory_order_relaxed);
    expireRequested.store(false);
    streamingRequested.store(true);
    notify();

    if (!isThreadRunning())
        startThread(juce::Thread::Priority::normal);
}

void NetworkThread::expireAndStop(const juce::String& sessionId)
{
    {
        const juce::ScopedLock sl(configLock);
        pendingExpireSessionId = sessionId.isNotEmpty() ? sessionId.trim() : currentSessionId;
    }
    expireRequested.store(true);
    streamingRequested.store(false);
    signalThreadShouldExit();
    notify();
    stopThread(1500);
}

void NetworkThread::stopStreaming()
{
    streamingRequested.store(false);
    notify();
}

juce::String NetworkThread::getStatusString(ConnectionStatus s)
{
    switch (s)
    {
        case ConnectionStatus::Disconnected: return "STANDBY";
        case ConnectionStatus::Connecting:   return "TUNING...";
        case ConnectionStatus::Live:         return "ON AIR (LIVE)";
        case ConnectionStatus::Error:        return "SIGNAL LOST";
        default:                             return "UNKNOWN";
    }
}

void NetworkThread::flushExpireIfRequested()
{
    if (!expireRequested.exchange(false))
        return;

    juce::String sess;
    {
        const juce::ScopedLock sl(configLock);
        sess = pendingExpireSessionId.isNotEmpty() ? pendingExpireSessionId : currentSessionId;
    }

    bool sentOverTcp = false;
    if (sess.isNotEmpty() && socket.isConnected())
    {
        const juce::String expireMsg = "SUNLO EXPIRE " + sess + "\n";
        const int written = socket.write(expireMsg.toRawUTF8(), expireMsg.getNumBytesAsUTF8());
        sentOverTcp = (written > 0);
        wait(25);
    }

    if (socket.isConnected())
        socket.close();

    // Best-effort quick HTTP expiry inside NetworkThread before stopThread() joins it
    // (never spawn detached threads in plugin destructors, which crash DAW scanners on dlclose).
    if (!sentOverTcp && sess.isNotEmpty() && SunLoServerLauncher::isPortOpen("127.0.0.1", 3000, 30))
    {
        juce::URL expireUrl("http://127.0.0.1:3000/api/session/expire");
        expireUrl = expireUrl.withParameter("session", sess);
        if (auto stream = expireUrl.createInputStream(
                juce::URL::InputStreamOptions(juce::URL::ParameterHandling::inAddress)
                    .withConnectionTimeoutMs(200)))
        {
            stream->readEntireStreamAsString();
        }
    }
}

void NetworkThread::run()
{
#if JUCE_WINDOWS
    // Set Windows multimedia timer resolution to 1ms to prevent 15.6ms sleep quantization
    timeBeginPeriod(1);
#endif

    while (!threadShouldExit())
    {
        if (expireRequested.load())
        {
            flushExpireIfRequested();
            status.store(ConnectionStatus::Disconnected);
            break;
        }

        if (!streamingRequested.load())
        {
            if (socket.isConnected())
                socket.close();

            status.store(ConnectionStatus::Disconnected);
            wait(50);
            continue;
        }

        if (!socket.isConnected())
        {
            attemptConnection();
            continue;
        }

        sendAudioData();
    }

    flushExpireIfRequested();

    if (socket.isConnected())
        socket.close();

    status.store(ConnectionStatus::Disconnected);

#if JUCE_WINDOWS
    timeEndPeriod(1);
#endif
}

void NetworkThread::attemptConnection()
{
    status.store(ConnectionStatus::Connecting);

    juce::String host;
    int port = 9000;
    juce::String sessId;

    {
        const juce::ScopedLock sl(configLock);
        host = targetHost;
        port = targetPort;
        sessId = currentSessionId;
    }

    // Connect with a 1500ms timeout
    const bool ok = socket.connect(host, port, 1500);

    if (ok && socket.isConnected())
    {
#if JUCE_WINDOWS
        // Disable Nagle's algorithm for instant packet dispatch & enlarge socket send buffer
        auto sock = (SOCKET)socket.getRawSocketHandle();
        if (sock != INVALID_SOCKET)
        {
            int flag = 1;
            setsockopt(sock, IPPROTO_TCP, TCP_NODELAY, (const char*)&flag, sizeof(flag));
            int sndbuf = 128 * 1024;
            setsockopt(sock, SOL_SOCKET, SO_SNDBUF, (const char*)&sndbuf, sizeof(sndbuf));
        }
#elif JUCE_MAC
        auto sock = socket.getRawSocketHandle();
        if (sock >= 0)
        {
            int flag = 1;
            setsockopt(sock, IPPROTO_TCP, TCP_NODELAY, (const void*)&flag, sizeof(flag));
            setsockopt(sock, SOL_SOCKET, SO_NOSIGPIPE, (const void*)&flag, sizeof(flag));
            int sndbuf = 128 * 1024;
            setsockopt(sock, SOL_SOCKET, SO_SNDBUF, (const void*)&sndbuf, sizeof(sndbuf));
        }
#endif
        // Send initial session handshake to bind this socket to its isolated session
        if (sessId.isNotEmpty())
        {
            const juce::String handshake = "SUNLO SESSION " + sessId + "\n";
            socket.write(handshake.toRawUTF8(), handshake.getNumBytesAsUTF8());
        }

        fifo.reset();
        status.store(ConnectionStatus::Live);
    }
    else
    {
        // If local relay server is missing OR unhealthy, cleanly launch/heal it (never kill a healthy starting server!)
        const int64_t nowMs = juce::Time::currentTimeMillis();
        if ((host == "127.0.0.1" || host == "localhost") && (nowMs - lastServerLaunchTime > 5000))
        {
            lastServerLaunchTime = nowMs;
            bool staleOrBroken = false;
            if (! SunLoServerLauncher::isHealthyServerRunning (staleOrBroken))
                SunLoServerLauncher::ensureServerRunning (staleOrBroken);
        }
        status.store(ConnectionStatus::Error);

        // Back off for 1.5 seconds in slices so we react immediately to stop or exit requests
        for (int i = 0; i < 15 && !threadShouldExit() && streamingRequested.load() && !expireRequested.load(); ++i)
        {
            wait(100);
        }
    }
}

void NetworkThread::sendAudioData()
{
    int ready = fifo.getNumReady();

    if (ready < CHUNK_FRAMES)
    {
        wait(2);
        return;
    }

    // Drain ready frames in chunks up to buffer capacity to prevent FIFO backlog
    while (ready >= CHUNK_FRAMES && !threadShouldExit() && !expireRequested.load() && streamingRequested.load() && socket.isConnected())
    {
        const int toRead = (std::min)(ready, static_cast<int>(MAX_TRANSMIT_FRAMES));
        const int framesRead = fifo.read(transmitBuffer.data(), toRead);
        if (framesRead <= 0)
            break;

        const int totalBytesToWrite = framesRead * 2 * static_cast<int>(sizeof(int16_t));
        int bytesWritten = 0;

        while (bytesWritten < totalBytesToWrite && !threadShouldExit() && !expireRequested.load() && streamingRequested.load() && socket.isConnected())
        {
            const char* src = reinterpret_cast<const char*>(transmitBuffer.data()) + bytesWritten;
            const int remaining = totalBytesToWrite - bytesWritten;
            const int written = socket.write(src, remaining);

            if (written < 0)
            {
#if JUCE_WINDOWS
                int err = WSAGetLastError();
                if (err == WSAEWOULDBLOCK || err == WSAEINTR)
                {
                    wait(1);
                    continue;
                }
#elif JUCE_MAC
                int err = errno;
                if (err == EAGAIN || err == EWOULDBLOCK || err == EINTR)
                {
                    wait(1);
                    continue;
                }
#endif
                socket.close();
                status.store(ConnectionStatus::Disconnected);
                wait(50);
                return;
            }

            if (written > 0)
            {
                bytesWritten += written;
                totalBytesSent.fetch_add(static_cast<uint64_t>(written), std::memory_order_relaxed);
            }
            else
            {
                wait(1);
            }
        }

        ready = fifo.getNumReady();
    }
}
