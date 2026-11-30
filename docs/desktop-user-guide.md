# Flucto desktop — install and usage guide

This guide is for people who install Flucto and want to search, queue and save
media. For the full feature list see the [README](../README.md); for how each
site behaved during the last audit see
[video-source-audit-2026-12-01.md](video-source-audit-2026-12-01.md).

## 1. Install and first start

| Platform | File | Notes |
| --- | --- | --- |
| Windows 10/11 x64 | `Flucto-<version>-x64-setup.exe` | Run the setup, launch from the Start menu. |
| macOS (Intel + Apple Silicon) | `Flucto-<version>-universal.dmg` | Builds are unsigned: approve the app in **Privacy & Security** once. |
| Linux x64 | `Flucto-<version>-x86_64.AppImage` | `chmod +x`, then run it. Without FUSE: `./Flucto-<version>-x86_64.AppImage --appimage-extract-and-run`. |

Releases bundle `yt-dlp`, `ffmpeg` and `ffprobe` for the platform they were
built on, so no separate install is needed.

Flucto also keeps a writable copy of those binaries in a managed folder, used
when it refreshes `yt-dlp`:

- Windows: `%LOCALAPPDATA%\Flucto\bin`
- macOS: `~/Library/Application Support/Flucto/bin`
- Linux: `~/.local/share/flucto/bin` (or `$XDG_DATA_HOME/flucto/bin`)

Set `FLUCTO_BIN_DIR` to point that folder somewhere else. If the app refuses to
start with **"Required system components are missing"**, the bundled binaries are
not executable (wrong platform build, blocked download, restricted filesystem):
run `flucto setup`, or install the release built for your OS, and start again.

## 2. Searching

The downloader has two tabs: **Search videos** and **AI video discovery**. Pick a
site in the platform dropdown, or leave **All sites (integrated)** to search in
parallel. Each result row shows which site and which method produced it.

Keyword search never reuses your normal browser profile. Three levels exist:

| Level | What it is | Limits |
| --- | --- | --- |
| Public index | Search engines plus a verification step | Can miss posts; some candidates are unavailable for download |
| Site session (opt-in) | Your own login, supplied to Flucto only | A site may throttle automated collection; your account could be affected |
| API token (X only) | Official X API v2 search | Needs your own token and quota |

**X / Twitter** is the site where a session matters most. Without one you get
`@handle` timeline searches (real X data) and index results for keywords. With a
session you get the actual `f=video` search. The order Flucto tries is:

1. `@handle` query — public embed timeline, no login
2. API v2 — when a token is configured
3. Session search — when a cookies file is configured and enabled
4. Public index plus download verification

The result list labels the method: `native`, `native-auth`, `api`, `web-index`.
Vimeo is index-only: it has no anonymous keyword search. Reddit, Google and
DuckDuckGo can answer with a verification page from a datacenter or VPN address.

## 3. Signing in to X

In **Search videos**, choose **X / Twitter** and use the session row:

- **Sign in to X** — Flucto opens its own isolated browser window, waits for the
  X login to finish, and stores the session. Your everyday browser, its profile
  and the OS keychain are never read.
- **Use cookies.txt / Change cookies.txt** — point at a Netscape-format
  `cookies.txt` you exported yourself.
- The session row reports its own state: `signed in · renew by <date>`, or
  `session expired — sign in again` / `file missing — sign in again` in amber.
- **Clear** — deletes the stored file and turns session search off.

The session is a single file, readable only by your user:

- Windows: `%APPDATA%\Flucto\x-session.cookies.txt`
- macOS: `~/Library/Application Support/Flucto/x-session.cookies.txt`
- Linux: `~/.config/Flucto/x-session.cookies.txt`

Settings store only that path; cookie values are never written to logs, IPC
payloads or JSON output. Deleting the file is the same as pressing **Clear**.

**X API v2 instead of cookies:** paste a bearer token into the token field, or set
`FLUCTO_X_API_TOKEN` before launching. The environment variable wins over the
stored token. A token gives exact results up to your API quota; a session gives
the same search page a browser sees.

**Use a dedicated account.** X limits automated browsing and may restrict or ban
accounts that hammer the search page. Keep the checkbox off while you do not need
native results, and expect the occasional temporary block — waiting a few
minutes usually clears it.

## 4. Downloading

Search results can be added to the queue with **Add**; **Download All** starts the
queue. Output mode is chosen above the URL field: **MP4**, **MP3**, **Images**,
or **MD** (captions to Markdown). Quality follows the format selector next to it.

If an X post contains several videos, the desktop app saves the post's default
video; the CLI can select others with `--x-items 1,2` (positions in the post, up
to four).

## 5. Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| App closes right after launch, or shows "Required system components are missing" | Bundled or managed `yt-dlp`/`ffmpeg` missing or not executable | Reinstall the build for your OS, or run `flucto setup` |
| X search returns 0 results | No session, or the session expired | Press **Sign in to X** again, then retry |
| X search works, then stops for a while | X throttled the search page | Wait a few minutes; avoid repeated back-to-back searches |
| "native unavailable" next to a source | The session search failed and the result came from the index | Re-login, or accept the index results |
| "Searching…" for well over a minute | Index verification is slow, or the site is blocking | Try a single platform instead of All sites |
| Download fails on one post | Private, age-restricted, region-locked, or deleted | Try the site's own page to confirm the video still exists |
| Downloads work but at low quality | Only unauthenticated formats were offered | Supply a session for that site, or pick a higher format manually |

## 6. CLI equivalents

| Task | Command |
| --- | --- |
| Search X with a saved session | `flucto search "커피" --platform twitter --x-cookies ~/x-session.cookies.txt` |
| Search anonymously | `flucto search "커피" --platform twitter` |
| Download one post | `flucto download <url> --out ./videos` |
| Pick a specific video in a multi-video post | `flucto download <url> --x-items 2` |
| Check binaries and X session | `flucto doctor` / `flucto doctor --x-cookies` |
| Convert captions | `flucto transcript <url> --format md` |

The CLI reads the same session file when you pass `--x-cookies`, and it never
prints cookie values.
