' Run a command line hidden (no console window) and propagate its exit code.
' Usage: wscript.exe //B //Nologo run-hidden.vbs <program> [args...]
Option Explicit

Dim shell, cmd, i, arg, rc
Set shell = CreateObject("WScript.Shell")
If WScript.Arguments.Count = 0 Then WScript.Quit 1

cmd = ""
For i = 0 To WScript.Arguments.Count - 1
    arg = WScript.Arguments(i)
    If InStr(arg, " ") > 0 Then arg = Chr(34) & arg & Chr(34)
    If i > 0 Then cmd = cmd & " "
    cmd = cmd & arg
Next

rc = shell.Run(cmd, 0, True)
WScript.Quit rc
