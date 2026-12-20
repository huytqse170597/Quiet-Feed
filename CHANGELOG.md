# Release notes

## 2.2.0

### Feed

- Recognize sponsored labels rendered through nested SVG references, including Vietnamese labels. Keep ordinary posts that mention ads in their text or comments.
- Filter dynamically loaded posts, side ads and Reels grids. Preserve the individual reel viewer, navigation, loading announcements and drafts when filters change.
- Start the DOM filter while the Facebook component integration initializes. Pause hidden video playback and recover after page navigation or replacement of the feed.

### Controls

- Rework the toolbar popup and settings for keyboard navigation, small viewports, dark mode and high contrast. Add a timed pause and show filter status for the current tab.
- Add per-item reveal and hide actions, scoped bulk edits, storage failure feedback and confirmation before resets, imports and tab reloads.
- Keep custom rules in the isolated script. Validate backups before writing and warn about unsupported legacy rules that stay out of exports.

### Video

- Give each player one control. Keep Reels preview links and their native menus clickable. Close stale menus when Facebook replaces a clip.
- Replace the previous WebAssembly bundle with local MP4 track copying through Mediabunny. Add progress, cancellation, a bounded retry and explicit handling for expired links, oversized files and missing tracks.
- Remove the WebAssembly execution exception from the manifest. Host and API permissions are unchanged.

### Verification

See [test coverage, comparisons and limitations](docs/verification.md).
