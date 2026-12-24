# User-turn activity boundary

The activity summary represents one complete Agent execution for a user message,
from its first reasoning event through tool calls and the final assistant reply.
Internal model requests are implementation details and must not create separate
summary cards. Timeline events are already assigned to conversation turns by
`turnIndex`; persisted transcript reconstruction uses user-message boundaries.
The UI therefore renders one expandable activity group per user turn and keeps
events in their chronological order.
