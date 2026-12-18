# Keep memory extraction outside the visible turn

The ReAct loop previously awaited memory extraction and final compaction warmup
before emitting `done`. A slow provider could leave the composer in a false
“Agent processing” state after the final answer. Memory extraction also
appended its maintenance notice as a normal user message, so synthetic content
could appear in the transcript. Both maintenance operations now run as acquired
background operations; a memory notice is held per session and injected into
the next model context without changing visible session messages. This
reusable runtime behavior aligns with MeowCode's background memory extraction
and pending-notice handling.

Verified with the focused ReAct regression test in
`src/kernel/loop/ReAct/react.test.ts`.
