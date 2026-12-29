export interface RuntimeArtifact {
  readonly url: string;
  readonly sha256: string;
}

type Target = "win32-x64" | "win32-arm64" | "linux-x64" | "linux-arm64" | "darwin-x64" | "darwin-arm64";
export type RuntimeTarget = Target;

export function linuxSandboxArtifact(target: RuntimeTarget): RuntimeArtifact | undefined {
  if (target !== "linux-x64" && target !== "linux-arm64") return undefined;
  const arch = target === "linux-x64" ? "amd64" : "arm64";
  return {
    url: `https://deb.debian.org/debian/pool/main/b/bubblewrap/bubblewrap_0.8.0-2+deb12u1_${arch}.deb`,
    sha256: arch === "amd64"
      ? "3cc9134a3286ad01a323dcd924ba123eb634cefaeec82d774257e06308aeaadb"
      : "d044ba1d7961d835669035fcd1e11121f1dc960a1a2e1c6489a93ea44e083557",
  };
}

const pythonHashes: Record<string, string> = {
  "x86_64-unknown-linux-gnu": "56bf8099cfcc3aac8dadcf2be53c48e5998d74cf5da600691dbf16be3f0b8f76",
  "aarch64-unknown-linux-gnu": "a6f558daf7d4e0e7017ad827a4f6bcc9e8fc4be0e42ddbbb3d13540c7a58d829",
  "x86_64-apple-darwin": "6b508822f5238451a5dcc52f07310b74aaa701ed963bba923cc7f4d24010cc21",
  "aarch64-apple-darwin": "734c2f197cf2464d18308458c32679f38f22f31a911f86193e0f04dd56400f33",
  "aarch64-pc-windows-msvc": "4c2a578f472ec4bb34289b4afc5b930f97224b8cb351c9fa3722b8d736895ca3",
  "x86_64-pc-windows-msvc": "191aaa9c725afad7570d24940268038823df7d14e0afbd25d1e23af0b99190a7",
};

const targets: Record<Target, { python: string; node: string; nodeHash: string; git: string; gitHash: string }> = {
  "win32-x64": { python: "x86_64-pc-windows-msvc", node: "win-x64", nodeHash: "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc", git: "", gitHash: "" },
  "win32-arm64": { python: "aarch64-pc-windows-msvc", node: "win-arm64", nodeHash: "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f", git: "windows-arm64", gitHash: "81ca7b488dd09fa1a6d034130ed567f9ab59f3bfbf3006a0f383f43d37641a09" },
  "linux-x64": { python: "x86_64-unknown-linux-gnu", node: "linux-x64", nodeHash: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937", git: "ubuntu-x64", gitHash: "ec5d29407d0cf0a0cbd00bbd89b79a91a8213c03581893fcc5e3709387c9ca19" },
  "linux-arm64": { python: "aarch64-unknown-linux-gnu", node: "linux-arm64", nodeHash: "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8", git: "ubuntu-arm64", gitHash: "6b6ee4dd181bc513d4a5b63be9ddfd11c629c870a6bcd4fa5485ab9348f6e8be" },
  "darwin-x64": { python: "x86_64-apple-darwin", node: "darwin-x64", nodeHash: "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272", git: "macOS-x64", gitHash: "4522e2bdcc52c8f205f5fe561d337a24fa0a16d190ac47eb85fcc09a5fdb9da4" },
  "darwin-arm64": { python: "aarch64-apple-darwin", node: "darwin-arm64", nodeHash: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14", git: "macOS-arm64", gitHash: "50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a" },
};

export function runtimeArtifacts(target: RuntimeTarget): Record<"python" | "node" | "git" | "pip", RuntimeArtifact> {
  const entry = targets[target];
  if (!entry) throw new Error(`Unsupported runtime target: ${target}`);
  const windowsX64 = target === "win32-x64";
  return {
    python: { url: `https://github.com/astral-sh/python-build-standalone/releases/download/20250723/cpython-3.13.5%2B20250723-${entry.python}-install_only.tar.gz`, sha256: pythonHashes[entry.python]! },
    node: { url: `https://nodejs.org/dist/v24.24.0/node-v24.24.0-${entry.node}.${target.startsWith("win32") ? "zip" : "tar.gz"}`, sha256: entry.nodeHash },
    git: windowsX64
      ? { url: "https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.1/PortableGit-2.56.0-64-bit.7z.exe", sha256: "eceb5e061aa90df2f69ddd3e90f0030e1b8037a7829934bc40e4be1caa1accc1" }
      : { url: `https://github.com/desktop/dugite-native/releases/download/v2.56.1-1/dugite-native-v2.56.1-43cd244-${entry.git}.tar.gz`, sha256: entry.gitHash },
    pip: { url: "https://files.pythonhosted.org/packages/29/a2/d40fb2460e883eca5199c62cfc2463fd261f760556ae6290f88488c362c0/pip-25.1.1-py3-none-any.whl", sha256: "2913a38a2abf4ea6b64ab507bd9e967f3b53dc1ede74b01b0931e1ce548751af" },
  };
}
