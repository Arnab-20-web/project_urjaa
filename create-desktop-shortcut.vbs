Set objShell = CreateObject("WScript.Shell")
Set objFSO = CreateObject("Scripting.FileSystemObject")

' Get the current directory
strCurrentDir = objFSO.GetParentFolderName(WScript.ScriptFullName)

' Get desktop path
strDesktop = objShell.SpecialFolders("Desktop")

' Create shortcut
Set objShortcut = objShell.CreateShortcut(strDesktop & "\AlphaHedge.lnk")

' Set shortcut properties
objShortcut.TargetPath = strCurrentDir & "\launch-optionlogy.bat"
objShortcut.WorkingDirectory = strCurrentDir
objShortcut.Description = "Launch AlphaHedge Trading Platform"
objShortcut.IconLocation = strCurrentDir & "\alphahede.ico"
objShortcut.WindowStyle = 1

' Save shortcut
objShortcut.Save

' Show success message
WScript.Echo "✅ Desktop shortcut created successfully!" & vbCrLf & vbCrLf & "You can now double-click the 'AlphaHedge' icon on your desktop to launch the application."
