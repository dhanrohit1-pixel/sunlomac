#include "PluginEditor.h"
#include "ServerLauncher.h"
#if JUCE_WINDOWS
#include <windows.h>
#endif

static juce::String buildConsoleUrl (const MasterStreamerAudioProcessor& p)
{
    juce::String url = "http://127.0.0.1:3000?client=plugin&session=" + p.getSessionId();
#if JUCE_WINDOWS || JUCE_MAC
    if (p.isStandaloneApp())
        url += "&mode=standalone";
#else
    juce::ignoreUnused (p);
#endif
    return url;
}

static juce::String buildBootStatusHtml (const juce::String& title,
                                         const juce::String& detail,
                                         bool isError)
{
    auto esc = [] (const juce::String& s)
    {
        return s.replace ("&", "&amp;")
                .replace ("<", "&lt;")
                .replace (">", "&gt;")
                .replace ("\"", "&quot;");
    };

    const juce::String accent = isError ? "#f87171" : "#f59e0b";
    const juce::String pill = isError ? "ENGINE NOTICE" : "INITIALIZING ENGINE";
    return "<!doctype html><html><head><meta charset='utf-8'>"
           "<style>"
           "html,body{margin:0;width:100%;height:100%;background:radial-gradient(circle at 50% 35%,#252a34 0%,#14171d 100%);"
           "color:#e5e7eb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;"
           "display:flex;align-items:center;justify-content:center;overflow:hidden;}"
           ".card{width:min(540px,86vw);padding:32px 34px;border-radius:10px;"
           "background:linear-gradient(180deg,#2b313c 0%,#1c2028 100%);border:1px solid #3f4756;"
           "box-shadow:0 20px 50px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.12);text-align:center;}"
           ".brand{font-size:26px;font-weight:900;letter-spacing:.18em;color:#f8fafc;margin-bottom:4px;}"
           ".sub{font-size:11px;letter-spacing:.22em;color:#94a3b8;margin-bottom:22px;}"
           ".pill{display:inline-block;padding:4px 12px;border-radius:999px;font-size:11px;font-weight:700;"
           "letter-spacing:.12em;color:" + accent + ";border:1px solid " + accent + ";background:rgba(0,0,0,.28);margin-bottom:16px;}"
           ".title{font-size:17px;font-weight:700;color:#f1f5f9;margin-bottom:8px;}"
           ".detail{font-size:13px;line-height:1.5;color:#cbd5e1;word-break:break-word;}"
           "</style></head><body>"
           "<div class='card'>"
           "<div class='brand'>SUN LO</div>"
           "<div class='sub'>MODEL ST-1 &bull; STUDIO MASTER BROADCASTER</div>"
           "<div class='pill'>" + pill + "</div>"
           "<div class='title'>" + esc (title) + "</div>"
           "<div class='detail'>" + esc (detail) + "</div>"
           "</div></body></html>";
}

static juce::String buildDataUrlForHtml (const juce::String& html)
{
    const juce::String b64 = juce::Base64::toBase64 (html.toRawUTF8(), html.getNumBytesAsUTF8());
    return "data:text/html;charset=utf-8;base64," + b64;
}

static void populateWindowsOutputsIntoObject (juce::DynamicObject* target,
                                              MasterStreamerAudioProcessor& processor)
{
    if (target == nullptr || ! processor.isStandaloneApp())
        return;

    juce::Array<juce::var> listVar;
    const auto devices = processor.getAvailableWindowsOutputs();
    for (const auto& d : devices)
    {
        juce::DynamicObject::Ptr item = new juce::DynamicObject();
        item->setProperty ("id", d.id);
        item->setProperty ("name", d.name);
        item->setProperty ("isDefault", d.isDefault);
        item->setProperty ("channels", d.channels);
        item->setProperty ("sampleRate", d.sampleRate);
        listVar.add (juce::var (item.get()));
    }

    const auto status = processor.getWindowsCaptureStatus();
    target->setProperty ("standaloneMode", true);
#if JUCE_MAC
    target->setProperty ("platform", "mac");
#else
    target->setProperty ("platform", "win");
#endif
    target->setProperty ("audioOutputs", juce::var (listVar));
    target->setProperty ("selectedOutputId", processor.getSelectedWindowsOutputId());
    target->setProperty ("outputDeviceName", status.activeDeviceName);
    target->setProperty ("outputSampleRate", status.activeSampleRate);
    target->setProperty ("outputChannels", status.activeChannels);
    target->setProperty ("outputCapturing", status.capturing);
    target->setProperty ("outputError", status.lastError);
}

