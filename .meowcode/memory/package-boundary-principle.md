---
description: Package boundaries in kernel/ are defined by replaceability, not by mirroring MeowCode's layout
type: project
created: 2026-12-12
---
Package boundaries in kernel/ are defined by what a third party could replace at runtime, not by mirroring MeowCode's file-per-module layout (src/agent/*.ts). MeowCode's ~30 modules must not become ~30 packages. Decided 2026-12-12. The folder was renamed from packages/ to kernel/ on 2026-12-12; references (workspaces, tsconfig refs, example tsconfigs, test paths) all point at kernel/ now.
