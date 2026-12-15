---
status: accepted
---

# A book's AI data lives in a synced sidecar, merged entry by entry

A book's AI data (Core values, your instructions, characters, locations, Creative lists and the scan mark) is kept in one sidecar file in the book folder, so it travels with the book through iCloud or Syncthing to every device, Pocket included. Only the device the book is being written on runs background scans, and when the sidecar is read it is merged entry by entry with what this device holds, so findings from either device are never lost. We chose this because the data describes the book rather than the device, Neo's rule is that books are plain files, and an author who switches from the Mac to the phone should see the same characters without paying for another full scan on a slow local model. The connection settings (endpoint, key, default model) are the opposite: they belong to the device and never enter the library.

## Considered options

- **Per device, outside the library.** No sync conflicts, but every device rescans the whole book and can disagree about the same book; hand edits made on one device would be missing on the other.
- **Last write wins on the whole file.** Simplest, but two devices scanning around the same time would silently drop one side's characters, and Neo's AGENTS.md forbids last-write-wins for the book's own files.

## Consequences

- The merge rule is part of the file format: every entry needs a stable id and an edit time, and an entry the author edited beats one a scan wrote.
- The sidecar must follow Neo's sync rules: written with `writeFileDurable`, never rewritten when nothing changed, and named through `libName()`.
