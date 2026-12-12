Option Explicit
Dim shell, files, base, q, result
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
base = files.GetParentFolderName(WScript.ScriptFullName)
q = Chr(34)
shell.CurrentDirectory = base
result = shell.Run(q & base & "\node.exe" & q & " " & q & base & "\desktop.mjs" & q, 0, True)
If result <> 0 Then MsgBox "Kindle Cards could not start. Run Kindle Cards.cmd from a fresh package to repair the installation.", 48, "Kindle Cards"
