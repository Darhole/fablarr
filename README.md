# Fablarr

Like Sonarr and Radarr, but for audiobooks and ebooks. You say which books you want. Fablarr finds them through Prowlarr or direct Torznab and Newznab indexers, sends them to your torrent or Usenet client and imports finished books into your library.

![The library](docs/images/library.png)

## What it does

- **Library:** browse by author, series, narrator or genre, with search and filters. See which books you're missing in series Fablarr recognizes.
- **Adding books:** search by title, author or series, and add the audiobook, the ebook or the whole series.
- **Choosing a version:** the right book first, then M4B or EPUB, then your torrent or Usenet preference. Anything unclear waits for you on one Review page, with the reasons.
- **Importing:** hard links by default. Copy across disks or move completed Usenet files. Split box sets into books.
- **Naming and seeding** — Keep the original names or preview custom folder and file names. Set seeding goals for new torrents and choose whether to clean up finished jobs. Cleanup starts off.
- **Optional library tools** — [Recycle and restore books](docs/using.md#delete-and-restore-books), [upgrade a verified import to a better format](docs/using.md#format-upgrades) or [try another release after a failure](docs/using.md#failed-downloads). All three start off.
- **Requests:** with [Fablarr for Silo](https://github.com/Darhole/fablarr-silo), other people can ask for books from inside Silo, with a limit for each person. Requests can be posted to a Discord channel.
- **Manual downloads** — Fablarr checks [torrents you add yourself](docs/using.md#torrents-you-add-yourself) against your wanted list. If the match is unclear, you can choose the book in Review.

It works on phones and computers, in light and dark. It has no packages to install and no build step: only Node 24 or newer, or Docker.

## Install with Docker

Copy the example Compose file, set your account, folders and network, then start the container. Use the code in its log to set a password and connect your services in Settings. The [setup guide](docs/setup.md) walks through each step.

Choose [one torrent client, one Usenet client or both](docs/setup.md#download-client) and [configure your folders](docs/setup.md#media-management) separately for audiobooks and ebooks. The two formats can live on different disks. Hard links need a shared filesystem and Docker mount. For separate disks, choose **Copy** or **Hard link, or copy if unsupported**. See [seeding and cleanup](docs/setup.md#seeding-and-cleanup) for client limits.

| Download client | How Fablarr recognizes book downloads |
|---|---|
| qBittorrent | Category |
| Transmission 4 | Label |
| Deluge 2 | Dedicated save folder |
| rTorrent | `custom1` label |
| SABnzbd or NZBGet | Job ID returned when Fablarr sends an NZB |

<details>
<summary>See the setup screens</summary>

**First visit** — Get the one-time code from the container log.

![Setup code and new password fields](docs/images/first-run.png)

**Download client** — This example uses qBittorrent in Docker.

![Client selector, address, login options and media root](docs/images/download-client.png)

**Media Management** — These paths match the [two-disk example](docs/setup.md#media-management).

![Separate library, download and remote paths for audiobooks and ebooks](docs/images/media-management.png)

</details>

## Guides

- [Set it up](docs/setup.md): install, settings, updating, backups and unlocking
- [Use it](docs/using.md): each page, and what to do when it asks you something
- [How it works](docs/how-it-works.md): the rules it follows, its safety limits, and a map of the code
- [Frequently asked questions](FAQ.md)
- [Changes and upgrade notes](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)

## Try it first

```sh
npm run demo
```

Open http://127.0.0.1:8799. Sign in with any username and `test-owner`. The demo uses made-up books, a pretend Prowlarr and qBittorrent, and a temporary folder, so nothing is really downloaded. Looking up real books on the Add page does go online.

## It starts locked

A new install can look up books, but it can't search indexers or download anything until you set `TRACKER_ACCESS` to `on`. Then it only searches the indexers you tick in Settings. Automatic search is off at first. See [Unlock it](docs/setup.md#unlock-it).

## What to expect

- Fablarr started on a Mac running Docker, Prowlarr, qBittorrent and Silo. Direct indexers, SABnzbd, NZBGet, Transmission, Deluge and rTorrent have been tested with simulated responses only.
- Most of the code was written by AI, with the owner deciding what it should do. AI models reviewed it too, and it has automatic tests. No professional has audited it.
- There's no promise of help, fixes or new features.
- You're responsible for what you download, and for following the law and the rules of every indexer you use it with, including any on automated tools.
- Keep it on your home network. [Security](SECURITY.md) has the precautions to take, and how to report a problem privately.

## License

Fablarr is free software under the [GNU AGPL](LICENSE), version 3 or later. You can use, change and share it. If you share a changed version, or let others use one over a network, you have to offer them its source code under the same license. It comes with no warranty.

Fablarr is an independent project. It has no affiliation with the apps or book catalogues mentioned here.
