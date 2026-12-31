# Run the workflow checks in a disposable VS Code profile.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$exe = Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'
if (!(Test-Path -LiteralPath $exe)) {
    $exe = Join-Path $env:ProgramFiles 'Microsoft VS Code\Code.exe'
}
$root = Join-Path $env:TEMP ('cr-live-' + [guid]::NewGuid())
Write-Output $root
$env:CODERUN_TEST_WORKSPACE = Join-Path $root 'workspace'
$env:CODERUN_TEST_RESULT = Join-Path $root 'result.log'
$env:USERPROFILE = Join-Path $root 'home'
$env:HOME = $env:USERPROFILE
New-Item -ItemType Directory -Path $env:CODERUN_TEST_WORKSPACE,$env:USERPROFILE,"$root\profile\User","$root\extensions" | Out-Null
'ok' | Set-Content "$root\workspace\fixture.txt"
'{"coderun.enableStt":false,"coderun.preloadDictationModel":false,"telemetry.telemetryLevel":"off","update.mode":"none","workbench.startupEditor":"none"}' | Set-Content "$root\profile\User\settings.json"
$arguments = @(
    '--new-window', '--enable-precise-memory-info', '--js-flags=--expose-gc', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-extensions', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', '--disable-updates',
    ('--user-data-dir="' + $root + '\profile"'), ('--extensions-dir="' + $root + '\extensions"'),
    ('--extensionDevelopmentPath="' + $repo + '"'), ('--extensionTestsPath="' + $PSScriptRoot + '\workflows.cjs"'),
    ('"' + $env:CODERUN_TEST_WORKSPACE + '"')
)
$process = Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput "$root\out.log" -RedirectStandardError "$root\err.log"
# Retain the native handle so Windows PowerShell can read ExitCode after waiting.
$null = $process.Handle
if (!$process.WaitForExit(140000)) { throw "Timed out. Check $root" }
if (!(Test-Path $env:CODERUN_TEST_RESULT)) { throw "Host did not run. Check $root" }
Write-Output "VS Code exit $($process.ExitCode)"
Get-Content -Encoding UTF8 $env:CODERUN_TEST_RESULT
if (Select-String -Path "$root\err.log" -Pattern '\[EXTENSION\] Agent error:(?! Error: API Error \(HTTP 422 - Error\): Fixture interruption\s*$)|\[STORAGE\] Failed saving|\[RECOVERY\] Failed journal') {
    throw "Agent or persistence error. Check $root"
}
if ($process.ExitCode -ne 0 -or !(Select-String -Path $env:CODERUN_TEST_RESULT -Pattern '^PASS live host$')) {
    throw "Host checks failed. Check $root"
}
