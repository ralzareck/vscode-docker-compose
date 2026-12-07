/**
 * Shared helper for the plain-Node test suites: PASS/FAIL reporting plus the
 * common exit handling (`finish`).
 */
import chalk from 'chalk';

let failures = 0;

/** Report one assertion result; failures are counted and cause a non-zero exit. */
export function check(label: string, cond: boolean, extra?: unknown): void {
  console.log((cond ? ` => ${chalk.green('PASS')}` : ` => ${chalk.red('FAIL')}`), label);
  if (extra) {
    console.log(chalk.yellow(String(extra)).replace(/^/gm, "    "));
  }
  if (!cond) {
    failures++;
  }
}

/** Print the suite start message. */
export function start(suite: string): void {
  console.log(''); // blank line to separate suites in the output
  console.log('=== ' + chalk.blue(`${suite}: STARTING`) + ' ===');
}

/** Print the suite summary line and exit non-zero if any check failed. */
export function finish(suite: string): void {
  if (failures > 0) {
    console.log('=== ' + chalk.red(`${suite}: ${failures} FAILURES`) + ' ===');
    process.exit(1);
  }
  console.log('=== ' + chalk.green(`${suite}: ALL-PASS`) + ' ===');
}