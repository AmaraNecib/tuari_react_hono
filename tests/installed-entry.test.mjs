import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const installed = readFileSync(new URL('../apps/api/src/installed-entry.ts', import.meta.url), 'utf8');
const entry = readFileSync(new URL('../apps/api/src/index.ts', import.meta.url), 'utf8');

test('installed composition root has no retired Portable stdin, socket or announcement protocol', () => {
  assert.doesNotMatch(installed, /portable-listener|PortableListener|portableListener|waitForPortableStartupGate|TUARI_PORTABLE|process.stdin|configSource/);
  assert.match(installed, /createAppConfig\(process.env\)/);
  assert.match(installed, /const server = serve\(/);
  assert.match(installed, /port: config.port/);
  assert.match(installed, /hostname: config.host/);
});

test('supported entry returns from installed branch before Portable application provisioning', () => {
  const branch = entry.match(/if \(process.env.TUARI_PORTABLE_RUNTIME !== "1"\) \{([\s\S]*?)\n  \}/);
  assert.ok(branch);
  assert.match(branch[1], /await import\("\.\/installed-entry"\);\s*return;/);
  assert.equal((entry.match(/import\("\.\/installed-entry"\)/g) ?? []).length, 1);
  const portable = entry.slice(entry.indexOf(branch[0]) + branch[0].length);
  assert.doesNotMatch(portable, /installed-entry/);
  assert.ok(portable.indexOf('await startPortableBootstrap(') < portable.indexOf('import("./portable-application")'));
  assert.match(portable, /await startPortableApplication\(session, listener\)/);
});

test('installed health-gated backup, dependencies, observability and graceful shutdown remain wired', () => {
  for (const fragment of ['createRuntimeSink()', 'installRuntimeEvents(eventSink)', 'createSupportedInvoiceSettlementAppDependencies({}, config)', 'createStartupBackup(appDependencies.backupService)', 'startupBackup.onHealthServed()', 'startupBackup.onServerListening()', 'close: appDependencies.close', 'server.close(() => resolve())']) assert.ok(installed.includes(fragment));
  assert.match(installed, /pathname === "\/health"/);
  assert.match(installed, /installShutdownHook\(/);
  assert.match(installed, /main\(\).catch/);
});
