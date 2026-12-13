# Third-party notices

Flucto itself is licensed under the MIT License (see `LICENSE`). Flucto invokes `ffmpeg`, `ffprobe`, and `yt-dlp` as separate external child processes and distributes/provisions them under their respective licenses.

## FFmpeg and FFprobe binaries (LGPL-2.1-or-later)

Flucto bundles and provisions **LGPL-2.1-or-later** `ffmpeg` and `ffprobe` builds compiled without `--enable-gpl` or `--enable-nonfree`. The full GNU Lesser General Public License v2.1 text is provided at `licenses/COPYING.LGPLv2.1` (and unpacked in `resources/licenses/COPYING.LGPLv2.1` in desktop installers).

- **Immutable release archives & SHA-256 manifest:** `https://github.com/DeclanJeon/flucto/releases/tag/ffmpeg-lgpl-8.1.2` and `src/shared/avBinarySources.json`.
- **Windows (`x64`, `arm64`) and Linux (`x64`, `arm64`):** Verified LGPL `n8.1` builds mirrored from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds). Corresponding FFmpeg source and build scripts are available from `https://ffmpeg.org/releases/` and `https://github.com/BtbN/FFmpeg-Builds`.
- **macOS (`arm64`, `x64`):** Reproducibly compiled by `.github/workflows/build-ffmpeg-lgpl.yml` (`--disable-gpl --disable-nonfree --disable-version3 --disable-autodetect --enable-securetransport --enable-libmp3lame --enable-libdav1d`) from pinned official upstream sources:
  - FFmpeg 8.1.2 (LGPL-2.1-or-later): `https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz`
  - LAME 3.100 (LGPL-2.0-or-later): `https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz`
  - dav1d 1.5.1 (BSD-2-Clause): `https://downloads.videolan.org/pub/videolan/dav1d/1.5.1/dav1d-1.5.1.tar.xz`
  - Apple system frameworks (`Security.framework`, `VideoToolbox.framework`, `AudioToolbox.framework`, `libz`, `libbz2`, `libiconv`)

## yt-dlp

Flucto provisions and bundles `yt-dlp` from [yt-dlp/yt-dlp-nightly-builds](https://github.com/yt-dlp/yt-dlp-nightly-builds), released into the public domain under The Unlicense.

## tar

The `tar` npm package is used to inspect/extract expected TAR members. It is licensed under Blue Oak Model License 1.0.0: https://blueoakcouncil.org/license/1.0.0. The full license text is included in the `tar` npm package.

## Ajv and ajv-formats

The JSON Schema validator uses [Ajv](https://github.com/ajv-validator/ajv) and [ajv-formats](https://github.com/ajv-validator/ajv-formats), both licensed under the MIT License. Their full license texts are included in their respective npm packages.

## Social search provider references

Flucto's native Instagram, Threads, and TikTok search providers are clean TypeScript reimplementations of public request contracts and algorithms documented by the following projects. No upstream source is vendored.

- [omkarcloud/instagram-scraper](https://github.com/omkarcloud/instagram-scraper) (MIT): Instagram logged-out popular reels GraphQL search contract.
- [omkarcloud/threads-scraper](https://github.com/omkarcloud/threads-scraper) (MIT): Threads logged-out search GraphQL contract and shortcode encoding.
- [tamnd/tiktok-cli](https://github.com/tamnd/tiktok-cli) (Apache-2.0): `msToken` and `X-Bogus` signing algorithm used by `src/main/search/tiktokSign.ts`.
