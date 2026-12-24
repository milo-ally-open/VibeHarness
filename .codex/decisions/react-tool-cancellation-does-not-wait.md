# ReAct turn cancellation does not wait for tool promises

When the host aborts a user turn, the ReAct loop stops awaiting in-flight tool promises and ends the turn promptly. Every tool still receives the run `AbortSignal`; tools that implement cancellation can stop their work, while a tool that ignores the signal may finish its already-started operation in the background. The loop records pending calls as aborted and does not let that work hold the session lock or block the UI's stop action.

This is a reusable runtime behavior: turn cancellation should end the Agent orchestration independently of whether a tool plugin completes its cleanup promptly. It does not claim that arbitrary plugin side effects can be forcibly undone.
