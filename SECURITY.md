# Security

## Report a problem

Please don't open a public issue. Use [Report a vulnerability](https://github.com/Darhole/fablarr/security/advisories/new) instead, which only the owner can see. Say what you did, what happened and which version you have. Leave out your own passwords, keys and tracker links.

This is a hobby project, so there's no promised response time. Only the latest version gets fixes.

## Run it safely

- **Keep it off the internet.** Don't forward its port or put it on a public address. The connection isn't encrypted, so your password could be read on the way. From outside your home, use a VPN such as Tailscale or WireGuard.
- **Use a password you don't use anywhere else.** Anyone with it can use everything in Fablarr, including downloading.
- **Keep the setup log private.** Anyone with the current unused code and network access can claim the page. Restart before setup if the code was shared. Never share a setup log.
- **Use trusted service addresses.** Fablarr can reach private services from Docker. Check the address before entering a login. Use HTTPS where available. Use real folders for Downloads and both libraries. Only trusted accounts should be able to change their contents while an import runs.
- **Keep `secrets`, `data` and `backups` private.** The database stores the page password as a salted hash. It needs readable service credentials to sign in, so these files can hold your Prowlarr, Hardcover and qBittorrent sign-ins, the request key, and saved links that can include your Prowlarr key.
- **Treat the request key like a password.** Anyone with it who can reach Fablarr can ask for books as an admin, and see or withdraw anyone's requests. If it gets out, press **Make a new key** in Settings.
- **Run it as an ordinary account, not root.** It only needs to write to `data` and your two library folders, and to read the downloads.
- **Check before you share.** Remove setup codes, keys, passwords, tracker links and names from logs and screenshots.
- **Leave it locked until you need it.** It can't search or download until `TRACKER_ACCESS` is `on`.

[How it works](docs/how-it-works.md) lists what it does to protect your downloads, library and keys.
