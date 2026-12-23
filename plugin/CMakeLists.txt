cmake_minimum_required(VERSION 3.22)
project(MasterStreamer VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if (APPLE)
    enable_language(OBJCXX)
endif()

# Fetch JUCE 8.0.3 automatically
include(FetchContent)
FetchContent_Declare(
    juce
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 8.0.3
    GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(juce)

set(EXTRA_PLUGIN_ARGS "")
if (WIN32)
    if (EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../nuget_packages")
        set(JUCE_WEBVIEW2_PACKAGE_LOCATION "${CMAKE_CURRENT_SOURCE_DIR}/../nuget_packages" CACHE PATH "WebView2 package location" FORCE)
    else()
        set(JUCE_WEBVIEW2_PACKAGE_LOCATION "C:/Users/Rohit Dhanorkar/.gemini/antigravity/scratch/master-streamer/nuget_packages" CACHE PATH "WebView2 package location" FORCE)
    endif()
    set(EXTRA_PLUGIN_ARGS NEEDS_WEBVIEW2 TRUE)
endif()

set(SUNLO_PLUGIN_CODE SnLo)
if (APPLE)
    set(SUNLO_PLUGIN_CODE St1a)
endif()

# Declare VST3, AU (macOS Logic Pro), and Standalone
juce_add_plugin(MasterStreamer
    COMPANY_NAME "Sun Lo"
    BUNDLE_ID "com.sunlo.st1"
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS FALSE
    MICROPHONE_PERMISSION_ENABLED TRUE
    MICROPHONE_PERMISSION_TEXT "SUN LO needs microphone access for studio Talkback / Voice Chat."
    PLIST_TO_MERGE "<plist version=\"1.0\"><dict><key>NSAudioCaptureUsageDescription</key><string>SUN LO Standalone needs System Audio Recording permission to capture and stream your Mac audio or selected app.</string></dict></plist>"
    ${EXTRA_PLUGIN_ARGS}
    AU_MAIN_TYPE kAudioUnitType_Effect
    VST3_CATEGORIES Fx
    PLUGIN_MANUFACTURER_CODE SnLo
    PLUGIN_CODE ${SUNLO_PLUGIN_CODE}
    FORMATS VST3 AU Standalone
    PRODUCT_NAME "SUN LO"
)

target_sources(MasterStreamer PRIVATE
    Source/AudioFifo.h
    Source/ServerLauncher.h
    Source/NetworkThread.h
    Source/NetworkThread.cpp
    Source/WasapiLoopback.h
    Source/WasapiLoopback.cpp
    $<$<PLATFORM_ID:Darwin>:Source/MacAudioLoopback.mm>
    Source/PluginProcessor.h
    Source/PluginProcessor.cpp
    Source/PluginEditor.h
    Source/PluginEditor.cpp
)

target_compile_definitions(MasterStreamer PUBLIC
    JUCE_WEB_BROWSER=1
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_OPENGL3=1
    $<$<PLATFORM_ID:Windows>:JUCE_USE_WIN_WEBVIEW2=1>
    $<$<PLATFORM_ID:Windows>:JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1>
)

target_link_libraries(MasterStreamer PRIVATE
    juce::juce_audio_utils
    juce::juce_audio_processors
    juce::juce_gui_basics
    juce::juce_gui_extra
    juce::juce_opengl
    juce::juce_core
    juce::juce_events
    $<$<PLATFORM_ID:Windows>:ole32>
    $<$<PLATFORM_ID:Darwin>:-framework CoreAudio>
    $<$<PLATFORM_ID:Darwin>:-framework AppKit>
)

# Apple Silicon (M-Series / M5, M5 Pro, M4, M3, M2, M1) and Windows Optimizations
if (APPLE)
    if (NOT CMAKE_OSX_ARCHITECTURES)
        set(CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "Apple Silicon and Intel Universal Binary architecture" FORCE)
    endif()

    target_compile_options(MasterStreamer PRIVATE
        $<$<COMPILE_LANGUAGE:CXX>:-O3 -fno-math-errno>
    )
elseif (MSVC)
    target_compile_options(MasterStreamer PRIVATE
        $<$<COMPILE_LANGUAGE:CXX>:/O2 /Oi /Gy /fp:fast>
    )
endif()