class SunLoWebBrowser : public juce::WebBrowserComponent
{
public:
    SunLoWebBrowser (const Options& opts,
                     std::function<void (const juce::String&)> onPageLoadedCb,
                     std::function<void (const juce::String&)> onNetworkErrorCb)
        : juce::WebBrowserComponent (opts),
          onPageLoaded (std::move (onPageLoadedCb)),
          onNetworkError (std::move (onNetworkErrorCb)) {}

    void pageFinishedLoading (const juce::String& url) override
    {
        if (onPageLoaded)
            onPageLoaded (url);
    }

    bool pageLoadHadNetworkError (const juce::String& errorInfo) override
    {
        if (onNetworkError)
            onNetworkError (errorInfo);
        return false;
    }

private:
    std::function<void (const juce::String&)> onPageLoaded;
    std::function<void (const juce::String&)> onNetworkError;
};

static const char* getStandaloneInjectScript()
{
    static constexpr const char* kInjectScript = R"raw(
(function () {
  function bootWinBar() {
    if (document.getElementById('winAudioBar')) return true;
    var center = document.querySelector('.top-bar-center');
    if (!center) return false;
    document.documentElement.classList.add('standalone-mode');
    if (document.body) document.body.classList.add('standalone-mode');

    if (!document.getElementById('sunloWinBarFallbackCss')) {
      var st = document.createElement('style');
      st.id = 'sunloWinBarFallbackCss';
      st.textContent =
        'html.plugin-host .top-bar-center, body.plugin-host .top-bar-center { display: flex !important; }' +
        '.win-audio-bar{display:flex;align-items:center;gap:7px;background:linear-gradient(180deg,#101218 0%,#090a0e 100%);border:1px solid #2b313d;border-radius:5px;padding:3px 8px;max-width:470px;min-width:0;box-shadow:inset 0 1px 4px rgba(0,0,0,.7),0 1px 0 rgba(255,255,255,.04);}' +
        '.win-audio-label{font-family:"Barlow Condensed",sans-serif;font-size:12px;font-weight:800;color:#fbbf24;letter-spacing:.09em;white-space:nowrap;}' +
        '.win-output-select{appearance:auto;background:#171b22;color:#e2e8f0;border:1px solid #333b49;border-radius:3px;padding:3px 6px;font-family:"Share Tech Mono",monospace;font-size:11.5px;font-weight:600;max-width:270px;min-width:165px;text-overflow:ellipsis;cursor:pointer;outline:none;}' +
        '.win-output-select:hover,.win-output-select:focus{border-color:#fbbf24;}' +
        '.win-refresh-btn{background:#1a1f28;color:#cbd5e1;border:1px solid #333b49;border-radius:3px;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;line-height:1;cursor:pointer;transition:transform .25s,border-color .15s,color .15s;}' +
        '.win-refresh-btn:hover{border-color:#fbbf24;color:#fbbf24;}.win-refresh-btn.spinning{transform:rotate(180deg);}' +
        '.win-capture-badge{font-family:"Share Tech Mono",monospace;font-size:10.5px;font-weight:700;letter-spacing:.06em;color:#94a3b8;background:#141820;border:1px solid #2b3240;border-radius:3px;padding:2px 6px;white-space:nowrap;}' +
        '.win-capture-badge.live{color:#4ade80;border-color:rgba(74,222,128,.45);background:rgba(22,101,52,.28);}' +
        '.win-capture-badge.err{color:#f87171;border-color:rgba(248,113,113,.45);background:rgba(127,29,29,.28);}';
      document.head.appendChild(st);
    }

    var badgeEl = center.querySelector('.console-nameplate-badge');
    if (badgeEl) badgeEl.style.display = 'none';

    var bar = document.createElement('div');
    bar.id = 'winAudioBar';
    bar.className = 'win-audio-bar';
    bar.innerHTML =
#if JUCE_MAC
      '<span class="win-audio-label">MAC AUDIO</span>' +
      '<select id="winOutputSelect" class="win-output-select" title="Select macOS system audio, app, or CoreAudio input to stream"></select>' +
      '<button type="button" id="btnRefreshWinOutputs" class="win-refresh-btn" title="Refresh macOS Audio Sources">&#x21bb;</button>' +
      '<span id="winCaptureBadge" class="win-capture-badge">COREAUDIO</span>';
#else
      '<span class="win-audio-label">WIN OUT</span>' +
      '<select id="winOutputSelect" class="win-output-select"></select>' +
      '<button type="button" id="btnRefreshWinOutputs" class="win-refresh-btn" title="Refresh Windows Audio Devices">&#x21bb;</button>' +
      '<span id="winCaptureBadge" class="win-capture-badge">WASAPI</span>';
#endif
    center.appendChild(bar);

    var sel = document.getElementById('winOutputSelect');
    var ref = document.getElementById('btnRefreshWinOutputs');
    var statusBadge = document.getElementById('winCaptureBadge');
    var lastListSig = '';
    var lastStatusSig = '';

    function fmt(d) {
      if (!d) return '';
      if (d.id === '__default__') return String(d.name || 'Windows Default Output');
      var sr = Number(d.sampleRate) || 48000;
      var srTxt = (sr % 1000 === 0) ? (sr / 1000 + ' kHz') : ((sr / 1000).toFixed(1) + ' kHz');
      var chTxt = (Number(d.channels) || 2) > 2 ? (' ' + d.channels + 'ch') : '';
      return d.name + ' (' + srTxt + chTxt + ')';
    }

    function applyOutputs(p) {
      if (!p) return;
      if (Array.isArray(p.audioOutputs)) {
        var sig = p.audioOutputs.map(function (d) { return d.id + ':' + d.name + ':' + d.sampleRate + ':' + d.channels; }).join('|');
        if (sig !== lastListSig) {
          lastListSig = sig;
          sel.innerHTML = '';
          if (p.audioOutputs.length === 0) {
            var o0 = document.createElement('option');
            o0.value = '__default__';
            o0.textContent = 'No Active Windows Output Found';
            sel.appendChild(o0);
          } else {
            p.audioOutputs.forEach(function (d) {
              var o = document.createElement('option');
              o.value = String(d.id || '__default__');
              o.textContent = fmt(d);
              sel.appendChild(o);
            });
          }
        }
        if (p.selectedOutputId) sel.value = String(p.selectedOutputId);
      }
      var cap = Boolean(p.outputCapturing);
      var err = String(p.outputError || '');
      var sr = Number(p.outputSampleRate) || 48000;
      var dn = String(p.outputDeviceName || 'Windows Output');
      var sSig = cap + '|' + sr + '|' + err + '|' + dn;
      if (sSig !== lastStatusSig) {
        lastStatusSig = sSig;
        statusBadge.classList.remove('live', 'err');
        if (err && !cap) {
          statusBadge.textContent = 'RETRY';
          statusBadge.classList.add('err');
          statusBadge.title = err;
        } else if (cap) {
          statusBadge.textContent = ((sr % 1000 === 0) ? (sr / 1000 + 'k') : ((sr / 1000).toFixed(1) + 'k')) + ' LIVE';
          statusBadge.classList.add('live');
          statusBadge.title = 'Capturing Windows audio: ' + dn;
        } else {
          statusBadge.textContent = 'WASAPI';
        }
      }
    }

    sel.addEventListener('change', function () {
      if (window.__JUCE__ && window.__JUCE__.backend) {
        window.__JUCE__.backend.emitEvent('selectAudioOutput', { id: sel.value || '__default__' });
      }
    });
    ref.addEventListener('click', function () {
      ref.classList.add('spinning');
      setTimeout(function () { ref.classList.remove('spinning'); }, 350);
      if (window.__JUCE__ && window.__JUCE__.backend) {
        window.__JUCE__.backend.emitEvent('refreshAudioOutputs', {});
      }
    });

    if (window.__JUCE__ && window.__JUCE__.backend) {
      window.__JUCE__.backend.addEventListener('audioOutputs', applyOutputs);
      window.__JUCE__.backend.addEventListener('initState', applyOutputs);
      window.__JUCE__.backend.addEventListener('telemetry', applyOutputs);
      try { window.__JUCE__.backend.emitEvent('requestInit', {}); } catch (_) {}
    }
    return true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { bootWinBar(); });
  } else {
    bootWinBar();
  }
})();
)raw";
    return kInjectScript;
}

