# PowerShell script to create desktop shortcut for Optionlogy

# Get the current directory
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# Get the desktop path
$desktopPath = [Environment]::GetFolderPath("Desktop")

# Create WScript Shell object
$WScriptShell = New-Object -ComObject WScript.Shell

# Create shortcut
$shortcutPath = Join-Path $desktopPath "Optionlogy Beta.lnk"
$shortcut = $WScriptShell.CreateShortcut($shortcutPath)

# Set shortcut properties
$shortcut.TargetPath = Join-Path $scriptDir "launch-optionlogy.bat"
$shortcut.WorkingDirectory = $scriptDir
$shortcut.IconLocation = Join-Path $scriptDir "optionlogy.ico"
$shortcut.Description = "Launch Optionlogy Beta Trading Platform"
$shortcut.WindowStyle = 1  # Normal window

# Save the shortcut
$shortcut.Save()

Write-Host "Desktop shortcut created successfully at: $shortcutPath" -ForegroundColor Green
Write-Host ""
Write-Host "You can now launch Optionlogy from your desktop!" -ForegroundColor Cyan
