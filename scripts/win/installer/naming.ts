export function windowsInstallerName(version: string, arch: string) {
  return `VibeHarness-Setup-r7-${version}-${arch}.exe`;
}

export function isWindowsInstaller(name: string) {
  return /^VibeHarness-Setup-r7-\d.*\.exe$/.test(name);
}
