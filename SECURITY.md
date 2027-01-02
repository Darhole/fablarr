# Security

## Report a problem

Please don't open a public issue. Use [Report a vulnerability](https://github.com/Darhole/fablarr/security/advisories/new) instead, which only the owner can see. Say what you did, what happened and which version you have. Leave out your own passwords, keys and tracker links.

This is a hobby project, so there's no promised response time. Only the latest version gets fixes.

## Run it safely

### Your network

- **Keep it off the internet.** Don't forward its port or put it on a public address. The connection isn't encrypted, so your password could be read on the way. From outside your home, use a VPN such as Tailscale or WireGuard.
- **Leave it locked until you need it.** It can't search or download until `TRACKER_ACCESS` is `on`. Imports, bin expiry and Discord posts carry on while it's locked. That includes deleting the originals after a Usenet **Move**.
- **Check an address before you enter a login.** Fablarr sends the login there, and it can reach private services from Docker. Use HTTPS where you can.
- **Keep your download clients private too.** For rTorrent, use a proxy with a password and never expose the raw SCGI socket. Anyone who can reach it may be able to run commands.
- **Only add indexers you trust.** A direct indexer receives your key, and the titles and authors you search for. An indexer in Prowlarr can redirect a download to another public address. Fablarr refuses redirects to private ones, except the addresses your indexers have in Prowlarr.

### Passwords and keys

- **Use a password you don't use anywhere else.** Anyone with it can use everything in Fablarr, including downloading.
- **Keep the setup code private.** Until you set a password, anyone on your network with the code from the log can claim the page. Restarting makes a new code.
- **Keep `secrets`, `data` and `backups` private.** They hold your sign-ins for Prowlarr, Hardcover, indexers and download clients, the request key, the Discord webhook, and saved links that can include indexer keys. Fablarr needs to read these, so only the page's password is stored as a hash.
- **Treat the request key like a password.** Anyone with it who can reach Fablarr can ask for books as an admin, and see or withdraw anyone's requests. If it gets out, press **Make a new key** in Settings > Requests.
- **Check before you share.** Remove setup codes, keys, passwords, tracker links and names from logs and screenshots.

### Your files

- **Run it as an ordinary account, not root.** It needs to write to `data` and your libraries, and to read your downloads. It needs to write to Downloads if you turn on Move or deleting downloaded files. On Linux, hard links may need that too.
- **Mount only your media and downloads.** Fablarr works only inside the folders you choose in Settings, but anything you mount is within its reach. Keep settings, backups and personal files out of that folder, and don't mount the same folder twice.
- **Give each Usenet job its own folder,** and keep it in the client's history until it's imported.
- **Editing a hard-linked book changes the download too.** They're the same file, so a tag editor can break seeding. Edit a separate copy. A hard link is no protection against damage either, so keep backups.

### Before you turn on deleting, upgrades or cleanup

- **Back up your library and Fablarr's database first.**
- **Deleting and upgrades go through the recycle bin.** After the number of days you set, books there are deleted for good. Zero keeps them forever.
- **Upgrades trust names.** A mislabelled release can still be the wrong recording. Listen before the old version leaves the bin.
- **Deleting downloaded files is permanent,** and turning it on includes earlier downloads that Fablarr sent. Set your clients to stop torrents at their limit, not remove them, and leave the tags and job names Fablarr adds alone.
- **Don't let other programs move or replace the same files** while Fablarr is working on them. If two files have the same name, size and times, it can't tell them apart after a restart.

[How it works](docs/how-it-works.md#safety-limits) lists what Fablarr does to protect your downloads, library and keys.
