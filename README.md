# Fablarr

Like Sonarr and Radarr, but for audiobooks and ebooks. It keeps a wanted list, searches through Prowlarr, downloads with qBittorrent and hard-links finished books into the library.

It has no packages to install: it runs on Node 24 or newer as it is.

## How it picks a release

1. It has to be the right book: title, author, series number, English and unabridged.
2. Then the preferred format: M4B for audiobooks, EPUB for ebooks.
3. Then the most seeders.

Anything the release title doesn't settle, such as a box set or an unexpected word, waits for you to choose.

## Safety

- **It starts locked.** It can't search, fetch a torrent or add one to qBittorrent until the server sets `TRACKER_ACCESS=on`. The web page can't unlock it. While locked it still reads qBittorrent's list and imports finished books.
- It never moves, renames, edits or deletes a download, and torrents it adds seed without limit.
- It never overwrites a book. If the folder exists, it stops and tells you.
- It only searches the Prowlarr sites you tick in Settings. None are ticked at first, and automatic search starts switched off.
- It talks to Prowlarr and qBittorrent, plus Audible, Hardcover, Open Library and Apple Books for book details, and nothing else. Covers load in your browser from those last four.

## Try it

`npm run demo` starts it at http://127.0.0.1:8799 with a pretend Prowlarr and qBittorrent in a temporary folder. `npm test` runs the tests.

## Run it

See [compose.example.yml](compose.example.yml). Other devices on the network open it at `http://<address>:8787`. The connection isn't encrypted, so don't open that port to the internet.

## Requests from other people

[Fablarr for Silo](https://github.com/Darhole/fablarr-silo) lets people ask for books inside Silo. Its API.md describes the calls. Asking only adds a book to the wanted list. In Settings you choose who may ask, how many books each person gets, and whether requests wait for you in Review. By default everyone may ask, for 10 books every 7 days.

## Settings

Set these as environment variables. For a secret, use `NAME_FILE` to give the path of a file that holds it.

| Name | Default | Meaning |
|---|---|---|
| `TRACKER_ACCESS` | off | `on` allows searching and downloading. Anything else keeps the lock on |
| `PROWLARR_URL` | `http://prowlarr:9696` | |
| `PROWLARR_API_KEY` | | |
| `QBIT_URL` | `http://host.docker.internal:8080` | |
| `QBIT_API_KEY` | | qBittorrent 5.2 or newer. Otherwise use the next two |
| `QBIT_USERNAME`, `QBIT_PASSWORD` | | |
| `HARDCOVER_API_KEY` | | Optional. Fills in series, mostly for ebooks. A key with only `read:catalog` is enough |
| `MEDIA_DIR` | `/mnt/media` | Holds `Downloads`, `Audiobooks` and `Ebooks`, all on one disk |
| `QBIT_MEDIA_DIR` | same as `MEDIA_DIR` | The same folder as qBittorrent sees it |
| `DATA_DIR` | `/config` | Where it keeps its records |
| `BIND`, `PORT` | `127.0.0.1`, `8787` | The container uses `0.0.0.0`, so other devices can open it |
| `ALLOWED_HOSTS` | | Extra names you open it with. IP addresses, `localhost` and `.local` names always work |
| `APP_PASSWORD` | | Asks for this password, with any username. Needed before other devices can open it |
| `REQUEST_KEY` | | Lets another app, such as Fablarr for Silo, ask for books on people's behalf. It opens nothing else. Without it, no app can ask |

qBittorrent categories: `Audiobooks` and `Ebooks`. Torrents you add to them by hand are picked up too.

## The code

| File | What it does |
|---|---|
| `src/match.ts` | Decides whether a release is the right book, and picks one |
| `src/importer.ts` | Hard-links books into the library |
| `src/prowlarr.ts`, `src/qbit.ts`, `src/lookup.ts`, `src/hardcover.ts` | Talk to the other services |
| `src/app.ts` | Ties it together |
| `src/requests.ts` | Lets another app ask for books, with limits for each person |
| `src/store.ts`, `src/server.ts` | Records, and the web page's API |
| `public/library.js`, `books.js`, `choose.js` | The library, book details, and choosing a version, edition or files |
| `public/app.js`, `ui.js` | The other pages, and shared buttons and dialogs |
