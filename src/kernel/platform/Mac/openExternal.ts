export function openExternalOnMacOS(url: string): {
  command: string;
  args: string[];
} {
  return { command: "open", args: [url] };
}
