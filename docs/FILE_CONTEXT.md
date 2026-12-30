# 文件与多模态上下文

## 交互

- Add file 将文件保存在当前工作区的 `.vibeharness/attachments/`，聊天中传递路径。文件不加入 Git。常见图片也可直接作为视觉输入发送给支持视觉的模型。
- 输入 `@` 搜索工作区文件和目录。选中文件后保留可编辑的路径引用，并显示对应文件图标。
- `read` 支持 `modality=auto|text|image|both`。视觉输出需要支持视觉的模型。普通 Markdown、代码和技能文件只需传 `path`，需要分段时用 `offset/limit`（行号从 1 开始）。PDF 选页用 `pages`，新调用不要同时传入 `offset/limit`；旧版只带 `offset/limit` 的 PDF 调用仍兼容，同时传入时会忽略行分页参数。表格用 `sheet` 选工作表并以 `offset/limit` 分段。PDF 文本最多读取 20 页，视觉预览最多 8 页。工具结果默认折叠，展开后可查看文字和图像。
- 参数拼写错误会在读取前明确拒绝，并按 PDF、表格、普通文本或媒体类型给出可直接改用的调用示例；旧 `page_text_offset` 仍作为兼容输入处理，不会影响正确的续读契约。
- 结果不完整时，`read` 会返回不透明的 `continuation`。把它原样与同一 `path` 一起传回即可。PDF 长页续读会自动恢复正确页和文字位置；如果文件已更改，工具会要求重新读取。续读默认只返回文字，避免重复渲染页面。普通文件仍用 `offset/limit` 分段，不需要了解 PDF 内部偏移。
- PDF 可渲染页面，Office 可提取嵌入图像或按需生成页面预览。ODT/ODP 可读取结构化文字并提取嵌入的栅格图像，暂不提供完整页面排版渲染或按页选择。Excel 的工作表视觉读取沿工作簿关系提取选中表的图片，并生成行数据预览。视频可抽取画面。音频目前提供本地元数据。具体格式和资源上限以工具说明和返回结果为准。视频与音频处理需要本地媒体工具。
- 批量读取共享八张图像的额度。额度用完后继续返回后续文档的文字，并提示单独读取图像。
- PDF 文本缓存存放在 `VIBEHARNESS_HOME/cache/pdf`，最多 16 MiB 和 128 项。未配置应用目录的独立调用不写入磁盘缓存。视频临时文件使用应用临时目录并在读取结束后清理。视觉预览缓存仅保存在内存中。
- 桌面端优先使用安装目录下的 `.vibeharness/home`。可用 `VIBEHARNESS_HOME` 指定其他磁盘。Chromium 网络磁盘缓存默认限制为 64 MiB。测试临时文件放在项目的 `build/test-temp`。Windows 安装程序需要临时空间时优先使用安装包所在的非系统磁盘，也可设置 `VIBEHARNESS_INSTALLER_TEMP_DIR`。

## 设计参考

[Claude Code 的工作流文档](https://code.claude.com/docs/en/common-workflows)介绍路径引用与图片输入。[OpenAI 的 Codex 提示指南](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5.3-codex)介绍通过图像工具为模型提供本地图片。[OpenAI 的文件输入指南](https://developers.openai.com/api/docs/guides/file-inputs)说明 PDF 页面图像与文本的组合方式，以及表格的结构化读取。

VibeHarness 将路径引用和按需读取作为通用流程，模型支持视觉时再传送图像。文档解析在本地执行，避免每次发送都将完整文件复制到模型上下文。显式视觉读取会产生额外的处理时间和模型用量。
