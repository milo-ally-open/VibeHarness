export function windowsInstallerName(version: string, arch: string) {
  return `VibeHarness-Setup-r8-${version}-${arch}.exe`;
}

export function isWindowsInstaller(name: string) {
  return /^VibeHarness-Setup-r8-\d.*\.exe$/.test(name);
}
