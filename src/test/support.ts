/**
 * Shared helper for the plain-Node test suites: PASS/FAIL reporting plus the
 * common exit handling (`finish`).
 */
let failures = 0;

/** Report one assertion result; failures are counted and cause a non-zero exit. */
export function check(label: string, cond: boolean, extra?: unknown): void {
  console.log((cond ? 'PASS' : 'FAIL'), label, extra || '');
  if (!cond) {
    failures++;
  }
}

/** Print the suite summary line and exit non-zero if any check failed. */
export function finish(suite: string): void {
  if (failures > 0) {
    console.log(`FAILURES: ${failures}`);
    process.exit(1);
  }
  console.log(`${suite}: ALL-PASS`);
}
