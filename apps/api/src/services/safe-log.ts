type LogContext = Record<string, string | number | boolean | null | undefined>;

/** Log only safe metadata and a bounded error message; never request bodies or workbook rows. */
export function logServerError(event: string, error: unknown, context: LogContext = {}): void {
  const details = error instanceof Error
    ? { errorName: error.name, errorMessage: error.message.slice(0, 500) }
    : { errorName: typeof error, errorMessage: String(error).slice(0, 500) };
  console.error(event, { ...context, ...details });
}
