Option Explicit
Dim shell, localAppData, installDir, desktopDir, shortcutPath, shortcut
Set shell = CreateObject("WScript.Shell")
localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
installDir = localAppData & "\KONE_Compliance_Tool"
desktopDir = shell.SpecialFolders("Desktop")
shortcutPath = desktopDir & "\KONE Compliance Tool.lnk"

Set shortcut = shell.CreateShortcut(shortcutPath)
shortcut.TargetPath = installDir & "\Start_KONE_Compliance_Tool.cmd"
shortcut.WorkingDirectory = installDir
shortcut.Description = "KONE Compliance Tool (Offline)"
shortcut.Save
