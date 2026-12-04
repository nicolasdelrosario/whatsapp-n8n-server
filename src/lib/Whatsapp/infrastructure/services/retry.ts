export type RetryOptions = {
  maxRetries: number;
  delayMs: number;
  shouldRetry: (error: unknown) => boolean;
};

export async function withRetries<T>(
  operation: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= options.maxRetries || !options.shouldRetry(error)) {
        throw error;
      }

      if (options.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
    }
  }
}
