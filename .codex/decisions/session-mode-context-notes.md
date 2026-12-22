# Keep plan and goal mode instructions in hidden session context

Plan and goal mode instructions used to be appended to the system instructions
for every model request. The MeowCode runtime persists mode instructions as an
in-history context note, which keeps the system prefix stable across a mode
switch and restores the note if context compaction removes it.

VibeHarness now stores mode instructions as metadata-marked developer messages
in the session context. They are excluded from the visible chat session
response, and are restored by the ReAct loop when absent. Plan mode keeps the
VibeHarness-specific final-answer contract: it remains read-only and returns
the plan directly in chat without creating a plan document. Goal mode retains
the root `admit`/`update_plan` flow and the separate child-session contract.

Focused coverage is in `src/kernel/context/Sessions/sessionModeContext.test.ts`,
`src/kernel/loop/ReAct/react.test.ts`, and
`src/client/desktop/Chat/messageTimeline.spec.ts`.
