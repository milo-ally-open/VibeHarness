# Workspace file attachments

## Context

Users need one file attachment entry point and reliable references to selected workspace files. The agent already reads bounded text, PDF and images, but Office files need format-aware extraction.

## Decision

Store uploaded files under the selected workspace's ignored `.vibeharness/attachments` directory and pass their workspace-relative paths as quoted mentions. Keep native image messages for supported image formats. Index workspace paths in the BFF for fuzzy selection. Read Office documents and spreadsheets locally with bounded extraction, sheet selection and row pagination. Reuse the existing video inspector for local video and inspect audio metadata with ffprobe.

## Alternatives and impact

Sending every binary directly to every provider would require incompatible provider-specific file APIs and additional data transfers. Extracting locally keeps the tool contract portable and lets users continue reading a saved file. Office conversion can lose layout and embedded media. Audio transcription requires a separate tool. Archive and output limits protect the runtime from excessive resource use.

## References

- [Codex remote engineering workflows](https://developers.openai.com/blog/mastering-codex-remote-for-engineering)
- [Claude Code workflows](https://code.claude.com/docs/en/common-workflows)
- [Gemini Files API](https://ai.google.dev/api/files)
