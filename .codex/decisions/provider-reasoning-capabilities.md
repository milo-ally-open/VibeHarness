# Provider-advertised reasoning capabilities

Reasoning controls are model capabilities, not a client-side taxonomy inferred from model IDs. The reusable model contract now carries the exact reasoning values and optional recommended value advertised by a provider. Discovery and configured provider profiles preserve that metadata through the router to desktop selectors. When a provider omits capability metadata, the UI reports that the model has no advertised levels instead of fabricating choices.

This is a deliberate reusable kernel contract change: the model catalog is the shared boundary used by runtimes and clients, and capability metadata belongs with `ModelInfo` so every consumer can make the same decision.
