# Security

## Report a problem

Please don't open a public issue. Use [Report a vulnerability](https://github.com/Darhole/fablarr/security/advisories/new) instead, which only the owner can see. Say what you did, what happened and which version you have. Leave out your own passwords, keys and tracker links.

This is a hobby project, so there's no promised response time. Only the latest version gets fixes.

## Run it safely

- **Keep it off the internet.** Don't forward its port or put it on a public address. The connection isn't encrypted, so your password could be read on the way. From outside your home, use a VPN such as Tailscale or WireGuard.
- **Use a password you don't use anywhere else.** Anyone with it can use everything in Fablarr, including downloading.
- **Keep the setup log private.** Anyone with the current unused code and network access can claim the page. Restart before setup if the code was shared. Never share a setup log.
- **Use trusted service addresses.** Fablarr can reach private services from Docker. Check the address before entering a login. Use HTTPS where available. Use real directories for each download folder and library. Only trusted accounts should be able to change their contents while an import runs.
- **Protect the client API.** Keep it on a private network. For rTorrent use an authenticated HTTPS proxy and keep the raw SCGI socket private. Anyone with RPC access may be able to run commands. Never paste a login into the address.
- **Mount only media.** Keep configuration, backups and personal files outside the media tree. Avoid overlapping or duplicate mounts. Check remote paths against the actual folders before saving. Fablarr checks the file size reported by the client, but two different files can have the same name and size. Deluge follows all jobs in the two configured folders, even when searching is locked.
- **Protect both names of a hard-linked book.** Editing the library file in place also changes the download. A tag editor that embeds artwork or rewrites metadata can break seeding. Give readers and media servers read-only access where possible. Make a separate copy before editing. A hard link offers no backup against corruption.
- **Keep `secrets`, `data` and `backups` private.** The database stores the page password as a salted hash. It needs readable service credentials to sign in, so these files can hold your direct indexer, Prowlarr, Hardcover and download client sign-ins, the request key, the Discord webhook, and saved links that can include indexer keys.
- **Treat the request key like a password.** Anyone with it who can reach Fablarr can ask for books as an admin, and see or withdraw anyone's requests. If it gets out, press **Make a new key** in Settings > Requests.
- **Run it as an ordinary account, not root.** Normally it needs write access to `data` and both libraries, and read access to Downloads. Only grant write access to Downloads if using Usenet Move or deleting imported downloads.
- **Protect the recycle bins.** Use dedicated writable folders on the library disks. Keep them outside libraries, Downloads and configuration. Back up the library and database independently. Age-based expiry permanently removes recorded files. Zero days keeps them indefinitely. Avoid changing mounts or moving files during a delete, restore or upgrade. A hard-linked download continues seeding and occupying disk space.
- **Check before enabling upgrades.** Fablarr compares the original download name, catalogue and replacement release and checks file format and size. Incorrect labels can still misidentify a recording. Keep the previous version long enough to check playback.
- **Treat cleanup as permanent.** Back up first. Keep client paths consistent and give each job its own folder. Avoid other programs that move, delete or replace files during imports, renames or cleanup. Disable automatic deletion in the clients. Their own rules can act before Fablarr checks the library. Never reuse the job tags Fablarr creates. Fablarr records names, sizes and timestamps. A replacement with identical metadata can be indistinguishable after a restart.
- **Check before you share.** Remove setup codes, keys, passwords, tracker links and names from logs and screenshots.
- **Trust each indexer before enabling it.** A direct indexer receives your key, book titles and authors. Its Test button asks only for capabilities. Use HTTPS and keep request logs private. Changing the address, API path or protocol requires a new key entry and switches the indexer off.
- **Keep completed downloads separate.** Give each Usenet job its own folder. Fablarr follows client job IDs and reads finished files within the configured download tree. Keep client history until import. It removes the NZB metadata header before upload. Only the standard NZB 1.1 public declaration is discarded without loading it. Other DTDs and custom entities are refused.
- **Leave it locked until you need it.** It can't search or download until `TRACKER_ACCESS` is `on`.

[How it works](docs/how-it-works.md) lists what it does to protect your downloads, library and keys.
