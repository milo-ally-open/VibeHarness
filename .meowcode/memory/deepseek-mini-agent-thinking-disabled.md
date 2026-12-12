---
description: Why the deepseek-mini-agent example sends thinking disabled instead of using reasoning mode
type: project
created: 2026-12-12
---
The examples/deepseek-mini-agent example deliberately sends `thinking: {type:"disabled"}` to the DeepSeek API. Reason: when tools are present DeepSeek requires the historical `reasoning_content` to be echoed back in the conversation, but the kernel's `ConversationMessage` contract has no field for it (the known P1 contract gap from the earlier review). Enabling thinking therefore awaits a `ConversationMessage` extension; the example's README documents this as the intended extension direction.
