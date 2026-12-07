# Changelog

## 1.1.0

- `vm_fetch_dump` now copies only the newest minidump by default; pass `full: true` to also copy
  `MEMORY.DMP`. vmrun copies about 2 MB/s, so a multi-GB kernel dump took most of an hour and
  exceeded the old fixed 30-minute limit. The full-dump limit is now `timeout_s` (default 2 hours).
- `vm_fetch_dump` deletes a partially copied dump when a copy fails or times out.
- `vm_fetch_dump` found no minidumps on some guests ("The filename or extension is too long"); the
  listing now runs through the same script runner as `vm_exec`.

## 1.0.0

- First release.
