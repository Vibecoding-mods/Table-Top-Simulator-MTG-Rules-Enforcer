# Stops the hidden bridge started by tools\start-bridge.ps1 (the restart loop first, then node).
Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -like '*bridge-loop.cmd*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
# (the script named on its own: the loop starts it as `node ... bridge.js` from the bridge folder. Not `*bridge.js*`, which also
# matched `node tools/mutate-bridge.js` and every other mutate-...-bridge.js and killed a multi-hour mutation run)
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match '(^|[\s"\\/])bridge\.js(["\s]|$)' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
"bridge stopped"
