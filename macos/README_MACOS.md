# SUN LO (Model ST-1) — macOS Guide (Apple Silicon M1–M5 & Intel)

Compatible with **Apple Silicon (M1, M2, M3, M4, M5 / M5 Pro)** and **Intel Macs** (Universal 2 `arm64;x86_64`), running natively or under Rosetta in Logic Pro, Ableton Live, FL Studio Mac, and Studio One.

---

## Easiest Installation (Recommended — Works on macOS Sequoia & Tahoe)

Because macOS blocks unsigned downloaded `.app` and `.command` files, run one line in Terminal to skip every Gatekeeper popup:

1. Unzip `SUN_LO_macOS.zip` so `SUN_LO_macOS` is inside `Downloads`.
2. Open **Terminal** (`Cmd + Space` → `Terminal` → Return).
3. Paste this exact command and press Return:

```bash
xattr -cr ~/Downloads/SUN_LO_macOS && bash ~/Downloads/SUN_LO_macOS/INSTALL_MAC.command
```

*(If unzipped to Desktop, change `Downloads` to `Desktop`.)*

If Apple's **Command Line Developer Tools** popup appears (first time on a fresh Mac), click **Install** — the script **waits automatically** and completes the install right after Apple's tools finish!

---

## Zero-Compile Prebuilt Installer (.pkg via GitHub Actions)

If you want to distribute a **5-second double-click `.pkg` installer** (requiring no Terminal, no Xcode Command Line Tools, and no local compilation for your friends):

1. Push this repository to GitHub (private or public).
2. Open **Actions → Build macOS Universal Installer (.pkg) → Run workflow**.
3. Download **`SUN_LO_macOS_Installer.pkg`** from the finished workflow artifacts (also verified with `auval -v aufx St1a SnLo`).
4. Share that single `.pkg` with macOS users!

*(For developer builds with Xcode, run `macos/build_macos_pkg.sh` on any Mac.)*

---

## Where to Find SUN LO in Your DAW

- **Ableton Live (Mac):** Open **Settings / Preferences (⌘,) > Plug-Ins** → enable **Use Audio Units v2** and **Use VST3 Plug-In System Folders** → hold **Option (⌥)** and click **Rescan** → look under **Plug-Ins > VST3 > Sun Lo** or **Audio Units > Sun Lo**.
- **Logic Pro:** **Audio FX > AU Plugins > Sun Lo > SUN LO > Stereo**.
- **FL Studio Mac:** **Options > Manage Plugins > Find Installed Plugins**.
- **Studio One:** **Effects > Sun Lo > SUN LO**.
- **Standalone App:** `/Applications/SUN LO.app`.

---

## Troubleshooting

Every install writes a full diagnostic log to:
```
~/Library/Logs/SUN_LO_Install.log
```
Share that file if anything stops during setup.
