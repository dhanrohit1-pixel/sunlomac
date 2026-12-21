using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace SunBhai
{
    public class ControlCenterForm : Form
    {
        // State
        private Process serverProcess = null;
        private Process buildProcess = null;
        private Process tunnelProcess = null;
        private System.Windows.Forms.Timer statusTimer;

        // Paths
        private readonly string projectDir;
        private readonly string serverDir;
        private readonly string nodeExePath;
        private readonly string cloudflaredPath;
        private readonly string tunnelLogFile;
        private readonly string vst3Dir = @"C:\Program Files\Common Files\VST3";
        private readonly string desktopZipPath;

        // UI Controls
        private Label lblServerStatus;
        private Panel pnlStatusDot;
        private Label lblPortsInfo;

        private Button btnStartServer;
        private Button btnStopServer;
        private Button btnStartTunnel;
        private Button btnOpenBrowser;
        private Button btnLaunchStandalone;
        private Button btnOpenFriendZip;
        private Button btnBuildVst3;
        private Button btnOpenVst3Folder;
        private Button btnEditConfig;
        private Button btnOpenProjectFolder;
        private Button btnClearLog;

        // Dedicated Public URL UI
        private Panel pnlPublicUrl;
        private TextBox txtPublicUrl;
        private Button btnCopyUrl;

        private TextBox txtConsole;

        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new ControlCenterForm());
        }

        public ControlCenterForm()
        {
            string appDir = AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(appDir, "CMakeLists.txt")))
            {
                projectDir = appDir;
            }
            else if (Directory.Exists(@"C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer"))
            {
                projectDir = @"C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer";
            }
            else
            {
                projectDir = appDir;
            }

            serverDir = Path.Combine(projectDir, "server");
            nodeExePath = @"C:\Users\Rohit Dhanorkar\bin\node\node.exe";
            cloudflaredPath = @"C:\Users\Rohit Dhanorkar\bin\cloudflared.exe";
            tunnelLogFile = Path.Combine(Path.GetTempPath(), "sunbhai_active_tunnel.log");
            desktopZipPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Desktop), "SUN_BHAI_v1.0.zip");

            InitializeComponent();
            SetupEnvironment();

            statusTimer = new System.Windows.Forms.Timer();
            statusTimer.Interval = 1000;
            statusTimer.Tick += (s, e) => UpdateServerStatus();
            statusTimer.Start();

            // Load existing public tunnel URL if available
            string urlFile = Path.Combine(projectDir, "public_tunnel_url.txt");
            if (File.Exists(urlFile))
            {
                try
                {
                    string existingUrl = File.ReadAllText(urlFile).Trim();
                    if (!string.IsNullOrEmpty(existingUrl))
                    {
                        txtPublicUrl.Text = existingUrl;
                        pnlPublicUrl.Visible = true;
                    }
                }
                catch { }
            }

            Log("SUN BHAI Control Center & Broadcasting Hub initialized.");
            Log("Project Directory: " + projectDir);
            Log("Ready. Start the relay server, then launch your DAW with SUN BHAI on the Master bus!");
        }

        private void SetupEnvironment()
        {
            string userPath = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User) ?? "";
            string currentPath = Environment.GetEnvironmentVariable("Path") ?? "";
            
            string extra = @"C:\Users\Rohit Dhanorkar\bin\node;" +
                           @"C:\Users\Rohit Dhanorkar\bin\cmake\bin;" +
                           @"C:\Users\Rohit Dhanorkar\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.1-full_build\bin;" +
                           @"C:\Users\Rohit Dhanorkar\bin;";

            Environment.SetEnvironmentVariable("PATH", extra + ";" + userPath + ";" + currentPath);
        }

        private void InitializeComponent()
        {
            this.Text = "SUN BHAI — Vintage Broadcast Control Center";
            this.Size = new Size(960, 780);
            this.MinimumSize = new Size(880, 680);
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(18, 14, 10); // Warm dark mahogany
            this.ForeColor = Color.FromArgb(245, 238, 220);
            this.Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            // 1. Top Header Panel (Vintage Brass & Wood)
            Panel pnlHeader = new Panel
            {
                Dock = DockStyle.Top,
                Height = 78,
                BackColor = Color.FromArgb(28, 22, 16),
                Padding = new Padding(20, 10, 20, 10)
            };

            Label lblTitle = new Label
            {
                Text = "SUN BHAI",
                Font = new Font("Georgia", 15.0f, FontStyle.Bold),
                ForeColor = Color.FromArgb(254, 240, 138), // Antique Gold
                Location = new Point(20, 12),
                AutoSize = true
            };

            Label lblSubtitle = new Label
            {
                Text = "Vintage Studio Broadcaster • Ultra-Low Latency DAW Master Bus Relay",
                Font = new Font("Segoe UI", 8.5f, FontStyle.Regular),
                ForeColor = Color.FromArgb(217, 119, 6), // Amber
                Location = new Point(20, 44),
                AutoSize = true
            };

            Panel pnlStatusBadge = new Panel
            {
                Size = new Size(250, 46),
                Location = new Point(670, 15),
                Anchor = AnchorStyles.Top | AnchorStyles.Right,
                BackColor = Color.FromArgb(38, 30, 22)
            };

            pnlStatusDot = new Panel
            {
                Size = new Size(12, 12),
                Location = new Point(14, 17),
                BackColor = Color.FromArgb(239, 68, 68)
            };

            lblServerStatus = new Label
            {
                Text = "RELAY: STOPPED",
                Font = new Font("Segoe UI", 9.0f, FontStyle.Bold),
                ForeColor = Color.FromArgb(239, 68, 68),
                Location = new Point(34, 7),
                AutoSize = true
            };

            lblPortsInfo = new Label
            {
                Text = "TCP 9000 (Ingest) • HTTP 3000 (Stream)",
                Font = new Font("Segoe UI", 7.5f, FontStyle.Regular),
                ForeColor = Color.FromArgb(180, 140, 90),
                Location = new Point(34, 26),
                AutoSize = true
            };

            pnlStatusBadge.Controls.Add(pnlStatusDot);
            pnlStatusBadge.Controls.Add(lblServerStatus);
            pnlStatusBadge.Controls.Add(lblPortsInfo);

            pnlHeader.Controls.Add(lblTitle);
            pnlHeader.Controls.Add(lblSubtitle);
            pnlHeader.Controls.Add(pnlStatusBadge);

            // 2. Main Content Grid
            TableLayoutPanel mainGrid = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 2,
                RowCount = 1,
                Padding = new Padding(20, 15, 20, 15),
                BackColor = Color.FromArgb(18, 14, 10)
            };
            mainGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 390));
            mainGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            // Left Side: Action Options Panel
            Panel pnlActions = new Panel
            {
                Dock = DockStyle.Fill,
                AutoScroll = true,
                Padding = new Padding(0, 0, 15, 0)
            };

            // Category 1: Relay Server & Broadcasting
            Label lblCat1 = CreateCategoryHeader("1. LIVE BROADCASTING & PUBLIC LINK");
            pnlActions.Controls.Add(lblCat1);

            btnStartServer = CreateActionButton("▶  Start SUN BHAI Relay Server", Color.FromArgb(217, 119, 6), Color.Black);
            btnStartServer.Click += (s, e) => StartRelayServer();
            pnlActions.Controls.Add(btnStartServer);

            btnStopServer = CreateActionButton("⏹  Stop Relay Server", Color.FromArgb(185, 28, 28), Color.White);
            btnStopServer.Enabled = false;
            btnStopServer.Click += (s, e) => StopRelayServer();
            pnlActions.Controls.Add(btnStopServer);

            btnStartTunnel = CreateActionButton("🌍  Create Worldwide Link (Cloudflare)", Color.FromArgb(120, 53, 15), Color.FromArgb(254, 240, 138));
            btnStartTunnel.Click += (s, e) => TogglePublicTunnel();
            pnlActions.Controls.Add(btnStartTunnel);

            // Dedicated Public Link Box
            pnlPublicUrl = new Panel
            {
                Height = 36,
                Width = 360,
                BackColor = Color.FromArgb(32, 25, 18),
                Visible = false
            };
            txtPublicUrl = new TextBox
            {
                Location = new Point(8, 7),
                Width = 275,
                ReadOnly = true,
                BackColor = Color.FromArgb(18, 14, 10),
                ForeColor = Color.FromArgb(254, 240, 138),
                Font = new Font("Consolas", 8.5f, FontStyle.Bold),
                BorderStyle = BorderStyle.FixedSingle
            };
            btnCopyUrl = new Button
            {
                Text = "Copy",
                Location = new Point(290, 5),
                Size = new Size(62, 25),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(217, 119, 6),
                ForeColor = Color.Black,
                Font = new Font("Segoe UI", 8.0f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnCopyUrl.FlatAppearance.BorderSize = 0;
            btnCopyUrl.Click += (s, e) =>
            {
                if (!string.IsNullOrEmpty(txtPublicUrl.Text))
                {
                    try { Clipboard.SetText(txtPublicUrl.Text); btnCopyUrl.Text = "Copied!"; } catch { }
                }
            };
            pnlPublicUrl.Controls.Add(txtPublicUrl);
            pnlPublicUrl.Controls.Add(btnCopyUrl);
            pnlActions.Controls.Add(pnlPublicUrl);

            btnOpenBrowser = CreateActionButton("📻  Open Web Player in Browser", Color.FromArgb(45, 34, 24), Color.FromArgb(245, 238, 220));
            btnOpenBrowser.Click += (s, e) => OpenWebPlayer();
            pnlActions.Controls.Add(btnOpenBrowser);

            // Category 2: 1-Click Distribution & Plugin Testing
            Label lblCat2 = CreateCategoryHeader("2. SHARE WITH FRIENDS & VST3");
            lblCat2.Margin = new Padding(0, 14, 0, 4);
            pnlActions.Controls.Add(lblCat2);

            btnOpenFriendZip = CreateActionButton("📦  Open Friend Package (SUN_BHAI_v1.0.zip)", Color.FromArgb(16, 185, 129), Color.Black);
            btnOpenFriendZip.Click += (s, e) => OpenFriendZip();
            pnlActions.Controls.Add(btnOpenFriendZip);

            btnLaunchStandalone = CreateActionButton("🎧  Launch SUN BHAI Standalone GUI", Color.FromArgb(59, 130, 246), Color.White);
            btnLaunchStandalone.Click += (s, e) => LaunchStandaloneGui();
            pnlActions.Controls.Add(btnLaunchStandalone);

            btnBuildVst3 = CreateActionButton("⚡  Rebuild SUN BHAI VST3 Plugin", Color.FromArgb(45, 34, 24), Color.FromArgb(245, 238, 220));
            btnBuildVst3.Click += (s, e) => BuildVst3();
            pnlActions.Controls.Add(btnBuildVst3);

            btnOpenVst3Folder = CreateActionButton("📁  Open System VST3 Directory", Color.FromArgb(45, 34, 24), Color.FromArgb(245, 238, 220));
            btnOpenVst3Folder.Click += (s, e) => OpenVst3Folder();
            pnlActions.Controls.Add(btnOpenVst3Folder);

            // Category 3: Settings & Workspace
            Label lblCat3 = CreateCategoryHeader("3. CONFIGURATION & UTILITIES");
            lblCat3.Margin = new Padding(0, 14, 0, 4);
            pnlActions.Controls.Add(lblCat3);

            btnEditConfig = CreateActionButton("⚙  Edit Settings (.env)", Color.FromArgb(45, 34, 24), Color.FromArgb(245, 238, 220));
            btnEditConfig.Click += (s, e) => EditConfig();
            pnlActions.Controls.Add(btnEditConfig);

            btnOpenProjectFolder = CreateActionButton("📂  Open Project Folder in Explorer", Color.FromArgb(45, 34, 24), Color.FromArgb(245, 238, 220));
            btnOpenProjectFolder.Click += (s, e) => OpenProjectFolder();
            pnlActions.Controls.Add(btnOpenProjectFolder);

            // Lay out the buttons vertically
            int yPos = 5;
            foreach (Control c in pnlActions.Controls)
            {
                c.Location = new Point(0, yPos);
                c.Width = 360;
                yPos += c.Height + 7;
            }

            // Right Side: Live Console Output Panel
            Panel pnlConsoleWrapper = new Panel
            {
                Dock = DockStyle.Fill,
                BackColor = Color.FromArgb(12, 9, 6),
                Padding = new Padding(12)
            };

            Panel pnlConsoleHeader = new Panel
            {
                Dock = DockStyle.Top,
                Height = 32,
                BackColor = Color.Transparent
            };

            Label lblConsoleTitle = new Label
            {
                Text = "LIVE CONSOLE & STREAM ACTIVITY LOG",
                Font = new Font("Segoe UI", 8.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(217, 119, 6),
                Location = new Point(0, 6),
                AutoSize = true
            };

            btnClearLog = new Button
            {
                Text = "Clear Log",
                Size = new Size(80, 24),
                Location = new Point(410, 2),
                Anchor = AnchorStyles.Top | AnchorStyles.Right,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(45, 34, 24),
                ForeColor = Color.FromArgb(245, 238, 220),
                Font = new Font("Segoe UI", 8.0f),
                Cursor = Cursors.Hand
            };
            btnClearLog.FlatAppearance.BorderSize = 0;
            btnClearLog.Click += (s, e) => txtConsole.Clear();

            pnlConsoleHeader.Controls.Add(lblConsoleTitle);
            pnlConsoleHeader.Controls.Add(btnClearLog);

            txtConsole = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Both,
                BackColor = Color.FromArgb(12, 9, 6),
                ForeColor = Color.FromArgb(254, 240, 138), // Gold terminal text
                Font = new Font("Consolas", 9.0f, FontStyle.Regular),
                BorderStyle = BorderStyle.None,
                WordWrap = false
            };

            pnlConsoleWrapper.Controls.Add(txtConsole);
            pnlConsoleWrapper.Controls.Add(pnlConsoleHeader);

            mainGrid.Controls.Add(pnlActions, 0, 0);
            mainGrid.Controls.Add(pnlConsoleWrapper, 1, 0);

            this.Controls.Add(mainGrid);
            this.Controls.Add(pnlHeader);

            this.FormClosing += (s, e) =>
            {
                statusTimer.Stop();
                StopPublicTunnel();
                StopRelayServer();
            };
        }

        private Label CreateCategoryHeader(string text)
        {
            return new Label
            {
                Text = text,
                Font = new Font("Segoe UI", 8.0f, FontStyle.Bold),
                ForeColor = Color.FromArgb(180, 130, 70),
                Height = 22,
                TextAlign = ContentAlignment.BottomLeft
            };
        }

        private Button CreateActionButton(string text, Color bgColor, Color fgColor)
        {
            Button btn = new Button
            {
                Text = text,
                Height = 38,
                FlatStyle = FlatStyle.Flat,
                BackColor = bgColor,
                ForeColor = fgColor,
                Font = new Font("Segoe UI", 9.0f, FontStyle.Bold),
                Cursor = Cursors.Hand,
                TextAlign = ContentAlignment.MiddleLeft,
                Padding = new Padding(12, 0, 0, 0)
            };
            btn.FlatAppearance.BorderSize = 0;
            return btn;
        }

        private void Log(string message)
        {
            if (this.InvokeRequired)
            {
                this.BeginInvoke(new Action<string>(Log), message);
                return;
            }

            string timestamp = DateTime.Now.ToString("HH:mm:ss");
            txtConsole.AppendText(string.Format("[{0}] {1}\r\n", timestamp, message));
        }

        private void UpdateServerStatus()
        {
            bool isRunning = (serverProcess != null && !serverProcess.HasExited);

            // Also check if server is running as external background daemon
            if (!isRunning)
            {
                try
                {
                    System.Net.HttpWebRequest req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create("http://127.0.0.1:3000/api/status");
                    req.Timeout = 400;
                    using (var resp = req.GetResponse())
                    {
                        isRunning = true;
                    }
                }
                catch { }
            }

            if (isRunning)
            {
                pnlStatusDot.BackColor = Color.FromArgb(16, 185, 129);
                lblServerStatus.Text = "RELAY: LIVE ON AIR";
                lblServerStatus.ForeColor = Color.FromArgb(16, 185, 129);
                btnStartServer.Enabled = (serverProcess == null);
                btnStopServer.Enabled = (serverProcess != null);
            }
            else
            {
                pnlStatusDot.BackColor = Color.FromArgb(239, 68, 68);
                lblServerStatus.Text = "RELAY: STANDBY";
                lblServerStatus.ForeColor = Color.FromArgb(239, 68, 68);
                btnStartServer.Enabled = true;
                btnStopServer.Enabled = false;
            }
        }

        private void StartRelayServer()
        {
            if (serverProcess != null && !serverProcess.HasExited)
            {
                Log("SUN BHAI server is already running.");
                return;
            }

            if (!File.Exists(nodeExePath))
            {
                Log("ERROR: Node.js executable not found at: " + nodeExePath);
                return;
            }

            string serverJsPath = Path.Combine(serverDir, "server.js");
            if (!File.Exists(serverJsPath))
            {
                Log("ERROR: server.js not found at: " + serverJsPath);
                return;
            }

            try
            {
                Log("Starting SUN BHAI Ultra-Low Latency Relay Server...");
                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = nodeExePath,
                    Arguments = "server.js",
                    WorkingDirectory = serverDir,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };

                serverProcess = new Process { StartInfo = psi };
                serverProcess.OutputDataReceived += (s, e) => { if (e.Data != null) Log(e.Data); };
                serverProcess.ErrorDataReceived += (s, e) => { if (e.Data != null) Log("[Error] " + e.Data); };

                serverProcess.Start();
                serverProcess.BeginOutputReadLine();
                serverProcess.BeginErrorReadLine();

                Log("SUN BHAI Relay server process started (PID " + serverProcess.Id + ").");
                UpdateServerStatus();
            }
            catch (Exception ex)
            {
                Log("Failed to start server: " + ex.Message);
            }
        }

        private void StopRelayServer()
        {
            if (serverProcess != null && !serverProcess.HasExited)
            {
                try
                {
                    Log("Stopping SUN BHAI Relay Server process (PID " + serverProcess.Id + ")...");
                    serverProcess.Kill();
                    serverProcess.WaitForExit(2000);
                    Log("SUN BHAI Relay Server stopped.");
                }
                catch (Exception ex)
                {
                    Log("Error stopping server: " + ex.Message);
                }
                finally
                {
                    serverProcess = null;
                    UpdateServerStatus();
                }
            }
        }

        private void TogglePublicTunnel()
        {
            if (tunnelProcess != null && !tunnelProcess.HasExited)
            {
                StopPublicTunnel();
                return;
            }

            if (!File.Exists(cloudflaredPath))
            {
                Log("ERROR: cloudflared.exe not found at: " + cloudflaredPath);
                return;
            }

            try
            {
                Log("Connecting to Cloudflare's global edge network (HTTP/2 protocol)...");
                btnStartTunnel.Text = "⏳  Connecting to Cloudflare...";
                btnStartTunnel.BackColor = Color.FromArgb(202, 138, 4);

                if (File.Exists(tunnelLogFile))
                {
                    try { File.Delete(tunnelLogFile); } catch { }
                }

                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = cloudflaredPath,
                    Arguments = "tunnel --protocol http2 --url http://127.0.0.1:3000 --logfile \"" + tunnelLogFile + "\"",
                    UseShellExecute = false,
                    CreateNoWindow = true
                };

                tunnelProcess = Process.Start(psi);

                ThreadPool.QueueUserWorkItem((state) =>
                {
                    string foundUrl = null;
                    for (int i = 0; i < 30; i++)
                    {
                        Thread.Sleep(500);

                        if (File.Exists(tunnelLogFile))
                        {
                            try
                            {
                                using (FileStream fs = new FileStream(tunnelLogFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                                using (StreamReader sr = new StreamReader(fs))
                                {
                                    string content = sr.ReadToEnd();
                                    Match m = Regex.Match(content, @"(https://[a-zA-Z0-9-]+\.trycloudflare\.com)");
                                    if (m.Success)
                                    {
                                        foundUrl = m.Groups[1].Value;
                                        break;
                                    }
                                }
                            }
                            catch { }
                        }
                    }

                    this.BeginInvoke(new Action(() =>
                    {
                        if (!string.IsNullOrEmpty(foundUrl))
                        {
                            txtPublicUrl.Text = foundUrl;
                            pnlPublicUrl.Visible = true;
                            btnCopyUrl.Text = "Copy";

                            // Persist to public_tunnel_url.txt
                            try { File.WriteAllText(Path.Combine(projectDir, "public_tunnel_url.txt"), foundUrl); } catch { }
                            try { Clipboard.SetText(foundUrl); } catch { }

                            Log(">>> SUCCESS! WORLDWIDE BROADCAST LINK ACTIVE:");
                            Log(">>> " + foundUrl);
                            Log(">>> Copied to clipboard! Share with your friends anywhere.");

                            btnStartTunnel.Text = "🔴  Stop Worldwide Link";
                            btnStartTunnel.BackColor = Color.FromArgb(220, 38, 38);
                        }
                        else
                        {
                            Log("Note: Check if tunnel is already active or verify internet connectivity.");
                            btnStartTunnel.Text = "🌍  Create Worldwide Link (Cloudflare)";
                            btnStartTunnel.BackColor = Color.FromArgb(120, 53, 15);
                        }
                    }));
                });
            }
            catch (Exception ex)
            {
                Log("Failed to start public tunnel: " + ex.Message);
                btnStartTunnel.Text = "🌍  Create Worldwide Link (Cloudflare)";
                btnStartTunnel.BackColor = Color.FromArgb(120, 53, 15);
            }
        }

        private void StopPublicTunnel()
        {
            if (tunnelProcess != null && !tunnelProcess.HasExited)
            {
                try
                {
                    Log("Stopping public worldwide tunnel...");
                    tunnelProcess.Kill();
                    tunnelProcess.WaitForExit(1500);
                    Log("Public tunnel stopped.");
                }
                catch (Exception ex)
                {
                    Log("Error stopping tunnel: " + ex.Message);
                }
                finally
                {
                    tunnelProcess = null;
                    btnStartTunnel.Text = "🌍  Create Worldwide Link (Cloudflare)";
                    btnStartTunnel.BackColor = Color.FromArgb(120, 53, 15);
                }
            }
        }

        private void OpenWebPlayer()
        {
            try
            {
                string targetUrl = !string.IsNullOrEmpty(txtPublicUrl.Text) ? txtPublicUrl.Text : "http://localhost:3000";
                Log("Opening Web Player: " + targetUrl);
                Process.Start(new ProcessStartInfo(targetUrl) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                Log("Error opening browser: " + ex.Message);
            }
        }

        private void OpenFriendZip()
        {
            try
            {
                if (File.Exists(desktopZipPath))
                {
                    Log("Locating 1-Click Friend Package on Desktop: " + desktopZipPath);
                    Process.Start("explorer.exe", string.Format("/select,\"{0}\"", desktopZipPath));
                }
                else
                {
                    string localZip = Path.Combine(projectDir, "SUN_BHAI_v1.0.zip");
                    if (File.Exists(localZip))
                    {
                        Process.Start("explorer.exe", string.Format("/select,\"{0}\"", localZip));
                    }
                }
            }
            catch (Exception ex)
            {
                Log("Error opening friend package: " + ex.Message);
            }
        }

        private void LaunchStandaloneGui()
        {
            try
            {
                string standaloneExe = Path.Combine(projectDir, "dist", "SUN_BHAI_Bundle", "SUN BHAI.exe");
                if (File.Exists(standaloneExe))
                {
                    Log("Launching SUN BHAI Vintage Standalone Radio GUI...");
                    Process.Start(new ProcessStartInfo(standaloneExe) { UseShellExecute = true });
                }
                else
                {
                    Log("ERROR: SUN BHAI.exe not found at: " + standaloneExe);
                }
            }
            catch (Exception ex)
            {
                Log("Error launching standalone GUI: " + ex.Message);
            }
        }

        private void BuildVst3()
        {
            if (buildProcess != null && !buildProcess.HasExited)
            {
                Log("A build process is already in progress.");
                return;
            }

            string buildBat = Path.Combine(projectDir, "build-vst3.bat");
            if (!File.Exists(buildBat))
            {
                Log("ERROR: build-vst3.bat not found at: " + buildBat);
                return;
            }

            ThreadPool.QueueUserWorkItem((state) =>
            {
                try
                {
                    Log("==================================================");
                    Log("Starting SUN BHAI VST3 Build (CMake + Release)...");
                    Log("==================================================");

                    ProcessStartInfo psi = new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = "/c \"" + buildBat + "\"",
                        WorkingDirectory = projectDir,
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };

                    buildProcess = new Process { StartInfo = psi };
                    buildProcess.OutputDataReceived += (s, e) => { if (e.Data != null) Log(e.Data); };
                    buildProcess.ErrorDataReceived += (s, e) => { if (e.Data != null) Log("[Build Error] " + e.Data); };

                    buildProcess.Start();
                    buildProcess.BeginOutputReadLine();
                    buildProcess.BeginErrorReadLine();
                    buildProcess.WaitForExit();

                    Log("Build process finished with exit code: " + buildProcess.ExitCode);
                    if (buildProcess.ExitCode == 0)
                    {
                        Log("SUCCESS: SUN BHAI.vst3 installed to " + vst3Dir);
                    }
                }
                catch (Exception ex)
                {
                    Log("Build process execution failed: " + ex.Message);
                }
                finally
                {
                    buildProcess = null;
                }
            });
        }

        private void OpenVst3Folder()
        {
            try
            {
                if (!Directory.Exists(vst3Dir))
                {
                    Directory.CreateDirectory(vst3Dir);
                }
                Log("Opening VST3 folder: " + vst3Dir);
                Process.Start(new ProcessStartInfo("explorer.exe", vst3Dir) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                Log("Error opening folder: " + ex.Message);
            }
        }

        private void EditConfig()
        {
            string envFile = Path.Combine(serverDir, ".env");
            try
            {
                if (!File.Exists(envFile))
                {
                    File.WriteAllText(envFile, "TCP_PORT=9000\r\nHTTP_PORT=3000\r\nSAMPLE_RATE=48000\r\nCHANNELS=2\r\nMP3_BITRATE=320k\r\n");
                }
                Log("Opening .env configuration in text editor...");
                Process.Start(new ProcessStartInfo("notepad.exe", envFile) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                Log("Error opening .env: " + ex.Message);
            }
        }

        private void OpenProjectFolder()
        {
            try
            {
                Log("Opening project directory: " + projectDir);
                Process.Start(new ProcessStartInfo("explorer.exe", projectDir) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                Log("Error opening folder: " + ex.Message);
            }
        }
    }
}
