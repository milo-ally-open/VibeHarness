# Default Agent budgets are unlimited

Default child roles no longer impose token, tool-call, or deadline limits. The desktop showed “budget reached” without the user configuring a limit; built-in role defaults were the source. Main-run defaults had already been removed, so keeping role defaults would make child Agents stop unexpectedly and inconsistently.

Explicit limits configured in a workflow document or supplied by a caller remain supported. Delegation depth and concurrent-child controls are separate workflow safeguards and are unchanged.

This is a reusable runtime rule: absent an explicit workflow limit, a child Agent inherits the normal run lifetime and is not stopped by an invented budget. The child prompt now describes that behavior accurately.
