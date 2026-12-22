# Plan mode returns a final chat plan

Plan mode is a reusable Agent runtime policy selected by the session's `plan` mode, not a workspace document workflow. It permits local read-only research tools and blocks mutations, shell commands, delegation, and approval requests. After research, the assistant writes the actionable Markdown plan directly in its final chat response.

This follows the product requirement that `/plan` produce one plan in the conversation and not create a separate `plans/` file, composer confirmation card, or inspector panel. `/goal` remains an execution mode that advances the requested work and reports verified completion.