static void injectStandaloneOutputBarIfNeeded (juce::WebBrowserComponent* browser)
{
    if (browser != nullptr)
        browser->evaluateJavascript (getStandaloneInjectScript());
}

static void emitWindowsOutputsToWebView (juce::WebBrowserComponent* browser,
                                         MasterStreamerAudioProcessor& processor)
{
    if (browser == nullptr || ! processor.isStandaloneApp())
        return;

    juce::DynamicObject::Ptr payload = new juce::DynamicObject();
    populateWindowsOutputsIntoObject (payload.get(), processor);
    browser->emitEventIfBrowserIsVisible ("audioOutputs", juce::var (payload.get()));
}

void MasterStreamerAudioProcessorEditor::pushInitStateToWebView()
{
    if (webBrowser == nullptr)
        return;

    juce::DynamicObject::Ptr stateObj = new juce::DynamicObject();
    const float faderDb = audioProcessor.getFaderSendDb();
    const double normalizedFader = (faderDb <= -95.0f) ? 0.0 : juce::jlimit(0.0, 1.0, (double)faderDb / 40.0 + 0.75);

    stateObj->setProperty("faderReturn", normalizedFader);
    stateObj->setProperty("lowCut", (double)audioProcessor.getLowCutFreq());
    stateObj->setProperty("bufferMs", audioProcessor.getJitterBufferMs());
    stateObj->setProperty("airTone", (double)audioProcessor.getAirToneDb());
    stateObj->setProperty("pan", (double)audioProcessor.getPanPos());
    stateObj->setProperty("padActive", audioProcessor.isPadActive());
    stateObj->setProperty("lowLatency", audioProcessor.isLowLatencyMode());
    stateObj->setProperty("monoCheck", audioProcessor.isMonoCheckActive());
    stateObj->setProperty("phaseInvert", audioProcessor.isPhaseInverted());
    stateObj->setProperty("swapChannels", audioProcessor.isSwapChannelsActive());
    stateObj->setProperty("muteL", audioProcessor.isMuteLeft());
    stateObj->setProperty("muteR", audioProcessor.isMuteRight());
    stateObj->setProperty("sessionId", audioProcessor.getSessionId());
    stateObj->setProperty("shareUrl", audioProcessor.getShareableStreamUrl());
#if JUCE_WINDOWS || JUCE_MAC
    stateObj->setProperty("standaloneMode", audioProcessor.isStandaloneApp());
    if (audioProcessor.isStandaloneApp())
        populateWindowsOutputsIntoObject(stateObj.get(), audioProcessor);
#endif

    webBrowser->emitEventIfBrowserIsVisible("initState", juce::var(stateObj.get()));
    stateSynced = true;
}

