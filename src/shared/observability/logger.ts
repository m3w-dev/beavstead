/** Minimal level-based logger contract shared across runtimes. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
