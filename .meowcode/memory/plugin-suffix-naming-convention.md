---
description: Naming rule: drop redundant 'Plugin' suffixes from factory/export names; keep them on kernel plugin primitives
type: project
created: 2026-12-12
---
User-directed naming rule (2026-12-12): the codebase over-emphasized the word "Plugin", so redundant suffixes were removed from factory functions and exports — createToolCatalog, createSessionStore, createContextWindow, defineTools (and *PluginOptions → *Options); example exports read/write/edit/exec/spec/enhance/calculator/toolCatalog/sessionStore/contextWindow/chatGPTPlan/reactLoop. Genuine kernel plugin primitives keep the word: definePlugin, PluginDefinition, PluginRuntime, PluginFiber.
