# Flucto 1.26.0 — X search and download, end to end

Released 2026-11-30. This file is the readable version of the release notes; the
GitHub release body carries the same text above the generated commit list.

## Highlights

**X (Twitter) search and download now work end to end.** Paste a keyword, a post
URL or an `@handle`: Flucto lists the posts and downloads the video, audio, images
or a Markdown transcript. Every result carries its provenance — `native`,
`native-auth`, `api` or `web-index` — so an empty or partial list is explained
instead of silently wrong.

**Signing in to X is optional and isolated.** "Sign in to X" opens its own window
and never touches your everyday browser profile or keychain. The session is written
per user with mode `0600`:

- Windows `%APPDATA%\Flucto\x-session.cookies.txt`
- macOS `~/Library/Application Support/Flucto/x-session.cookies.txt`
- Linux `~/.config/Flucto/x-session.cookies.txt`

If you would rather not sign in, drop in a `cookies.txt` or set
`FLUCTO_X_API_TOKEN`. Without any of these, search falls back to the public index,
which returns little for X keywords. The search panel shows which path is active.

**Installers provision their own binaries.** `yt-dlp`, `ffmpeg` and `ffprobe` are
prepared for the target platform before every `dist` build, so a fresh install no
longer starts and immediately quits with "Required system components are missing".

**A desktop guide exists.** `docs/desktop-user-guide.md` covers install and first
run, where the managed binaries live (`FLUCTO_BIN_DIR` overrides it), the three
search tiers, X sign-in and its risks, download options including `--x-items 1,2`
for multi-video posts, and a troubleshooting table for failures we actually hit.

## Search changes

- Reddit gained an Atom tier; Vimeo is labelled index-only.
- Threads search is more accurate and downloads retry cleanly.
- X's onboarding login wall is recognised instead of reported as "no results", and
  logged-in X search reads results again.
- X clip length comes from the player label rather than a guess.

## Before you use X search

X restricts automated collection and throttles accounts that hammer it. Use a
dedicated account, keep the request volume low, and expect occasional empty results
when the session goes stale. The app reports which state it is in — if it says
`native` only, sign in again.

## Notes

- macOS: the DMG is unsigned. Approve it in Privacy & Security on first launch.
- Linux: the AppImage is self-contained; no DEB or portable variant is needed.
