import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatCoverageSummary, validateCoverageReports } from './api-coverage-report.mjs';

function parseArgs(args) {
  const options = {};
  let separator = args.indexOf('--');
  if (separator < 0) throw new Error('usage: api-coverage-run.mjs --api-root <path> --coverage-dir <path> -- <test command> [args...]');
  const optionArgs = args.slice(0, separator);
  const command = args.slice(separator + 1);
  for (let index = 0; index < optionArgs.length; index += 2) {
    const key = optionArgs[index];
    if (!['--api-root', '--coverage-dir'].includes(key) || !optionArgs[index + 1] || options[key]) {
      throw new Error(`invalid argument: ${key ?? ''}`);
    }
    options[key] = optionArgs[index + 1];
  }
  if (!options['--api-root'] || !options['--coverage-dir'] || command.length === 0) {
    throw new Error('usage: api-coverage-run.mjs --api-root <path> --coverage-dir <path> -- <test command> [args...]');
  }
  return {
    apiRoot: resolve(options['--api-root']),
    coverageDir: resolve(options['--coverage-dir']),
    command: command[0],
    commandArgs: command.slice(1),
  };
}

export function runCoverage({ apiRoot, coverageDir, command, commandArgs }, { env = process.env } = {}) {
  const test = spawnSync(command, commandArgs, { cwd: process.cwd(), env, stdio: 'inherit' });
  if (test.error) throw new Error(`API coverage test command failed to start: ${test.error.message}`);
  if (test.status !== 0) return test.status ?? 1;

  const report = validateCoverageReports({ apiRoot, coverageDir });
  const summary = formatCoverageSummary(report);
  console.log(summary);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCoverage(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`API coverage run failed: ${error.message}`);
    process.exitCode = 1;
  }
}
