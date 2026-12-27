export function openExternalOnWindows(url: string): {
  command: string;
  args: string[];
} {
  return {
    // ShellExecute through Explorer hands the URL to the logged-in desktop's
    // registered browser. rundll32 can spawn successfully in a detached
    // process while failing to surface the browser window, leaving OAuth
    // callbacks waiting until timeout.
    command: "explorer.exe",
    args: [url],
  };
}
