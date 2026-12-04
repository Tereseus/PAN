' Starts PAN's relay guard with no window (relay.js guard; RELAY.md "The guard").
' A sign in task runs this, and again every 10 minutes: a second guard sees the first and exits.
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
here = fs.GetParentFolderName(WScript.ScriptFullName)
If Not fs.FolderExists(here & "\.state") Then fs.CreateFolder(here & "\.state")
sh.CurrentDirectory = here
sh.Run "cmd /c node """ & here & "\relay.js"" guard >> """ & here & "\.state\guard.log"" 2>&1", 0, False