void MasterStreamerAudioProcessorEditor::ServerBootThread::run()
{
    for (int attempt = 0; attempt < 8 && ! threadShouldExit(); ++attempt)
    {
        if (SunLoServerLauncher::ensureServerRunning (false))
        {
            owner.initialLoadDone.store (true, std::memory_order_release);
            owner.serverBootFailed.store (false, std::memory_order_release);

            juce::Component::SafePointer<MasterStreamerAudioProcessorEditor> safeOwner (&owner);
            juce::MessageManager::callAsync ([safeOwner]()
            {
                if (safeOwner != nullptr)
                    safeOwner->navigateToLiveConsole();
            });
            return;
        }

        // Wait 450ms in 50ms slices so destructor cancels immediately
        for (int i = 0; i < 9 && ! threadShouldExit(); ++i)
            wait (50);
    }

    const bool hasScript = SunLoServerLauncher::findServerScript().existsAsFile();
    const juce::String reason = hasScript
        ? "Local server (127.0.0.1:3000) did not respond. Ensure Node.js is installed and port 3000 is available."
        : "Server files (server/server.js) were not found next to the plugin or in Application Support/Common Files.";

    owner.serverBootFailed.store (true, std::memory_order_release);
    juce::Component::SafePointer<MasterStreamerAudioProcessorEditor> safeOwner (&owner);
    juce::MessageManager::callAsync ([safeOwner, reason]()
    {
        if (safeOwner != nullptr)
        {
            safeOwner->statusBannerText = reason;
            safeOwner->showStatusHtmlPage ("Broadcast Engine Offline", reason, true);
            safeOwner->repaint();
        }
    });
}

