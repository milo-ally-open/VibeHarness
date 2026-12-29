# Workspace file attachments

## Context

Users need one file attachment entry point and reliable references to selected workspace files. The agent already reads bounded text, PDF and images, but Office files need format-aware extraction.

## Decision

Store uploaded files under the selected workspace's ignored `.vibeharness/attachments` directory and pass their workspace-relative paths as quoted mentions. Keep native image messages for supported image formats. Index workspace paths in the BFF for fuzzy selection. Read Office documents and spreadsheets locally with bounded extraction, sheet selection and row pagination. Reuse the existing video inspector for local video and inspect audio metadata with ffprobe.

## Alternatives and impact

Sending every binary directly to every provider would require incompatible provider-specific file APIs and additional data transfers. Extracting locally keeps the tool contract portable and lets users continue reading a saved file. Office conversion can lose layout and embedded media. Audio transcription requires a separate tool. Archive and output limits protect the runtime from excessive resource use.

PDF page selection and text pagination can be used together. The read tool applies offset and limit to extracted PDF lines, and ignores selectors irrelevant to a file format. This keeps generic agent calls usable while retaining page and sheet selection. The batch reader uses the same behavior and respects its shared output budget.

For vision-capable models, Read also renders selected PDF pages and extracts embedded raster images from DOCX files. The original text remains available alongside the images. Labels identify the source page or archive entry and are preserved in tool results and saved sessions for the desktop preview. Text-only models and explicit `include_images=false` skip visual processing. Rendering uses PDF.js and the platform-specific native builds of `@napi-rs/canvas`, loaded on demand. A bounded in-memory cache avoids rendering identical PDF requests repeatedly. Page, image, archive and size limits bound resource use. Unsupported Word media is reported. DOCX extraction preserves embedded images without reproducing full page layout. Rendering failures leave the text available.

The image attachment contract gains an optional display label. Provider adapters continue to send the image data using their existing multimodal formats. The desktop reuses the tool image gallery with an enlarged preview and restores labels when reopening a session.

Read exposes `modality=auto|text|image|both`. Auto chooses inexpensive text for source and tables, image input for raster files, and text plus visual previews for supported documents and videos when the model supports vision. Explicit image output requires vision. PDF pages are rendered locally. Office auto mode extracts embedded raster images, while explicit visual mode attempts local page rendering and reports layout differences or falls back to extracted media. A selected spreadsheet tab uses a generated preview of its extracted rows. Source and delimited text previews are generated locally. Audio currently returns metadata only. No document or font is sent to a conversion service.

Video sampling uses a single decode for short clips and seeks to a bounded set of timestamps for long clips. Image resizing uses header dimensions to bypass unnecessary decoding and falls back to a bounded local renderer when the desktop host is unavailable. Batch visual reads share an eight-image cap. Tool results start collapsed, and expanding a result reveals its text and labeled images or frames. Preview enlargement remains available from the expanded gallery.

## References

- [Codex remote engineering workflows](https://developers.openai.com/blog/mastering-codex-remote-for-engineering)
- [OpenAI file input processing](https://developers.openai.com/api/docs/guides/file-inputs)
- [Claude Code workflows](https://code.claude.com/docs/en/common-workflows)
- [Gemini Files API](https://ai.google.dev/api/files)
