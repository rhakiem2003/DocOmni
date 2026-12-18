Option Explicit
Dim shell, scriptPath, arguments
scriptPath = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\") - 1) & "\scripts\docomni-tray.ps1"
Set shell = CreateObject("WScript.Shell")
arguments = "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & scriptPath & """"
shell.Run "powershell.exe " & arguments, 0, False
