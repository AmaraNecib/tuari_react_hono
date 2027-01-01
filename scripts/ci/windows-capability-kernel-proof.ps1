# This launcher never creates accounts/profiles itself. Only the live native
# coordinator owns credentials and cleanup. Catastrophic kill means failed proof.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:TUARI_DISPOSABLE_CAPABILITY_PROOF -ne '1') {
  throw 'Capability kernel proof requires explicit disposable hosted Windows opt-in.'
}
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
Set-Location -LiteralPath $repo
$attempt = Join-Path $env:RUNNER_TEMP ('tuari-capability-result-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $attempt -ErrorAction Stop | Out-Null
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = (Get-Command cargo -CommandType Application -ErrorAction Stop).Source
$start.Arguments = 'test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib trusted_portable_root::capability_coordinator::kernel_matrix::required_capability_kernel_proof -- --exact --ignored --nocapture'
$start.WorkingDirectory = $repo
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.CreateNoWindow = $true
$process = New-Object Diagnostics.Process
$process.StartInfo = $start
$code = 1
try {
  if (-not $process.Start()) { throw 'Unable to start exact native proof.' }
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  # Native probes share 90 seconds; 60 more is reserved for compilation dispatch,
  # reaping and explicit owning-identity cleanup. Never retry this account group.
  if (-not $process.WaitForExit(150000)) {
    & (Join-Path $env:SystemRoot 'System32/taskkill.exe') /PID $process.Id /T /F *> (Join-Path $attempt 'owned-timeout-reap.log')
    $reaped = $process.WaitForExit(5000)
    'CAPABILITY_KERNEL_COORDINATOR_TIMEOUT cleanup-unproved-disposal-required' | Write-Error -ErrorAction Continue
    exit 124
  }
  $code = $process.ExitCode
  $out = $stdout.GetAwaiter().GetResult()
  $err = $stderr.GetAwaiter().GetResult()
  [IO.File]::WriteAllText((Join-Path $attempt 'stdout.log'), $out)
  [IO.File]::WriteAllText((Join-Path $attempt 'stderr.log'), $err)
  Write-Output $out
  Write-Output $err
  if ($out -match 'CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY' -or $err -match 'CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY') {
    # No later action may call unresolved cleanup accepted. Job failure and this
    # disposable runner's retirement are containment, not account deletion proof.
    exit 125
  }
  if ($code -ne 0) { exit $code }
  if ($out -notmatch 'test result: ok\. 1 passed; 0 failed; 0 ignored;' -or
      $out -notmatch 'CAPABILITY_KERNEL_APPCONTAINER_COMPLETE own-ordinary own-capability foreign-ordinary-denied foreign-same-capability-denied wrong-capability-denied controls-preserved profiles-accounts-cleaned lpac-not-tested') {
    throw 'Exact native matrix or cleanup completion missing.'
  }
} finally {
  $process.Dispose()
}
exit 0
