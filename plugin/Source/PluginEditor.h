#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>
#include "PluginProcessor.h"
#include <atomic>

//==============================================================================
/**
    MasterStreamerAudioProcessorEditor - Ultra-High-Definition WebView2 / WKWebView UI.
    Embeds the studio hardware console directly inside the VST3 / AU / Standalone
    with 30Hz native IPC telemetry and system clipboard/state integration.
*/
class MasterStreamerAudioProcessorEditor  : public juce::AudioProcessorEditor,
                                           private juce::Timer
{
public:
    MasterStreamerAudioProcessorEditor (MasterStreamerAudioProcessor&);
    ~MasterStreamerAudioProcessorEditor() override;

    void paint (juce::Graphics&) override;
    void resized() override;
    void parentHierarchyChanged() override;
    void visibilityChanged() override;
    void timerCallback() override;

private:
    class ServerBootThread : public juce::Thread
    {
    public:
        explicit ServerBootThread (MasterStreamerAudioProcessorEditor& ownerIn)
            : juce::Thread ("SunLo_ServerBoot"), owner (ownerIn) {}

        void run() override;

    private:
        MasterStreamerAudioProcessorEditor& owner;
    };

    MasterStreamerAudioProcessor& audioProcessor;
    std::unique_ptr<juce::WebBrowserComponent> webBrowser;
    std::unique_ptr<ServerBootThread> serverBootThread;

    std::atomic<bool> initialLoadDone { false };
    std::atomic<bool> serverBootFailed { false };
    bool webViewSupported { true };
    bool stateSynced { false };
    bool consoleNavigationStarted { false };
    bool fallbackBootPageShown { false };
    int serverTickCounter { 0 };
    juce::String statusBannerText { "Starting SUN LO broadcast engine..." };

    void startBackgroundServerBoot();
    void navigateToLiveConsole();
    void showStatusHtmlPage (const juce::String& title, const juce::String& subtitle, bool isError);
    void pushInitStateToWebView();

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (MasterStreamerAudioProcessorEditor)
};
