const TRANSIENT_WINDOWS_FILE_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_DELAYS_MS = [40, 100, 200, 400, 800] as const;

/** Retry Windows file sharing and scanner conflicts without hiding permanent errors. */
export async function retryWindowsFileOperation<T>(
  operation: () => Promise<T>,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<T> {
  const platform = options.platform ?? process.platform;
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error
        ? error.code : undefined;
      const delay = RETRY_DELAYS_MS[attempt];
      if (platform !== "win32" || typeof code !== "string"
        || !TRANSIENT_WINDOWS_FILE_ERRORS.has(code) || delay === undefined) throw error;
      await wait(delay);
    }
  }
}
