---
"cross-recorder": patch
---

Release partially opened tracks when recording setup fails so retries do not exhaust file handles or overwrite existing audio.
