# Git commit detail

The desktop history view needs the selected commit's metadata and patch. Add a
read-only, workspace-scoped Git operation to the existing kernel Git module so
other clients can reuse the same validation and command execution conventions.
Accept only full object IDs and disable external diff and text conversion.
