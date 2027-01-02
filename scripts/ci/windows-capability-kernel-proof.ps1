# Native coordinator owns credentials and cleanup. Kill/disposal is failed proof.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:TUARI_DISPOSABLE_CAPABILITY_PROOF -ne '1') {
  throw 'Capability kernel proof requires explicit disposable hosted Windows opt-in.'
}
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Bounded asynchronous stream cleanup requires installed PowerShell 7.' }
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
Set-Location -LiteralPath $repo
$attempt = Join-Path $env:RUNNER_TEMP ('tuari-capability-result-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $attempt -ErrorAction Stop | Out-Null
# Set before launch so a failed/timed-out step still exposes only its unique
# synthetic directory to the failure-only sanitizer (never a raw upload).
if ($attempt.Contains("`n") -or $attempt.Contains("`r")) { throw 'Invalid attempt path.' }
[IO.File]::AppendAllText($env:GITHUB_OUTPUT, "diagnostics-directory=$attempt`n")
function New-ExclusiveLog([string]$Name) {
  # Buffer size 1 disables managed buffering. WriteThrough preserves completed
  # writes even if a descendant holds a pipe past our remaining drain budget.
  return [IO.FileStream]::new((Join-Path $attempt $Name), [IO.FileMode]::CreateNew,
    [IO.FileAccess]::Write, [IO.FileShare]::Read, 1,
    ([IO.FileOptions]::Asynchronous -bor [IO.FileOptions]::WriteThrough))
}
$stdoutFile = New-ExclusiveLog 'stdout.log'
$stderrFile = New-ExclusiveLog 'stderr.log'
$killOut = $null; $killErr = $null; $killer = $null
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = (Get-Command cargo -CommandType Application -ErrorAction Stop).Source
$start.Arguments = 'test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib trusted_portable_root::capability_coordinator::kernel_matrix::required_capability_kernel_proof -- --exact --ignored --nocapture'
$start.WorkingDirectory = $repo
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.CreateNoWindow = $true
$process = [Diagnostics.Process]::new()
$process.StartInfo = $start
$settle = $null
$tasks = [Collections.Generic.List[Threading.Tasks.Task]]::new()
function Remaining-ReapMilliseconds {
  return [int][Math]::Max(0, 5000 - $settle.ElapsedMilliseconds)
}
$timedOut = $false; $drained = $false; $closeComplete = $false
$nativeReaped = $false; $killStarted = $false; $killReaped = $false; $killExit = $null
try {
  if (-not $process.Start()) { throw 'Unable to start exact native proof.' }
  # Start durable partial logging immediately, not after process completion.
  $tasks.Add($process.StandardOutput.BaseStream.CopyToAsync($stdoutFile))
  $tasks.Add($process.StandardError.BaseStream.CopyToAsync($stderrFile))
  $timedOut = -not $process.WaitForExit(150000)
  # One 5s budget limits timed waits for reap, pipe drain and async close.
  # Synchronous process startup and filesystem calls are not preemptible here;
  # the existing three-minute hosted CI step is the outer containment boundary.
  $settle = [Diagnostics.Stopwatch]::StartNew()
  if ($timedOut) {
    $killOut = New-ExclusiveLog 'owned-timeout-reap.stdout.log'
    $killErr = New-ExclusiveLog 'owned-timeout-reap.stderr.log'
    $killStart = [Diagnostics.ProcessStartInfo]::new()
    $killStart.FileName = Join-Path $env:SystemRoot 'System32/taskkill.exe'
    $killStart.Arguments = "/PID $($process.Id) /T /F"
    $killStart.UseShellExecute = $false
    $killStart.RedirectStandardOutput = $true
    $killStart.RedirectStandardError = $true
    $killStart.CreateNoWindow = $true
    $killer = [Diagnostics.Process]::new()
    $killer.StartInfo = $killStart
    try {
      $killStarted = $killer.Start()
      if ($killStarted) {
        $tasks.Add($killer.StandardOutput.BaseStream.CopyToAsync($killOut))
        $tasks.Add($killer.StandardError.BaseStream.CopyToAsync($killErr))
        $tasks.Add($killer.WaitForExitAsync())
      }
    } catch { $killStarted = $false }
  }
  $tasks.Add($process.WaitForExitAsync())
  try { $drained = [Threading.Tasks.Task]::WhenAll($tasks.ToArray()).Wait((Remaining-ReapMilliseconds)) } catch { $drained = $false }
  $nativeReaped = $process.HasExited
  if ($killStarted) { $killReaped = $killer.HasExited; if ($killReaped) { $killExit = $killer.ExitCode } }
  if ($killStarted -and -not $killReaped) { try { $killer.Kill() } catch {} }
  # No GetResult/ReadToEnd or second deadline when descendant pipes remain open.
  # Closing read ends cancels pending copies; completed bytes already reside in logs.
  try { $process.StandardOutput.BaseStream.Dispose(); $process.StandardError.BaseStream.Dispose() } catch {}
  if ($killStarted) { try { $killer.StandardOutput.BaseStream.Dispose(); $killer.StandardError.BaseStream.Dispose() } catch {} }
  $closes = [Collections.Generic.List[Threading.Tasks.Task]]::new()
  foreach ($stream in @($stdoutFile, $stderrFile, $killOut, $killErr)) {
    if ($null -ne $stream) { $closes.Add($stream.DisposeAsync().AsTask()) }
  }
  try { $closeComplete = [Threading.Tasks.Task]::WhenAll($closes.ToArray()).Wait((Remaining-ReapMilliseconds)) } catch { $closeComplete = $false }
  $receipt = [ordered]@{
    launcherTimedOut = $timedOut; nativeReaped = $nativeReaped
    nativeExit = if ($nativeReaped) { $process.ExitCode } else { $null }
    ownedKillStarted = $killStarted; ownedKillReaped = $killReaped; ownedKillExit = $killExit
    streamsDrained = $drained; streamCloseComplete = $closeComplete
    sharedReapBudgetMs = 5000; sharedReapElapsedMs = $settle.ElapsedMilliseconds
    budgetScope = 'timed-waits-only'; synchronousStartupBounded = $false
    outerContainment = 'hosted-CI-step-three-minutes-not-cleanup-proof'
    partialLogs = 'stdout.log,stderr.log'; cleanupProvedByLauncher = $false
  }
  $receiptFile = New-ExclusiveLog 'launcher-result.json'
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($receipt | ConvertTo-Json))
    $receiptFile.Write($bytes, 0, $bytes.Length)
  } finally { $receiptFile.Dispose() }
  if ($timedOut) {
    # Partial stream files and receipt exist BEFORE exit124, even incomplete drain.
    'CAPABILITY_KERNEL_COORDINATOR_TIMEOUT cleanup-unproved-disposal-required' | Write-Error -ErrorAction Continue
    exit 124
  }
  if ($nativeReaped) { $code = $process.ExitCode } else { $code = 1 }
  if (-not $nativeReaped -or -not $drained -or -not $closeComplete) {
    if ($code -ne 0) { exit $code }
    throw 'Native exit or log drain incomplete; inspect partial logs and receipt.'
  }
  $out = [IO.File]::ReadAllText((Join-Path $attempt 'stdout.log'))
  $err = [IO.File]::ReadAllText((Join-Path $attempt 'stderr.log'))
  Write-Output $out
  Write-Output $err
  if ($out -match 'CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY' -or $err -match 'CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY') { exit 125 }
  if ($code -ne 0) { exit $code }
  if ($out -notmatch 'test result: ok\. 1 passed; 0 failed; 0 ignored;' -or
      $err -notmatch 'CAPABILITY_AAP_CASE appcontainer=false aap_control_allowed=true user_only_allowed=true lpac_flag=not_queried installed_lpac=not_tested' -or
      $err -notmatch 'CAPABILITY_AAP_CASE appcontainer=true aap_control_allowed=true user_only_allowed=false lpac_flag=not_queried installed_lpac=not_tested' -or
      $out -notmatch 'CAPABILITY_KERNEL_APPCONTAINER_COMPLETE own-ordinary own-capability foreign-ordinary-denied foreign-same-capability-denied wrong-capability-denied controls-preserved profiles-accounts-cleaned owned_user_handles_released=true namespace_absence=not_proven aap-read-observed lpac_flag=not_queried installed_lpac=not_tested') {
    throw 'Exact native matrix or cleanup completion missing.'
  }
} catch {
  if ($timedOut) {
    'CAPABILITY_KERNEL_COORDINATOR_TIMEOUT log-finalization-incomplete inspect-partial-files' | Write-Error -ErrorAction Continue
    exit 124
  }
  throw
} finally {
  # Dispose process resources without another unbounded wait. File streams above
  # are asynchronously closed; a missing drain/close is explicitly not acceptance.
  if ($null -ne $killer) { $killer.Dispose() }
  $process.Dispose()
  if ($null -eq $settle -or -not $closeComplete) {
    foreach ($stream in @($stdoutFile, $stderrFile, $killOut, $killErr)) {
      if ($null -ne $stream) { try { [void]$stream.DisposeAsync() } catch {} }
    }
  }
}
exit 0
