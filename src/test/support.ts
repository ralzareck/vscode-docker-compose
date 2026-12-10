/**
 * Shared helper for the plain-Node test suites: PASS/FAIL reporting plus the
 * common exit handling (`finish`).
 */

/**
 * Minimal ANSI colouring (the suites only need four colours).
 * Honours NO_COLOR and FORCE_COLOR, and stays plain when stdout
 * is not a terminal (CI logs).
 */
const useColor = !process.env.NO_COLOR && (Boolean(process.env.FORCE_COLOR) || Boolean(process.stdout.isTTY));
const paint = (code: number) => (text: string): string => (useColor ? `\u001b[${code}m${text}\u001b[39m` : text);
const ansi = { red: paint(31), green: paint(32), yellow: paint(33), blue: paint(34) };

let failures = 0, success = 0;

/** 
 * Report one assertion result; failures are counted and cause a non-zero exit.
 * @param label The label for the assertion.
 * @param cond The condition to check.
 * @param extra Extra information to display.
 */
export function check(label: string, cond: boolean, extra?: unknown): void {
  console.log((cond ? ` => ${ansi.green('PASS')}` : ` => ${ansi.red('FAIL')}`), label);
  if (extra) {
    console.log(ansi.yellow(String(extra)).replace(/^/gm, "    "));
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
  console.log('=== ' + ansi.blue(`${suite}: STARTING`) + ' ===');
}

/** 
 * Print the suite summary line and exit non-zero if any check failed.
 * @param suite The name of the test suite.
 */
export function finish(suite: string): void {
  if (failures > 0) {
    console.log('=== ' + ansi.red(`${suite}: ${failures} FAILURES`) + ' ===');
    process.exit(1);
  } else {
    console.log('=== ' + ansi.green(`${suite}: ${success} SUCCESS`) + ' ===');
    failures = 0; // reset for the next suite
    success = 0; // reset for the next suite
  }
}