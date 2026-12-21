$env:JAVA_HOME = "C:\Program Files\Microsoft\jdk-17.0.21.102-hotspot"
$env:PATH = "C:\Program Files\Microsoft\jdk-17.0.21.102-hotspot\bin;$env:PATH"

# Accept all licenses automatically
"y`ny`ny`ny`ny`ny`ny`n" | & "C:\Android\android-sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="C:\Android\android-sdk" --licenses

# Install platform-tools, android-34, build-tools-34.0.0
& "C:\Android\android-sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="C:\Android\android-sdk" "platform-tools" "platforms;android-34" "build-tools;34.0.0"
