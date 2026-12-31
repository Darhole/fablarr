# Fablarr

Like Sonarr and Radarr, but for audiobooks and ebooks. You say which books you want. Fablarr finds them through Prowlarr, sends them to your download client and hard-links finished books into your library.

![The library](docs/images/library.png)

## What it does

- **Library:** browse by author, series, narrator or genre, with search and filters. See which books you're missing in series Fablarr recognizes.
- **Adding books:** search by title, author or series, and add the audiobook, the ebook or the whole series.
- **Choosing a version:** the right book first, then M4B or EPUB, then the most seeders. Anything unclear waits for you on one Review page, with the reasons.
- **Importing:** hard links, so a book takes up space once and the download isn't touched. Box sets can be split into their books.
- **Requests:** with [Fablarr for Silo](https://github.com/Darhole/fablarr-silo), other people can ask for books from inside Silo, with a limit for each person.
- **By hand too:** torrents you add to the client yourself are matched to your list.

It works on phones and computers, in light and dark. It has no packages to install and no build step: only Node 24 or newer, or Docker.

## Install with Docker

Copy the example Compose file, set your account, folders and network, then start the container. Use the code in its log to set a password and connect your services in Settings. The [setup guide](docs/setup.md) walks through each step.

Choose qBittorrent, Transmission 4, Deluge 2 or rTorrent. [Configure your folders](docs/setup.md#media-management) separately for audiobooks and ebooks, even on different disks. Each library and its downloads must share a filesystem. The three newer client integrations have been tested with simulated responses only.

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

A new install can look up books, but it can't search torrent sites or download anything until you set `TRACKER_ACCESS` to `on`. Then it only searches the sites you tick in Settings. Automatic search is off at first. See [Unlock it](docs/setup.md#unlock-it).

## What to expect

- This is a hobby project, made for one home server and tested on that one: a Mac with Docker, Prowlarr, qBittorrent and Silo.
- Most of the code was written by AI, with the owner deciding what it should do. AI models reviewed it too, and it has automatic tests. No professional has audited it.
- There's no promise of help, fixes or new features.
- You're responsible for what you download, and for following the law and the rules of every site you use it with, including any on automated tools.
- Keep it on your home network. [Security](SECURITY.md) has the precautions to take, and how to report a problem privately.

## License

Fablarr is free software under the [GNU AGPL](LICENSE), version 3 or later. You can use, change and share it. If you share a changed version, or let others use one over a network, you have to offer them its source code under the same license. It comes with no warranty.

It isn't connected with Sonarr, Radarr, Prowlarr, qBittorrent, Silo or the book sites it looks things up on.
