export interface PluginManifestEntry {
  readonly name: string;
  readonly version?: string;
  readonly enabled?: boolean;
  readonly config?: unknown;
  readonly dependsOn?: readonly string[];
}

export interface PluginManifest {
  readonly plugins: readonly PluginManifestEntry[];
}
