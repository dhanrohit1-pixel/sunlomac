$w = New-Object -ComObject WScript.Shell
$sc = $w.CreateShortcut('C:\Users\Rohit Dhanorkar\Desktop\SUN BHAI Control Center.lnk')
$sc.TargetPath = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\SUN BHAI Control Center.exe'
$sc.WorkingDirectory = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer'
$sc.IconLocation = 'C:\Users\Rohit Dhanorkar\.gemini\antigravity\scratch\master-streamer\SUN BHAI Control Center.exe,0'
$sc.Save()
