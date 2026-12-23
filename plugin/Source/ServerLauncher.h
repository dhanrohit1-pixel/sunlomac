#pragma once

#include <juce_core/juce_core.h>
#include <atomic>

#if JUCE_WINDOWS
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#endif

namespace SunLoServerLauncher
{
    static constexpr const char* kExpectedServerVersion = "3.1.0";

    inline juce::File findServerScript()
    {
        juce::File f;
        juce::File exeDir = juce::File::getSpecialLocation (juce::File::currentExecutableFile).getParentDirectory();

        // 1. Next to plugin binary / Standalone exe
        f = exeDir.getChildFile ("server").getChildFile ("server.js");
        if (f.existsAsFile()) return f;

#if JUCE_WINDOWS
        // 2. Relative to VST3 bundle root (<Bundle>/SUN LO.vst3/Contents/x86_64-win/)
        f = exeDir.getParentDirectory().getParentDirectory().getParentDirectory()
                  .getChildFile ("server").getChildFile ("server.js");
        if (f.existsAsFile()) return f;

        // 3. System VST3 install directory
        f = juce::File ("C:\\Program Files\\Common Files\\VST3\\server\\server.js");
        if (f.existsAsFile()) return f;

        // 4. Desktop server directories
        auto desktop = juce::File::getSpecialLocation (juce::File::userDesktopDirectory);
        f = desktop.getChildFile ("server").getChildFile ("server.js");
        if (f.existsAsFile()) return f;

        f = desktop.getChildFile ("SUN_LO_v2.0_Final").getChildFile ("server").getChildFile ("server.js");
        if (f.existsAsFile()) return f;

        // 5. User workspace fallback
        f = juce::File ("C:\\Users\\Rohit Dhanorkar\\.gemini\\antigravity\\scratch\\master-streamer\\server\\server.js");
        if (f.existsAsFile()) return f;
#elif JUCE_MAC
        f = exeDir.getParentDirectory().getChildFile ("Resources").getChildFile ("server").getChildFile ("server.js");
        if (f.existsAsFile()) return f;

        f = juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory)
                  .getChildFile ("Application Support/SUN LO Bef Edition/server/server.js");
        if (f.existsAsFile()) return f;

        f = juce::File ("/Library/Application Support/SUN LO Bef Edition/server/server.js");
        if (f.existsAsFile()) return f;

        f = juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory)
                  .getChildFile ("Application Support/SUN LO/server/server.js");
        if (f.existsAsFile()) return f;

        f = juce::File ("/Library/Application Support/SUN LO/server/server.js");
        if (f.existsAsFile()) return f;
#endif
        return {};
    }

    inline bool isPortOpen (const char* host, int port, int timeoutMs = 150)
    {
        juce::StreamingSocket s;
        if (s.connect (host, port, timeoutMs))
        {
            s.close();
            return true;
        }
        return false;
    }

    inline bool isVersionAtLeast (const juce::String& actual, const juce::String& expected)
    {
        auto parseParts = [] (const juce::String& v)
        {
            juce::Array<int> parts;
            juce::StringArray tokens;
            tokens.addTokens (v.trim(), ".", "");
            for (const auto& t : tokens)
                parts.add (t.getIntValue());
            while (parts.size() < 3)
                parts.add (0);
            return parts;
        };
        const auto a = parseParts (actual);
        const auto e = parseParts (expected);
        for (int i = 0; i < 3; ++i)
        {
            if (a[i] > e[i]) return true;
            if (a[i] < e[i]) return false;
        }
        return true;
    }

    inline bool isHealthyServerRunning (bool& outStaleOrBrokenDetected)
    {
        outStaleOrBrokenDetected = false;

        if (! isPortOpen ("127.0.0.1", 3000, 150))
            return false;

        juce::URL healthUrl ("http://127.0.0.1:3000/health");
        if (auto stream = healthUrl.createInputStream (
                juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inAddress)
                    .withConnectionTimeoutMs (450)))
        {
            const juce::String body = stream->readEntireStreamAsString();
            const juce::String compact = body.removeCharacters (" \t\r\n");

            bool versionOk = body.contains (kExpectedServerVersion);
            if (! versionOk)
            {
                const int vIdx = compact.indexOf ("\"version\":\"");
                if (vIdx >= 0)
                {
                    const int start = vIdx + 11;
                    const int end = compact.indexOfChar (start, '"');
                    if (end > start)
                        versionOk = isVersionAtLeast (compact.substring (start, end), kExpectedServerVersion);
                }
            }

            const bool tcpReportedOk = compact.contains ("\"tcpListening\":true");
            if (versionOk && tcpReportedOk)
                return true;
        }

        // Port 3000 responded with an older version, missing tcpListening, or dead TCP 9000
        outStaleOrBrokenDetected = true;
        return false;
    }

    inline void terminateStaleServers()
    {
        juce::URL shutdownUrl ("http://127.0.0.1:3000/api/shutdown");
        if (auto stream = shutdownUrl.createInputStream (
                juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inAddress)
                    .withConnectionTimeoutMs (350)))
        {
            stream->readEntireStreamAsString();
        }
        juce::Thread::sleep (200);

