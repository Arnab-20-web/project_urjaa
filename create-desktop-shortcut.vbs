Set objShell = CreateObject("WScript.Shell")
Set objFSO = CreateObject("Scripting.FileSystemObject")

' Get the current directory
strCurrentDir = objFSO.GetParentFolderName(WScript.ScriptFullName)

' Get desktop path
strDesktop = objShell.SpecialFolders("Desktop")

' Create shortcut
Set objShortcut = objShell.CreateShortcut(strDesktop & "\Optionlogy.lnk")

' Set shortcut properties
objShortcut.TargetPath = strCurrentDir & "\launch-optionlogy.bat"
objShortcut.WorkingDirectory = strCurrentDir
objShortcut.Description = "Launch Optionlogy Configuration and Application"
objShortcut.IconLocation = "%SystemRoot%\System32\shell32.dll,43"
objShortcut.WindowStyle = 1

' Save shortcut
objShortcut.Save

' Show success message
WScript.Echo "✅ Desktop shortcut created successfully!" & vbCrLf & vbCrLf & "You can now double-click the 'Optionlogy' icon on your desktop to launch the application."
