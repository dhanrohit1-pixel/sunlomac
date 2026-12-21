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

$projDir = "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\android_receiver"
if (Test-Path $projDir) { Remove-Item -Recurse -Force $projDir }

# 1. Directory Structure
New-Item -ItemType Directory -Path "$projDir\res\values" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\drawable" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-mdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-hdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-xhdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\res\mipmap-xxhdpi" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\src\com\sunlo\receiver" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\assets" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\bin" -Force | Out-Null
New-Item -ItemType Directory -Path "$projDir\gen" -Force | Out-Null

Write-Host "Created Android Receiver project structure at $projDir"

# 2. Copy Web Assets to assets/
Copy-Item -Path "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\server\public\*" -Destination "$projDir\assets" -Recurse -Force
# Ensure index.html in the receiver assets points directly to receiver.html
Copy-Item -Path "$projDir\assets\receiver.html" -Destination "$projDir\assets\index.html" -Force
Write-Host "Copied Receiver web assets to Android assets/"

# 3. Create Receiver Icons (Sky Blue + Brushed Core)
Add-Type -AssemblyName System.Drawing
function Make-Receiver-Icon($size, $path) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    $bgBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 18, 20, 24))
    $g.FillEllipse($bgBrush, 2, 2, $size - 4, $size - 4)

    $pw = [math]::Max(2, [int]($size / 24))
    $cyanPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 56, 189, 248)), $pw
    $g.DrawEllipse($cyanPen, 2, 2, $size - 4, $size - 4)

    $c = [float]($size / 2.0)
    $r = [float]($size / 5.0)
    $centerBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 56, 189, 248))
    $g.FillEllipse($centerBrush, ($c - $r), ($c - $r), ($r * 2), ($r * 2))

    $aw = [math]::Max(2, [int]($size / 28))
    $goldPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 245, 158, 11)), $aw
    $redPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 239, 68, 68)), $aw

    $r1 = [float]($size * 0.32)
    $g.DrawArc($goldPen, ($c - $r1), ($c - $r1), ($r1 * 2), ($r1 * 2), 135.0, 90.0)
    $g.DrawArc($goldPen, ($c - $r1), ($c - $r1), ($r1 * 2), ($r1 * 2), 315.0, 90.0)

    $r2 = [float]($size * 0.42)
    $g.DrawArc($cyanPen, ($c - $r2), ($c - $r2), ($r2 * 2), ($r2 * 2), 135.0, 90.0)
    $g.DrawArc($cyanPen, ($c - $r2), ($c - $r2), ($r2 * 2), ($r2 * 2), 315.0, 90.0)

    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
}

Make-Receiver-Icon 48 "$projDir\res\mipmap-mdpi\ic_launcher.png"
Make-Receiver-Icon 72 "$projDir\res\mipmap-hdpi\ic_launcher.png"
Make-Receiver-Icon 96 "$projDir\res\mipmap-xhdpi\ic_launcher.png"
Make-Receiver-Icon 144 "$projDir\res\mipmap-xxhdpi\ic_launcher.png"
Write-Host "Generated Android Receiver launcher icons"

# 4. XML Resources
$utf8NoBom = New-Object System.Text.UTF8Encoding $false

$stringsXml = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">SUN LO Receiver</string>
</resources>
"@
[System.IO.File]::WriteAllText("$projDir\res\values\strings.xml", $stringsXml, $utf8NoBom)

$manifestXml = @"
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.sunlo.receiver"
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
            
            <!-- Standard App Drawer Launcher -->
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>

            <!-- Auto-Open Links (Deep Links from Browser/Chat/Email) -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="http" />
                <data android:scheme="https" />
                <data android:host="*trycloudflare.com" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="http" />
                <data android:scheme="https" />
                <data android:host="*" />
                <data android:pathPattern=".*receiver.*" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="sunlo" />
            </intent-filter>

            <!-- Share Sheet Ingestion: Send text/link to Receiver -->
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"@
[System.IO.File]::WriteAllText("$projDir\AndroidManifest.xml", $manifestXml, $utf8NoBom)

# 5. Java Source Code with Native Clipboard Bridge & Intent Deep Linking
$javaSrc = @"
package com.sunlo.receiver;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.net.URLEncoder;

