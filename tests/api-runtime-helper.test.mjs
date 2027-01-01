import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const file = 'apps/desktop/src-tauri/src/commands/api_runtime.rs';
const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('fixture publication closes exclusive staging before kernel no-replace rename', () => {
  const publish = source.slice(source.indexOf('fn publish_helper_marker_file'), source.indexOf('fn marker_observation'));
  assert.match(publish, /create_new\(true\)/);
  assert.ok(publish.indexOf('file.write_all(') < publish.indexOf('drop(file)'));
  assert.ok(publish.indexOf('drop(file)') < publish.indexOf('before_publish('));
  assert.ok(publish.indexOf('before_publish(') < publish.indexOf('rename_marker_no_replace('));
  assert.match(source, /MoveFileExW\(source.as_ptr\(\), destination.as_ptr\(\), 0\)/);
  assert.match(source, /libc::RENAME_NOREPLACE/);
  assert.match(source, /libc::RENAME_EXCL/);
  assert.match(source, /helper_marker_is_invisible_until_completed_atomic_publication/);
  assert.match(source, /helper_marker_publication_never_overwrites_existing_paths/);
  assert.match(source, /helper_publication_failure_and_panic_remove_only_owned_staging/);
  assert.match(source, /parent_failure_guard_removes_owned_final_but_preserves_collision/);
  assert.match(source, /if self.matches\(path\)/);
  assert.match(source, /TUARI_LIFECYCLE_MARKER_ID/);
});

test('every initialization error or assertion panic cleans only its passed child', () => {
  const guard = source.slice(source.indexOf('fn initialize_helper_with'), source.indexOf('fn helper_marker_is_invisible'));
  assert.match(guard, /catch_unwind/);
  assert.match(guard, /Ok\(Err\(error\)\) => \{ cleanup\(child\); Err\(error\) \}/);
  assert.match(guard, /Err\(payload\) => \{ cleanup\(child\); std::panic::resume_unwind\(payload\) \}/);
  assert.match(source, /helper_read_error_cleans_exact_owned_resource_and_preserves_error/);
  assert.match(source, /helper_malformed_assertion_cleans_before_resuming_panic/);
  const child = source.slice(source.indexOf('fn child_with_lock'), source.indexOf('fn assert_stopped'));
  assert.match(child, /initialize_helper_with\(&mut child/);
  assert.match(child, /Duration::from_secs\(2\)/);
  assert.match(child, /assert_eq!\(content, HELPER_STARTUP_CONTENT/);
  assert.match(child, /stop_child_process\)/);
  assert.match(child, /configure_portable_lock_inheritance/);
  assert.match(source.slice(source.indexOf('fn readiness_deadline_stops_a_live_child')), /Duration::ZERO, \|\| false/);
});