void MasterStreamerAudioProcessorEditor::startBackgroundServerBoot()
{
    if (serverBootThread == nullptr)
        serverBootThread = std::make_unique<ServerBootThread> (*this);

    if (! serverBootThread->isThreadRunning())
        serverBootThread->startThread (juce::Thread::Priority::normal);
}

void MasterStreamerAudioProcessorEditor::navigateToLiveConsole()
{
    if (webBrowser == nullptr || ! webViewSupported)
        return;

    stateSynced = false;
    consoleNavigationStarted = true;
    fallbackBootPageShown = false;
    statusBannerText = "Connected to SUN LO Broadcast Engine";
    webBrowser->goToURL (buildConsoleUrl (audioProcessor));
}

void MasterStreamerAudioProcessorEditor::showStatusHtmlPage (const juce::String& title,
                                                              const juce::String& subtitle,
                                                              bool isError)
{
    statusBannerText = subtitle;
    if (webBrowser != nullptr && webViewSupported)
    {
        fallbackBootPageShown = true;
        webBrowser->goToURL (buildDataUrlForHtml (buildBootStatusHtml (title, subtitle, isError)));
    }
}

MasterStreamerAudioProcessorEditor::MasterStreamerAudioProcessorEditor (MasterStreamerAudioProcessor& p)
    : AudioProcessorEditor (&p), audioProcessor (p)
{
    // Configure size and constrainer BEFORE creating native WebView children so bounds are never 0x0.
    setOpaque (true);
    setResizable (true, true);
    if (auto* constrainer = getConstrainer())
    {
        constrainer->setFixedAspectRatio (1200.0 / 650.0);
        constrainer->setSizeLimits (880, 477, 2400, 1300);
    }
    setSize (1200, 650);

#if JUCE_WINDOWS
    // Disable cross-process DirectComposition GPU surfaces that turn black inside FL Studio's child HWNDs.
    // Audio playback of the master bus is already disabled in app.js inside plugin hosts; leaving audio unmuted
    // enables two-way Talkback / Voice Chat playback right inside the plugin.
    SetEnvironmentVariableW (L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", L"--disable-gpu-compositing");
#endif

    juce::WebBrowserComponent::Options options;
#if JUCE_WINDOWS
    options = options.withBackend (juce::WebBrowserComponent::Options::Backend::webview2);
#endif
#if JUCE_WINDOWS || JUCE_MAC
    if (audioProcessor.isStandaloneApp())
        options = options.withUserScript (getStandaloneInjectScript());
#endif

    options = options.withKeepPageLoadedWhenBrowserIsHidden()
                     .withNativeIntegrationEnabled (true)
                     .withEventListener ("requestInit", [this] (juce::var)
                     {
                         pushInitStateToWebView();
                     })
                     .withEventListener ("copyToClipboard", [] (juce::var data)
                     {
                         juce::String text;
                         if (data.isString())
                             text = data.toString();
                         else if (auto* obj = data.getDynamicObject())
                             text = obj->getProperty ("text").toString();
                         if (text.isNotEmpty())
                             juce::SystemClipboard::copyTextToClipboard (text);
                     })
                     .withEventListener ("paramChange", [this] (juce::var data)
                     {
                         if (auto* obj = data.getDynamicObject())
                         {
                             const juce::String id = obj->getProperty ("id").toString();
                             const double val = (double) obj->getProperty ("value");

                             if (id == "inputGain") audioProcessor.setInputGainDb ((float) val);
                             else if (id == "fineTrim") audioProcessor.setFineTrimDb ((float) val);
                             else if (id == "faderSend" || id == "faderReturn")
                             {
                                 const float db = (val <= 0.002) ? -100.0f : (float) ((val - 0.75) * 40.0);
                                 audioProcessor.setFaderSendDb (db);
                             }
                             else if (id == "lowCut") audioProcessor.setLowCutFreq ((float) val);
                             else if (id == "bufferMs") audioProcessor.setJitterBufferMs (juce::roundToInt (val));
                             else if (id == "airTone") audioProcessor.setAirToneDb ((float) val);
                             else if (id == "pan") audioProcessor.setPanPos ((float) val);
                             else if (id == "padActive") audioProcessor.setPadActive (val > 0.5);
                             else if (id == "lowLatency") audioProcessor.setLowLatencyMode (val > 0.5);
                             else if (id == "monoCheck") audioProcessor.setMonoCheckActive (val > 0.5);
                             else if (id == "phaseInvert") audioProcessor.setPhaseInverted (val > 0.5);
                             else if (id == "swapChannels") audioProcessor.setSwapChannelsActive (val > 0.5);
                             else if (id == "muteL") audioProcessor.setMuteLeft (val > 0.5);
                             else if (id == "muteR") audioProcessor.setMuteRight (val > 0.5);
                         }
                     })
                     .withEventListener ("selectAudioOutput", [this] (juce::var data)
                     {
                         if (! audioProcessor.isStandaloneApp())
                             return;

                         juce::String devId;
                         if (data.isString())
                             devId = data.toString();
                         else if (auto* obj = data.getDynamicObject())
                             devId = obj->getProperty ("id").toString();

                         audioProcessor.selectWindowsOutput (devId);
                         juce::Component::SafePointer<MasterStreamerAudioProcessorEditor> safeThis (this);
                         juce::Timer::callAfterDelay (90, [safeThis]()
                         {
                             if (safeThis != nullptr)
                                 emitWindowsOutputsToWebView (safeThis->webBrowser.get(), safeThis->audioProcessor);
                         });
                     })
                     .withEventListener ("refreshAudioOutputs", [this] (juce::var)
                     {
                         emitWindowsOutputsToWebView (webBrowser.get(), audioProcessor);
                     });

#if JUCE_WINDOWS
    // Host-process scoped WebView2 profile prevents browser-argument & file-lock collisions across FL Studio, ilbridge, Ableton, and Standalone.
    const juce::String rawHost = juce::File::getSpecialLocation (juce::File::currentApplicationFile)
                                     .getFileNameWithoutExtension();
    const juce::String safeHost = rawHost.retainCharacters ("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-");
    const juce::String profileName = "WebView2_" + (safeHost.isNotEmpty() ? safeHost : juce::String ("Host")) + "_v3";

    juce::File profileDir = juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory)
                                .getChildFile ("SUN LO").getChildFile (profileName);
    if (! profileDir.createDirectory())
        profileDir = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("SunLo_" + profileName);
    profileDir.createDirectory();

    auto makeWinOpts = [] (const juce::File& folder)
    {
        return juce::WebBrowserComponent::Options::WinWebView2()
            .withUserDataFolder (folder)
            .withStatusBarDisabled()
            .withBackgroundColour (juce::Colour (0xff1c2028));
    };

    options = options.withWinWebView2Options (makeWinOpts (profileDir));
    if (! juce::WebBrowserComponent::areOptionsSupported (options))
    {
        juce::File fallbackDir = juce::File::getSpecialLocation (juce::File::tempDirectory)
                                     .getChildFile ("SunLo_WV2_Fallback_" + juce::String (static_cast<juce::int64> (GetCurrentProcessId())));
        fallbackDir.createDirectory();
        options = options.withWinWebView2Options (makeWinOpts (fallbackDir));

        if (! juce::WebBrowserComponent::areOptionsSupported (options))
        {
            SetEnvironmentVariableW (L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", nullptr);
            options = options.withWinWebView2Options (makeWinOpts (fallbackDir));
        }
    }

    webViewSupported = juce::WebBrowserComponent::areOptionsSupported (options);
    if (! webViewSupported)
        statusBannerText = "Microsoft Edge WebView2 Runtime is unavailable in this host. Open http://127.0.0.1:3000 in Chrome/Edge.";
#endif

    if (webViewSupported)
    {
        juce::Component::SafePointer<MasterStreamerAudioProcessorEditor> safeEditor (this);
        webBrowser = std::make_unique<SunLoWebBrowser> (
            options,
            [safeEditor] (const juce::String& loadedUrl)
            {
                if (safeEditor == nullptr)
                    return;

                if (loadedUrl.startsWithIgnoreCase ("http://127.0.0.1")
                    || loadedUrl.startsWithIgnoreCase ("http://localhost"))
                {
#if JUCE_WINDOWS || JUCE_MAC
                    if (safeEditor->audioProcessor.isStandaloneApp())
                        injectStandaloneOutputBarIfNeeded (safeEditor->webBrowser.get());
#endif
                    safeEditor->pushInitStateToWebView();
                }
            },
            [safeEditor] (const juce::String& errorInfo)
            {
                if (safeEditor == nullptr)
                    return;

                // Ignore spurious Error code: 9 (CONNECTION_ABORTED) emitted when transitioning from boot screen to localhost
                if (errorInfo.contains ("Error code: 9"))
                    return;

                juce::MessageManager::callAsync ([safeEditor, errorInfo]()
                {
                    if (safeEditor == nullptr || safeEditor->stateSynced)
                        return;

                    safeEditor->consoleNavigationStarted = false;
                    safeEditor->initialLoadDone.store (false, std::memory_order_release);
                    safeEditor->showStatusHtmlPage (
                        "Reconnecting to Local Broadcast Server...",
                        "Waiting for 127.0.0.1:3000 (" + errorInfo + ")",
                        false);
                    safeEditor->startBackgroundServerBoot();
                });
            });

        webBrowser->setBounds (getLocalBounds());
        addAndMakeVisible (*webBrowser);
    }

    // Fast non-blocking check (<20ms): if server is already listening, verify health and load live console immediately;
    // otherwise show instant boot screen and start Node server off the UI thread.
    bool staleDetected = false;
    if (SunLoServerLauncher::isPortOpen ("127.0.0.1", 3000, 15)
        && SunLoServerLauncher::isHealthyServerRunning (staleDetected)
        && ! staleDetected)
    {
        initialLoadDone.store (true, std::memory_order_release);
        navigateToLiveConsole();
    }
    else
    {
        showStatusHtmlPage ("Starting Broadcast Console...",
                            "Initializing local audio engine on 127.0.0.1:3000...",
                            false);
        startBackgroundServerBoot();
    }

    // 30 FPS Real-time UI animation and audio peak metering loop
    startTimerHz (30);
}

MasterStreamerAudioProcessorEditor::~MasterStreamerAudioProcessorEditor()
{
    stopTimer();
    if (serverBootThread != nullptr)
    {
        serverBootThread->signalThreadShouldExit();
        serverBootThread->stopThread (2000);
        serverBootThread = nullptr;
    }
    webBrowser = nullptr;
}

void MasterStreamerAudioProcessorEditor::paint (juce::Graphics& g)
{
    juce::ColourGradient bg (juce::Colour (0xff232832), 0.0f, 0.0f,
                             juce::Colour (0xff14171e), 0.0f, (float) getHeight(), false);
    g.setGradientFill (bg);
    g.fillAll();

    g.setColour (juce::Colour (0xffe2e8f0));
    g.setFont (juce::FontOptions (22.0f, juce::Font::bold));
    g.drawText ("SUN LO (MODEL ST-1)", getLocalBounds().reduced (40).withHeight (34).withCentre (getLocalBounds().getCentre().translated (0, -24)),
                juce::Justification::centred, true);

    g.setColour (serverBootFailed.load() || ! webViewSupported ? juce::Colour (0xfff87171) : juce::Colour (0xff94a3b8));
    g.setFont (juce::FontOptions (14.0f));
    g.drawFittedText (statusBannerText, getLocalBounds().reduced (60).withHeight (60).withCentre (getLocalBounds().getCentre().translated (0, 22)),
                      juce::Justification::centred, 3);
}

void MasterStreamerAudioProcessorEditor::resized()
{
    if (webBrowser != nullptr)
        webBrowser->setBounds (getLocalBounds());
}

void MasterStreamerAudioProcessorEditor::parentHierarchyChanged()
{
    if (webBrowser != nullptr)
        webBrowser->setBounds (getLocalBounds());
    repaint();
}

void MasterStreamerAudioProcessorEditor::visibilityChanged()
{
    if (webBrowser != nullptr)
        webBrowser->setBounds (getLocalBounds());
    repaint();
}

void MasterStreamerAudioProcessorEditor::timerCallback()
{
    // Never run blocking sockets or Thread::sleep on the 30Hz DAW UI thread!
    if (! initialLoadDone.load (std::memory_order_acquire))
    {
        if (++serverTickCounter >= 45 && ! serverBootFailed.load (std::memory_order_relaxed))
        {
            serverTickCounter = 0;
            startBackgroundServerBoot();
        }
        return;
    }

    if (! consoleNavigationStarted && webViewSupported)
    {
        navigateToLiveConsole();
        return;
    }

    // 2. 30 FPS Real-Time Audio Peaks and DAW Session Telemetry Bridge via single native IPC event
    if (webBrowser != nullptr && initialLoadDone.load (std::memory_order_acquire) && ! fallbackBootPageShown)
    {
        const float peakL = audioProcessor.getLeftPeakLevel();
        const float peakR = audioProcessor.getRightPeakLevel();
        const float bpm = audioProcessor.getDawBpm();
        const int num = audioProcessor.getTimeSigNum();
        const int den = audioProcessor.getTimeSigDen();
        const float sec = audioProcessor.getDawTimeSec();
        const bool isPlaying = audioProcessor.getIsDawPlaying();
        const juce::String track = audioProcessor.getDawTrackName();
        const juce::String key = audioProcessor.getMusicalKey();

        juce::DynamicObject::Ptr telem = new juce::DynamicObject();
        telem->setProperty ("peakL", (double) peakL);
        telem->setProperty ("peakR", (double) peakR);
        telem->setProperty ("bpm", (double) bpm);
        telem->setProperty ("sigNum", num);
        telem->setProperty ("sigDen", den);
        telem->setProperty ("timeSec", (double) sec);
        telem->setProperty ("trackName", track);
        telem->setProperty ("isPlaying", isPlaying);
        telem->setProperty ("key", key);
        telem->setProperty ("sessionId", audioProcessor.getSessionId());
        telem->setProperty ("shareUrl", audioProcessor.getShareableStreamUrl());
#if JUCE_WINDOWS || JUCE_MAC
        if (audioProcessor.isStandaloneApp())
        {
            const auto st = audioProcessor.getWindowsCaptureStatus();
            telem->setProperty ("standaloneMode", true);
#if JUCE_MAC
            telem->setProperty ("platform", "mac");
#else
            telem->setProperty ("platform", "win");
#endif
            telem->setProperty ("outputDeviceName", st.activeDeviceName);
            telem->setProperty ("outputSampleRate", st.activeSampleRate);
            telem->setProperty ("outputChannels", st.activeChannels);
            telem->setProperty ("outputCapturing", st.capturing);
            telem->setProperty ("outputError", st.lastError);
        }
#endif
        webBrowser->emitEventIfBrowserIsVisible ("telemetry", juce::var (telem.get()));

        if (! stateSynced)
            pushInitStateToWebView();
    }
}