public class MainActivity extends Activity {
    private WebView webView;
    private String pendingUrl = null;

    public class AndroidBridge {
        private Context context;
        public AndroidBridge(Context ctx) { this.context = ctx; }

        @JavascriptInterface
        public String getClipboardText() {
            try {
                ClipboardManager clipboard = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard != null && clipboard.hasPrimaryClip()) {
                    ClipData clip = clipboard.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence text = clip.getItemAt(0).getText();
                        return text != null ? text.toString() : "";
                    }
                }
            } catch (Exception ignored) {}
            return "";
        }

        @JavascriptInterface
        public String getPendingUrl() {
            return pendingUrl != null ? pendingUrl : "";
        }
    }

    private String extractUrlFromIntent(Intent intent) {
        if (intent == null) return null;
        Uri data = intent.getData();
        if (data != null) {
            return data.toString();
        }
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (sharedText != null && sharedText.trim().length() > 0) {
                return sharedText.trim();
            }
        }
        return null;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(Color.parseColor("#121418"));
            window.setNavigationBarColor(Color.parseColor("#0e0f13"));
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#121418"));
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

        webView.addJavascriptInterface(new AndroidBridge(this), "AndroidBridge");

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
                if (url.startsWith("file:///android_asset/")) {
                    view.loadUrl(url);
                    return true;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (pendingUrl != null) {
                    dispatchLinkToWeb(pendingUrl);
                }
            }
        });

        pendingUrl = extractUrlFromIntent(getIntent());
        String initialAssetUrl = "file:///android_asset/receiver.html";
        if (pendingUrl != null) {
            try {
                initialAssetUrl += "?url=" + URLEncoder.encode(pendingUrl, "UTF-8");
            } catch (Exception ignored) {}
        }
        webView.loadUrl(initialAssetUrl);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String url = extractUrlFromIntent(intent);
        if (url != null) {
            pendingUrl = url;
            dispatchLinkToWeb(url);
        }
    }

    private void dispatchLinkToWeb(final String url) {
        if (webView == null || url == null) return;
        webView.post(new Runnable() {
            @Override
            public void run() {
                String esc = url.replace("'", "\\'");
                webView.evaluateJavascript("if (typeof window.handleIncomingLink === 'function') { window.handleIncomingLink('" + esc + "'); }", null);
            }
        });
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
[System.IO.File]::WriteAllText("$projDir\src\com\sunlo\receiver\MainActivity.java", $javaSrc, $utf8NoBom)
Write-Host "Created Java Receiver source and manifest without BOM"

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
& "$javaDir\bin\jar.exe" -uf "$projDir\bin\app.unaligned.apk" classes.dex

# 11. Zipalign
Write-Host "Aligning APK (4-byte alignment)..."
& $zipalign -f -p 4 "$projDir\bin\app.unaligned.apk" "$projDir\bin\app.aligned.apk"

# 12. Create Keystore if not exists
$keystorePath = "$projDir\sunlo.keystore"
if (!(Test-Path $keystorePath)) {
    Write-Host "Generating release keystore..."
    & $keytool -genkeypair -v -keystore $keystorePath -alias sunlo -keyalg RSA -keysize 2048 -validity 10000 -storepass sunlo123 -keypass sunlo123 -dname "CN=SunLoReceiver, OU=Audio, O=PunchAudio, C=US"
}

# 13. Sign APK with apksigner (V1, V2, V3 signature schemes)
$finalApk = "C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\SUN_LO_Receiver.apk"
Write-Host "Signing APK with apksigner (V1 + V2 + V3)..."
& $apksigner sign --ks $keystorePath --ks-pass "pass:sunlo123" --key-pass "pass:sunlo123" --out $finalApk "$projDir\bin\app.aligned.apk"

# 14. Verify APK signature
& $apksigner verify -v $finalApk

$apkItem = Get-Item $finalApk
Write-Host "=========================================================="
Write-Host "SUCCESS! Compiled and signed SUN_LO_Receiver.apk ($([math]::Round($apkItem.Length / 1MB, 2)) MB)"
Write-Host "Path: $finalApk"
Write-Host "=========================================================="
