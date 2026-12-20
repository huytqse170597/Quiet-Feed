<p align="center"><img src="icons/icon-128.png" width="72" alt=""></p>

# Quiet Feed

Quiet Feed is a Manifest V3 extension for Facebook on desktop Chrome and Edge. Choose what to hide, see why a post disappeared and bring it back without reloading the feed.

[Release notes](CHANGELOG.md) · [Verification and benchmarks](docs/verification.md) · [Dark mode and custom filters](docs/images/filters.png)

<table>
  <tr>
    <td width="34%" valign="top"><img src="docs/images/popup.png" alt="Feed switches and the five-minute pause button"></td>
    <td width="66%" valign="top"><img src="docs/images/settings.png" alt="Settings navigation with filter descriptions and local counters"></td>
  </tr>
</table>

Screenshots show the packaged extension with sample activity in an isolated browser.

## Get started

Extract the ZIP and use **Load unpacked** in the browser’s extensions page with the folder containing `manifest.json`. Developers can load the repository root directly. To update an existing unpacked installation, keep the same folder, reload Quiet Feed and refresh Facebook once drafts are saved.

Open the toolbar icon or press **Alt+Q**. The sliders button opens all settings and activity. **Alt+Shift+Q** toggles Clean mode. Browser shortcuts can vary by profile.

- **Feed** hides sponsored posts and reels by default. Enable **Keep individual reels** to keep standalone clips while hiding recommendation shelves. Suggested posts are a separate opt-in filter.
- **Show post** reveals a hidden item. **Hide again** reverses that choice. **Clean mode** hides the action rows. **Pause 5 min** temporarily restores the feed and leaves privacy and video tools running.
- **Custom filters** accept keywords and simple expressions such as `/giveaway|raffle/`. Keywords ignore case and Vietnamese accents. The limit is 100 filters of up to 256 characters each. Rules run against the first 2,400 characters of post text.
- **Video** offers the files available for the current player. Separate MP4 tracks are combined locally, with a 256 MiB total input limit. Keep the progress tab open until the save completes. Live streams and protected tracks are unsupported. Only save media you have permission to use.
- **Appearance** follows the system by default. Selecting a theme can also update Facebook’s own theme when supported.
- **Privacy** controls for read receipts, typing indicators and story views start off. They are best effort. Encrypted chats and new Facebook formats can behave differently. Reload existing tabs after changing these options.

## Local data and recovery

The extension uses `storage` for preferences, counters, recent activity and temporary jobs. The last 100 activity entries can include author names, excerpts and post links. Clear them under **Activity**. Counters count filtering events and can increase again when a post is loaded on another visit.

**Export settings** saves switches, counters and supported custom filters as JSON. It excludes the theme, recent activity, temporary reveals and downloads. Imports require confirmation. Version 1 backups preserve current custom filters. Version 2 replaces the rule list, including skipped legacy entries.

Facebook access covers `www`, `web` and `m` layouts. Messenger access supports optional privacy controls. Facebook CDN access and `downloads` support media saves. Quiet Feed has no analytics endpoint or external processing service.

**Basic filters active** means DOM filtering is running. **Advanced filters active** indicates that Facebook component hooks are also responding. If the popup asks to reconnect, save any drafts before reloading affected tabs. Layouts vary by account and language.

## Development

Use Node.js 24 and npm. No compilation is needed to run the extension. For automated checks, install the browser in the project. In PowerShell run `$env:PLAYWRIGHT_BROWSERS_PATH = "0"` first. On macOS or Linux use `export PLAYWRIGHT_BROWSERS_PATH=0`.

```sh
npm ci
npx playwright install chromium --no-shell
npm run lint
npm test
npm run build
npm run test:extension
npm run test:styles
npm run benchmark
```

The build writes an unpacked directory, ZIP and SHA-256 file under `dist/`. Set `QF_CHROME_PATH` to use another compatible Chromium executable. The optional `npm run test:video-media` uses FFmpeg and ffprobe from PATH to generate and inspect a local sample after the build. These utilities are only needed for that test.

## Credits and licensing

The bundled [Mediabunny](https://github.com/Vanilagy/mediabunny) module is covered by [MPL-2.0](vendor/mediabunny/LICENSE). Its [notice](vendor/mediabunny/NOTICE.txt) identifies the corresponding source. The repository has no project-wide license. Check the rights to the project code before redistribution.

Quiet Feed is independent of Meta. Facebook and Messenger are trademarks of Meta Platforms, Inc.
