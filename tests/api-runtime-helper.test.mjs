import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../apps/desktop/src-tauri/src/commands/api_runtime.rs', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('const HELPER_STARTUP_CONTENT'), source.indexOf('fn assert_stopped'));

test('normal shutdown arrival timing shares the original deadline and never waits on reader locks', () => {
  const normal = source.slice(source.indexOf('fn normal_portable_runtime_stop_observes'), source.indexOf('fn portable_normal_shutdown_has_a_bounded_force_fallback'));
  const timing = readFileSync(new URL('../apps/desktop/src-tauri/src/commands/normal_shutdown_timing.rs', import.meta.url), 'utf8');
  assert.match(normal, /initialization_deadline = test_started \+ Duration::from_secs\(4\)/);
  assert.match(normal, /spawn_return_ms = test_started.elapsed\(\).as_millis\(\)/);
  assert.match(normal, /arrival_ms = test_started.elapsed\(\).as_millis\(\)/);
  assert.match(normal, /tx.send\(test_started.elapsed\(\).as_millis\(\)\)/);
  assert.match(normal, /phase_sender.try_send/);
  assert.match(normal, /stderr_capture.try_iter\(\).take\(16 \* 1024\)/);
  assert.doesNotMatch(normal.slice(0, normal.indexOf('let lock_path')), /\.lock\(/);
  assert.doesNotMatch(normal, /\.join\(\)/);
  assert.match(normal, /Duration::from_secs\(9\)/);
  assert.match(normal, /WORKER_EXIT_OBSERVED.*DB_CLOSE_CALLBACK/);
  assert.match(timing, /const LIMIT: usize = 512/);
  assert.match(timing, /receiver.try_iter\(\).take\(PHASES.len\(\)\)/);
  assert.match(timing, /fn actual_parser_bounds_split_duplicate_unknown_and_oversized_phase_lines/);
  assert.match(timing, /snapshot_to\(&mut std::io::stderr\(\), receiver, spawn, ready\)/);
  assert.match(timing, /let _ = writeln!/);
  assert.doesNotMatch(timing, /eprintln!|\.lock\(/);
  assert.match(timing, /fn broken_diagnostic_sink_does_not_unwind_or_bypass_next_owned_cleanup/);
  assert.match(timing, /ErrorKind::BrokenPipe/);
});

test('Unix test flock errors preserve policy and reveal only errno category and identity equality', () => {
  const lib = readFileSync(new URL('../apps/desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const classify = readFileSync(new URL('../apps/desktop/src-tauri/src/unix_flock_diagnostics.rs', import.meta.url), 'utf8');
  const lock = lib.slice(lib.indexOf('fn acquire_portable_instance_lock'), lib.indexOf('fn resolve_private_runtime_dir'));
  assert.match(lock, /let errno = std::io::Error::last_os_error\(\).raw_os_error\(\)/);
  assert.match(lock, /TUARI_TEST_FLOCK_FAILURE category=/);
  assert.match(lock, /This Portable data folder is already open in another process/);
  assert.doesNotMatch(lock, /LOCK_UN|sleep|retry/);
  assert.match(classify, /value == libc::EWOULDBLOCK \|\| value == libc::EAGAIN/);
  assert.match(classify, /fn actual_errno_classifier_distinguishes_contention_from_other_errors/);
  assert.match(source, /TUARI_TEST_FLOCK_REACQUIRE identity_known=\{\} same_identity=\{\}/);
});

test('helper uses anonymous bounded stderr channel without filesystem marker machinery', () => {
  assert.doesNotMatch(helper, /MarkerCleanup|marker_identity|rename_marker|pending|create_new|remove_file|read_to_string|STARTED_FILE|MARKER_ID/);
  assert.match(helper, /UnixStream::pair\(\)/);
  assert.match(helper, /reader.set_nonblocking\(true\)/);
  assert.match(helper, /CreatePipe\(&mut reader, &mut writer, std::ptr::null\(\), 0\)/);
  assert.match(helper, /PeekNamedPipe/);
  assert.match(helper, /bytes.len\(\).min\(available as usize\)/);
  assert.match(helper, /HELPER_FRAME_LIMIT: usize = 128/);
  assert.match(helper, /Ok\(Some\(0\)\) if received.as_slice\(\) == expected => Ok\(true\)/);
  assert.match(helper, /helper_frame_requires_complete_exact_name_nonce_and_pid/);
  assert.match(helper, /anonymous_helper_channel_is_nonblocking_and_transports_one_frame/);
  const cargo = readFileSync(new URL('../apps/desktop/src-tauri/Cargo.toml', import.meta.url), 'utf8');
  assert.match(cargo, /"Win32_System_Pipes"/);
});

test('only owned child inherits writer, stdout stays untouched and initialization remains bounded', () => {
  const child = helper.slice(helper.indexOf('fn child_with_lock'));
  assert.match(child, /\.stdout\(Stdio::piped\(\)\)\.stderr\(Stdio::from\(writer\)\)/);
  assert.ok(child.indexOf('command.spawn()') < child.indexOf('drop(command)'));
  assert.ok(child.indexOf('drop(command)') < child.indexOf('initialize_helper_with(&mut child'));
  assert.match(child, /helper_frame\(&nonce, child.id\(\)\)/);
  assert.match(child, /Duration::from_secs\(2\)/);
  assert.match(child, /configure_portable_lock_inheritance/);
  assert.doesNotMatch(child.slice(0, child.indexOf('fn publish_helper_stderr_frame')), /child.stdout.take|read_line|read_to_end|thread::spawn|\.join\(/);
  assert.match(child, /writer.flush\(\)/); assert.match(child, /drop\(writer\)/);
  assert.match(helper, /Ok\(Err\(error\)\) => \{ cleanup\(child\); Err\(error\) \}/);
  assert.match(helper, /resume_unwind\(payload\)/);
  assert.match(helper, /helper_eof_and_read_errors_dispatch_exact_cleanup/);
  assert.match(helper, /helper_wrong_frame_and_excess_dispatch_cleanup_without_acceptance/);
  assert.match(source.slice(source.indexOf('fn readiness_deadline_stops_a_live_child')), /Duration::ZERO, \|\| false/);
});
