# Shelf Reader stabilization contract

This contract freezes the current feature set while the reader is stabilized. A stabilization pass is complete when every invariant below is covered, the required suite passes, the deployed container is healthy, and there are no known P0 or P1 defects.

## Reader interaction invariants

- A mouse click or touch tap in the left and right page regions turns exactly one page.
- A horizontal touch swipe turns one page in the expected direction.
- Vertical gestures, multi-touch gestures, text selection, links, form controls, media, and editable content are not treated as page turns.
- EPUB input is connected through the rendition content lifecycle and remains active after rendering, resizing, theme changes, and reloads.
- Paper, sepia, and dark themes update both reader chrome and rendered EPUB text/background colors.
- Font size remains within 80–250%, persists across reloads, and does not prevent position restoration.

## Progress invariants

- The current CFI is eligible for persistence before percentage locations finish generating.
- Backward navigation or layout reflow can update the current resume CFI without reducing the durable furthest-reached CFI.
- Opening behind the furthest-reached CFI offers an explicit jump back to that checkpoint.
- A failed disk write is never acknowledged as durable; retrying the identical revision performs another write.
- Saves from one page are ordered and idempotent.
- A save based on an older global position version cannot overwrite another page or device's newer position.
- A 409 position or EPUB-version conflict clears the local pending write, refreshes the library, and reopens the server's latest position.
- Replacing an EPUB invalidates incompatible progress; changing timestamps without changing content does not.
- Persisted data is written atomically, malformed data is quarantined, and write failures do not poison later saves.

## Library and API invariants

- Library scanning is recursive, bounded, single-flight, and tolerant of files disappearing mid-scan.
- Unknown API routes return JSON 404 responses; malformed JSON returns a JSON 400 response.
- EPUB files are served read-only and progress updates are validated against the current content fingerprint.
- Embedded EPUB covers are preferred and never trigger an internet lookup.
- Internet cover results, explicit selections, and removals persist in `DATA_DIR`; removing a cover suppresses automatic lookup.
- Remote cover traffic is server-side, rate-limited, size-bounded, and restricted to generated Open Library cover identifiers.
- Cover lookup failure never prevents the library from loading or a book from opening.

## Acceptance commands

```sh
npm run test:stabilization
docker compose up -d --build --wait
```

`test:stabilization` requires Chromium and includes a generated EPUB exercised in a real browser. It verifies embedded cover display/removal/restoration, trusted mouse page clicks, touch taps, horizontal swipes, theme round-trips, the 250% font limit, and reload restoration. The remaining tests cover cover extraction and caching, provider safety, scanner races, persistence faults, same-page ordering, cross-device conflicts, corrupt storage, and HTTP error behavior.

## Stop criteria

- Required stabilization suite passes without skips.
- JavaScript syntax checks and `git diff --check` pass.
- The rebuilt container reports healthy.
- No known P0 or P1 finding remains within the frozen feature set.

Further low-severity improvements are tracked as normal follow-up work rather than reopening an unbounded review/fix cycle.
