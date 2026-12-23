# Provider-advertised reasoning capabilities

Reasoning controls are model capabilities, not a client-side taxonomy inferred from model IDs. The reusable model contract now carries the exact reasoning values and optional recommended value advertised by a provider. Discovery and configured provider profiles preserve that metadata through the router to desktop selectors. When a provider endpoint omits capability metadata for known GPT or DeepSeek models, `modelCapabilities.ts` supplies verified per-model tiers as a fallback while still preferring provider-advertised values; unknown models with no advertised levels continue to show the empty state in the UI.

This is a deliberate reusable kernel contract change: the model catalog is the shared boundary used by runtimes and clients, and capability metadata belongs with `ModelInfo` so every consumer can make the same decision.
