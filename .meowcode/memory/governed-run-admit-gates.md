---
description: Mutating tools require admit() first; each lane must clear G4 implement / G5 review / G6 verify
type: project
created: 2026-12-12
---
This workspace runs work under a governance gate: mutating tools stay locked until `admit` is called with a tier (T0/T1/T2), a task_shape, and lanes. Each lane then goes G4 implement (implementer subagent) → G5 independent review (reviewer subagent) → G6 verification (verifier subagent running only the mandatory commands, all exit 0). A lane may not be declared complete on self-run checks — G6 must be executed by the verifier role. Work is organized as lanes: kernel-contracts, runtime-policies, bundle-port.
