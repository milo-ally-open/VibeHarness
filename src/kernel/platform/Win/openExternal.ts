export function openExternalOnWindows(url: string): {
  command: string;
  args: string[];
} {
  return {
    command: "rundll32.exe",
    args: ["url.dll,FileProtocolHandler", url],
  };
}
