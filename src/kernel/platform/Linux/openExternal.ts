export function openExternalOnLinux(url: string): {
  command: string;
  args: string[];
} {
  return { command: "xdg-open", args: [url] };
}
