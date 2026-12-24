# Windows atomic memory writes

Atomic persistence now retries transient Windows sharing and permission errors during temporary-file creation and replacement. The retry is bounded and preserves the original error when access remains denied. Temporary files are created exclusively in the destination directory and are cleaned up only after this writer owns them.

Memory directory creation tolerates concurrent desktop servers creating the same directory and rechecks its type and containment. User memory stays in its configured home directory. No project files or existing memories are moved or overwritten as a fallback.

This reusable persistence behavior applies to kernel state writers that already use atomic persistence. Permanent operating-system denials still require the directory permissions to be corrected.
