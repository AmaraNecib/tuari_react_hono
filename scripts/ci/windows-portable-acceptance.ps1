# Disposable hosted runner only. This script never creates accounts itself;
# the exact native parent owns scoped token launch and account cleanup.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:TUARI_DISPOSABLE_WINDOWS_ACCEPTANCE -ne '1') {
  throw 'Required Portable acceptance needs explicit disposable GitHub Windows opt-in.'
}
$repo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
Set-Location -LiteralPath $repo
$attemptLog = Join-Path $env:RUNNER_TEMP ("tuari-portable-acceptance-" + [Guid]::NewGuid().ToString('N') + '.log')
if (Test-Path -LiteralPath $attemptLog) { throw 'Refusing to overwrite acceptance output.' }
# Rust account group has a 45-second child deadline, a 5-second forced reap and
# a 60-second outer CI step. Do not retry this account group on failure.
& cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib trusted_portable_root::windows_acceptance::required_windows_native_acceptance -- --exact --ignored --nocapture *> $attemptLog
$nativeExit = $LASTEXITCODE
Get-Content -LiteralPath $attemptLog
if ($nativeExit -ne 0) { exit $nativeExit }
$output = Get-Content -LiteralPath $attemptLog -Raw
if ($output -notmatch 'test result: ok\. 1 passed; 0 failed; 0 ignored;' -or
    $output -notmatch 'WINDOWS_NATIVE_ACCEPTANCE_COMPLETE admitted-root cross-account-denial control-read owner-preservation path-oracles') {
  throw 'Native acceptance did not execute exactly one passing parent and its completion oracle.'
}
exit 0
