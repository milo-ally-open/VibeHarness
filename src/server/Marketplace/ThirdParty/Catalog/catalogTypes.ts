export type ThirdPartySource = "clawhub" | "skillhub";
export type ThirdPartySourceFilter = ThirdPartySource | "all";

export type ThirdPartyItem = {
  readonly id: string;
  readonly type: "skill";
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: ThirdPartySource;
  readonly upstream: ThirdPartySource;
  readonly slug: string;
  readonly tags: readonly string[];
  readonly version: string;
  readonly entry: "";
  readonly entryKind: "dir";
  readonly downloads?: number;
  readonly updatedAt?: number;
  readonly iconUrl?: string;
  readonly author?: string;
};

export type ThirdPartyEntry = ThirdPartyItem & {
  readonly channel: "thirdparty";
  readonly installed: boolean;
  readonly managed: boolean;
  readonly installable: true;
};

export type ThirdPartyFile = {
  readonly path: string;
  readonly size: number;
  readonly sha256?: string;
};

export type ProviderPage = {
  readonly items: readonly ThirdPartyItem[];
  readonly nextCursor?: string;
};

export type ProviderDetail = {
  readonly item: ThirdPartyItem;
  readonly body?: string;
  readonly files: readonly ThirdPartyFile[];
};

export type ThirdPartyProvider = {
  readonly source: ThirdPartySource;
  list(query?: string, cursor?: string): Promise<ProviderPage>;
  detail(slug: string): Promise<ProviderDetail>;
  fetchFile(slug: string, path: string): Promise<string>;
};

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type ProviderOptions = {
  readonly fetch: FetchLike;
  readonly baseUrl: string;
  readonly retries: number;
  readonly wait: (milliseconds: number) => Promise<void>;
};
