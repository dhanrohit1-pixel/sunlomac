$ErrorActionPreference = 'Stop'

$javaDir = "C:\Program Files\Microsoft\jdk-17.0.21.102-hotspot"
$env:JAVA_HOME = $javaDir
$env:PATH = "$javaDir\bin;$env:PATH"

$androidSdk = "C:\Android\android-sdk"
$buildTools = "$androidSdk\build-tools\34.0.0"
$platformJar = "$androidSdk\platforms\android-34\android.jar"
$aapt2 = "$buildTools\aapt2.exe"
$d8 = "$buildTools\d8.bat"
$zipalign = "$buildTools\zipalign.exe"
$apksigner = "$buildTools\apksigner.bat"
$keytool = "$javaDir\bin\keytool.exe"
$javac = "$javaDir\bin\javac.exe"

$projDir = "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\android"
if (Test-Path $projDir) { Remove-Item -Recurse -Force $projDir }

# 1. Directory Structure
New-Item -ItemType Directory -Path "$projDir\res\values" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\drawable" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-mdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-hdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-xhdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-xxhdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\src\com\sunlo\broadcaster" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\assets" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\bin" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\gen" -Force | Out-Null

Write-Host "Created Android project structure at $projDir"

# 2. Copy Web Assets to assets/
Copy-Item -Path "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\server\public\*" -Destination "$projDir\assets" -Recurse -Force
Write-Host "Copied web assets to Android assets/"

# 3. Create Icons
Add-Type -AssemblyName System.Drawing
function Make-Icon($size, $path) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    $bgBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 20, 21, 25))
    $g.FillEllipse($bgBrush, 2, 2, $size - 4, $size - 4)

    $pw = [math]::Max(2, [int]($size / 24))
    $goldPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 245, 158, 11)), $pw
    $g.DrawEllipse($goldPen, 2, 2, $size - 4, $size - 4)

    $c = [float]($size / 2.0)
    $r = [float]($size / 5.0)
    $sunBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 245, 158, 11))
    $g.FillEllipse($sunBrush, ($c - $r), ($c - $r), ($r * 2), ($r * 2))

    $aw = [math]::Max(2, [int]($size / 28))
    $cyanPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 56, 189, 248)), $aw
    $redPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 239, 68, 68)), $aw

    $r1 = [float]($size * 0.32)
    $g.DrawArc($cyanPen, ($c - $r1), ($c - $r1), ($r1 * 2), ($r1 * 2), 135.0, 90.0)
    $g.DrawArc($cyanPen, ($c - $r1), ($c - $r1), ($r1 * 2), ($r1 * 2), 315.0, 90.0)

    $r2 = [float]($size * 0.42)
    $g.DrawArc($redPen, ($c - $r2), ($c - $r2), ($r2 * 2), ($r2 * 2), 135.0, 90.0)
    $g.DrawArc($redPen, ($c - $r2), ($c - $r2), ($r2 * 2), ($r2 * 2), 315.0, 90.0)

    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

Make-Icon 48 "$projDir\res\mipmap-mdpi\ic_launcher.png"
Make-Icon 72 "$projDir\res\mipmap-hdpi\ic_launcher.png"
Make-Icon 96 "$projDir\res\mipmap-xhdpi\ic_launcher.png"
Make-Icon 144 "$projDir\res\mipmap-xxhdpi\ic_launcher.png"
Write-Host "Generated Android launcher icons"

# 4. XML Resources
$utf8NoBom = New-Object System.Text.UTF8Encoding $false

$stringsXml = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">SUN LO</string>
</resources>
"@
[System.IO.File]::WriteAllText("$projDir\res\values\strings.xml", $stringsXml, $utf8NoBom)

$manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.sunlo.broadcaster"
    android:versionCode="1"
    android:versionName="1.0">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />

    <application
        android:label="@string/app_name"
        android:icon="@mipmap/ic_launcher"
        android:theme="@android:style/Theme.NoTitleBar"
        android:hardwareAccelerated="true"
        android:usesCleartextTraffic="true"
        android:allowBackup="true">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden|screenLayout|smallestScreenSize"
            android:windowSoftInputMode="adjustResize"
            android:launchMode="singleTop">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"@
[System.IO.File]::WriteAllText("$projDir\AndroidManifest.xml", $manifestXml, $utf8NoBom)

# 5. Java Source Code
$javaSrc = @"
package com.sunlo.broadcaster;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(Color.parseColor("#131418"));
            window.setNavigationBarColor(Color.parseColor("#111215"));
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#111215"));
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setSupportZoom(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                request.grant(request.getResources());
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                return super.onConsoleMessage(consoleMessage);
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                view.loadUrl(url);
                return true;
            }
        });

        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
"@
[System.IO.File]::WriteAllText("$projDir\src\com\sunlo\broadcaster\MainActivity.java", $javaSrc, $utf8NoBom)
Write-Host "Created Java source and manifest without BOM"

