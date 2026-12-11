/**
 * Write a configuration failure to stderr and exit once the write flushes.
 *
 * `process.exit` cannot run immediately after `process.stderr.write`: pipe
 * writes are asynchronous, so exiting synchronously can truncate the line
 * exactly where Docker captures it. The callback runs after the write drains.
 * The returned promise never settles, so awaiting it blocks further boot work.
 */
export function exitOnConfigError(detail: string): Promise<never> {
  return new Promise<never>(() => {
    process.stderr.write(`[beavstead] invalid configuration: ${detail}\n`, () => {
      process.exit(1);
    });
  });
}