#if JUCE_WINDOWS
        if (isPortOpen ("127.0.0.1", 3000, 100) || isPortOpen ("127.0.0.1", 9000, 100))
        {
            STARTUPINFOW ksi {};
            ksi.cb = sizeof (ksi);
            ksi.dwFlags = STARTF_USESHOWWINDOW;
            ksi.wShowWindow = SW_HIDE;
            PROCESS_INFORMATION kpi {};
            juce::String killCmdStr =
                "powershell.exe -NoProfile -WindowStyle Hidden -Command \""
                "Get-CimInstance Win32_Process -Filter \\\"Name='node.exe'\\\" | "
                "Where-Object { $_.CommandLine -like '*server.js*' } | "
                "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; "
                "Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue\"";
            std::wstring wkill = killCmdStr.toWideCharPointer();
            if (CreateProcessW (nullptr, &wkill[0], nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &ksi, &kpi))
            {
                WaitForSingleObject (kpi.hProcess, 2500);
                CloseHandle (kpi.hProcess);
                CloseHandle (kpi.hThread);
            }
        }

        // Wait briefly for Windows sockets to finish releasing ports 3000 and 9000
        for (int i = 0; i < 12; ++i)
        {
            if (! isPortOpen ("127.0.0.1", 3000, 60) && ! isPortOpen ("127.0.0.1", 9000, 60))
                break;
            juce::Thread::sleep (100);
        }
#elif JUCE_MAC
        juce::ChildProcess killProc;
        juce::StringArray killArgs;
        killArgs.add ("/bin/sh");
        killArgs.add ("-c");
        killArgs.add ("pkill -f 'server/server.js' || true");
        killProc.start (killArgs);
        killProc.waitForProcessToFinish (800);
        juce::Thread::sleep (200);
