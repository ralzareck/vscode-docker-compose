/**
 * Shared helper for the plain-Node test suites: PASS/FAIL reporting plus the
 * common exit handling (`finish`).
 */
import chalk from 'chalk';

let failures = 0, success = 0;

/** 
 * Report one assertion result; failures are counted and cause a non-zero exit.
 * @param label The label for the assertion.
 * @param cond The condition to check.
 * @param extra Extra information to display.
 */
export function check(label: string, cond: boolean, extra?: unknown): void {
  console.log((cond ? ` => ${chalk.green('PASS')}` : ` => ${chalk.red('FAIL')}`), label);
  if (extra) {
    console.log(chalk.yellow(String(extra)).replace(/^/gm, "    "));
  }
  if (!cond) {
    failures++;
  } else {
    success++;
  }
}

/** 
 * Print the suite start message.
 * @param suite The name of the test suite.
 */
export function start(suite: string): void {
  console.log(''); // blank line to separate suites in the output
  console.log('=== ' + chalk.blue(`${suite}: STARTING`) + ' ===');
}

/** 
 * Print the suite summary line and exit non-zero if any check failed.
 * @param suite The name of the test suite.
 */
export function finish(suite: string): void {
  if (failures > 0) {
    console.log('=== ' + chalk.red(`${suite}: ${failures} FAILURES`) + ' ===');
    process.exit(1);
  } else {
    console.log('=== ' + chalk.green(`${suite}: ${success} SUCCESS`) + ' ===');
    failures = 0; // reset for the next suite
    success = 0; // reset for the next suite
  }
}