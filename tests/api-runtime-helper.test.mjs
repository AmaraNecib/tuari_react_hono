import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../apps/desktop/src-tauri/src/commands/api_runtime.rs', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('const HELPER_STARTUP_CONTENT'), source.indexOf('fn assert_stopped'));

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