#endif
    }

    inline bool ensureServerRunning (bool forceRestartIfBroken = false)
    {
        bool staleDetected = false;
        if (! forceRestartIfBroken && isHealthyServerRunning (staleDetected))
            return true;

#if JUCE_WINDOWS
        HANDLE hMutex = CreateMutexW (nullptr, FALSE, L"Local\\SunLoServerLauncherMutex");
        if (hMutex != nullptr)
            WaitForSingleObject (hMutex, 5000);
        struct MutexGuard {
            HANDLE m;
            ~MutexGuard() { if (m != nullptr) { ReleaseMutex (m); CloseHandle (m); } }
        } mutexGuard { hMutex };
#else
        static juce::CriticalSection macSpawnLock;
        const juce::ScopedLock sl (macSpawnLock);
#endif

        // Re-check inside lock so concurrent threads/instances never double-spawn
        staleDetected = false;
        if (! forceRestartIfBroken && isHealthyServerRunning (staleDetected))
            return true;

        static std::atomic<int64_t> lastSpawnTimeMs { 0 };
        const int64_t nowMs = juce::Time::currentTimeMillis();
        if (! staleDetected && ! forceRestartIfBroken && (nowMs - lastSpawnTimeMs.load() < 4000))
            return isHealthyServerRunning (staleDetected);

        if (staleDetected || forceRestartIfBroken)
            terminateStaleServers();

        juce::File serverFile = findServerScript();
        if (! serverFile.existsAsFile())
            return false;

        lastSpawnTimeMs.store (juce::Time::currentTimeMillis());

#if JUCE_WINDOWS
        juce::File nodeExe ("C:\\Program Files\\nodejs\\node.exe");
        if (! nodeExe.existsAsFile())
            nodeExe = juce::File ("C:\\Users\\Rohit Dhanorkar\\bin\\node\\node.exe");

        const juce::String nodeCmd = nodeExe.existsAsFile() ? nodeExe.getFullPathName() : "node.exe";
        const juce::String cmdStr = "\"" + nodeCmd + "\" \"" + serverFile.getFullPathName() + "\"";
        std::wstring wcmd = cmdStr.toWideCharPointer();
        std::wstring workingDir = serverFile.getParentDirectory().getFullPathName().toWideCharPointer();

        STARTUPINFOW si {};
        si.cb = sizeof (si);
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        PROCESS_INFORMATION pi {};

        // Break away from any host DAW job object so server survives UI/sandbox teardown without a visible console window
        bool launched = CreateProcessW (nullptr, &wcmd[0], nullptr, nullptr, FALSE,
                                        CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
                                        nullptr, workingDir.c_str(), &si, &pi) != FALSE;
        if (! launched)
        {
            wcmd = cmdStr.toWideCharPointer();
            launched = CreateProcessW (nullptr, &wcmd[0], nullptr, nullptr, FALSE,
                                       CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP,
                                       nullptr, workingDir.c_str(), &si, &pi) != FALSE;
        }
        if (launched)
        {
            if (pi.hProcess) CloseHandle (pi.hProcess);
            if (pi.hThread) CloseHandle (pi.hThread);
        }
#elif JUCE_MAC
        const juce::File supportServerDir = serverFile.getParentDirectory();
        juce::String nodePath = supportServerDir.getChildFile ("bin/node").getFullPathName();
        if (! juce::File (nodePath).existsAsFile())
        {
            const juce::File hintFile = supportServerDir.getChildFile ("node_path.txt");
            if (hintFile.existsAsFile())
            {
                const juce::String hinted = hintFile.loadFileAsString().trim();
                if (hinted.isNotEmpty() && juce::File (hinted).existsAsFile())
                    nodePath = hinted;
            }
        }
        if (! juce::File (nodePath).existsAsFile())
            nodePath = juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory)
                           .getChildFile ("Application Support/SUN LO/server/bin/node").getFullPathName();
        if (! juce::File (nodePath).existsAsFile()) nodePath = "/opt/homebrew/bin/node";
        if (! juce::File (nodePath).existsAsFile()) nodePath = "/usr/local/bin/node";
        if (! juce::File (nodePath).existsAsFile()) nodePath = "/usr/bin/node";
        if (! juce::File (nodePath).existsAsFile()) nodePath = "node";

        const juce::File logDir = juce::File::getSpecialLocation (juce::File::userHomeDirectory)
                                      .getChildFile ("Library/Logs");
        logDir.createDirectory();
        const juce::String logPath = logDir.getChildFile ("SUN_LO_Server.log").getFullPathName();
        const juce::String script =
            "export PATH=\"/opt/homebrew/bin:/usr/local/bin:$PATH\"; "
            "cd \"" + supportServerDir.getFullPathName() + "\" && "
            "nohup \"" + nodePath + "\" \"" + serverFile.getFullPathName() + "\" < /dev/null > \"" + logPath + "\" 2>&1 &";
        juce::ChildProcess proc;
        juce::StringArray launchArgs;
        launchArgs.add ("/bin/sh");
        launchArgs.add ("-c");
        launchArgs.add (script);
        proc.start (launchArgs);
#endif

        // Wait up to 1500ms for HTTP 3000 & TCP 9000 to finish binding
        for (int i = 0; i < 15; ++i)
        {
            bool dummyStale = false;
            if (isHealthyServerRunning (dummyStale))
                return true;
            juce::Thread::sleep (100);
        }
        return false;
    }
}