# 6. AAPT2 Compile Resources
Write-Host "Compiling resources with aapt2..."
& $aapt2 compile --dir "$projDir\res" -o "$projDir\bin\resources.zip"

# 7. AAPT2 Link Resources & Manifest
Write-Host "Linking resources and generating R.java..."
& $aapt2 link -I $platformJar "$projDir\bin\resources.zip" --manifest "$projDir\AndroidManifest.xml" -o "$projDir\bin\app.unaligned.apk" --java "$projDir\gen" -A "$projDir\assets" --auto-add-overlay

# 8. Compile Java to Bytecode
Write-Host "Compiling Java sources..."
$javaFiles = Get-ChildItem -Path "$projDir\src", "$projDir\gen" -Recurse -Filter "*.java" | ForEach-Object { $_.FullName }
& $javac -encoding UTF-8 -cp $platformJar -d "$projDir\bin" $javaFiles

# 9. D8 Dexing
Write-Host "Converting classes to DEX with D8..."
$classFiles = Get-ChildItem -Path "$projDir\bin" -Recurse -Filter "*.class" | ForEach-Object { $_.FullName }
& $d8 $classFiles --output "$projDir\bin" --min-api 21 --lib $platformJar

# 10. Add classes.dex to APK
Write-Host "Adding classes.dex into APK..."
Set-Location "$projDir\bin"
# Using jar tool from JDK to add classes.dex cleanly into the zip archive
& "$javaDir\bin\jar.exe" -uf "$projDir\bin\app.unaligned.apk" classes.dex

# 11. Zipalign
Write-Host "Aligning APK (4-byte alignment)..."
& $zipalign -f -p 4 "$projDir\bin\app.unaligned.apk" "$projDir\bin\app.aligned.apk"

# 12. Create Keystore if not exists
$keystorePath = "$projDir\sunlo.keystore"
if (!(Test-Path $keystorePath)) {
    Write-Host "Generating release keystore..."
    & $keytool -genkeypair -v -keystore $keystorePath -alias sunlo -keyalg RSA -keysize 2048 -validity 10000 -storepass sunlo123 -keypass sunlo123 -dname "CN=SunLo, OU=Audio, O=PunchAudio, C=US"
}

# 13. Sign APK with apksigner (V1, V2, V3 signature schemes)
$finalApk = "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\SUN LO.apk"
Write-Host "Signing APK with apksigner (V1 + V2 + V3)..."
& $apksigner sign --ks $keystorePath --ks-pass "pass:sunlo123" --key-pass "pass:sunlo123" --out $finalApk "$projDir\bin\app.aligned.apk"

# 14. Verify APK signature
& $apksigner verify -v $finalApk

$apkItem = Get-Item $finalApk
Write-Host "=========================================================="
Write-Host "SUCCESS! Compiled and signed SUN LO.apk ($([math]::Round($apkItem.Length / 1MB, 2)) MB)"
Write-Host "Path: $finalApk"
Write-Host "=========================================================="

# 15. Deploy to Desktops & Distribution Bundles
$destinations = @(
    'C:\Users\Rohit Dhanorkar\Desktop\SUN LO.apk',
    'C:\Users\Rohit Dhanorkar\Desktop\SUN_LO_Bundle\SUN LO.apk',
    'C:\Users\Rohit Dhanorkar\OneDrive\Desktop\SUN LO.apk',
    'C:\Users\Rohit Dhanorkar\OneDrive\Desktop\SUN_LO_Bundle\SUN LO.apk',
    'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\dist\SUN_LO_Bundle\SUN LO.apk'
)

foreach ($dest in $destinations) {
    $parent = [System.IO.Path]::GetDirectoryName($dest)
    if (Test-Path $parent) {
        Copy-Item -Path $finalApk -Destination $dest -Force
        Write-Host "Deployed APK to: $dest"
    }
}

# Update ZIP package with APK
$distDir = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\dist\SUN_LO_Bundle'
$zipPath = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\SUN_LO_v1.0.zip'
$filesToZip = Get-ChildItem -Path $distDir
Compress-Archive -Path $filesToZip.FullName -DestinationPath $zipPath -Force

if (Test-Path 'C:\Users\Rohit Dhanorkar\Desktop') {
    Copy-Item -Path $zipPath -Destination 'C:\Users\Rohit Dhanorkar\Desktop\SUN_LO_v1.0.zip' -Force
    Copy-Item -Path $zipPath -Destination 'C:\Users\Rohit Dhanorkar\Desktop\SUN_BHAI_v1.0.zip' -Force
}
if (Test-Path 'C:\Users\Rohit Dhanorkar\OneDrive\Desktop') {
    Copy-Item -Path $zipPath -Destination 'C:\Users\Rohit Dhanorkar\OneDrive\Desktop\SUN_LO_v1.0.zip' -Force
    Copy-Item -Path $zipPath -Destination 'C:\Users\Rohit Dhanorkar\OneDrive\Desktop\SUN_BHAI_v1.0.zip' -Force
}
Write-Host "Updated ZIP packages on all Desktops"
