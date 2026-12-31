# Fablarr changes

## Unreleased

### Settings

- Settings is split into tabs: Media Management, Indexers, Download Clients, Searching, Requests, Discord and General. Saving one part leaves unsaved edits in the others alone.

### Discord

- Settings > Discord posts new, approved, declined and ready book requests to a channel through a webhook. It's off until you add one.

### Indexers and Usenet

- Existing Prowlarr selections and torrent jobs continue without setup. Add direct Torznab or Newznab connections in [Indexers](docs/setup.md#indexers). New addresses start off. Test works while an indexer is off once Fablarr is unlocked.
- Searches run in parallel, merge duplicate results by priority and pause failing indexers. They leave edition labels out, try known alternate titles and reject older uploads that predate the chosen edition, even when the release names it.
- Prowlarr can supply Usenet results too. Choose SABnzbd or NZBGet alongside a torrent client. Set a protocol preference, retention and minimum age. Failed or protected jobs need attention. These integrations have only been tested with simulated services.

### Installation and upgrades

- New installations use a one-time setup code from the container log. Choose a password and configure services in Settings.
- Compose values and secret files take priority over page settings.
- [Back up the database](docs/setup.md#update-and-back-up) before updating. Changing Prowlarr’s address clears saved results and selected indexers and switches automatic search off.

### Download clients and storage

- Choose one torrent client from qBittorrent, Transmission 4, Deluge 2 and rTorrent. The three new integrations have been tested with simulated responses only.
- Configure separate library and download folders, naming styles and remote paths per book type. Deluge uses dedicated folders. Other clients use categories or labels.
- [Review the mount examples](docs/setup.md#media-management) before changing disks. Imports still require hard links.

### Security

- Setup blocks background jobs and both APIs until the first password is set. Passwords created in the page use salted scrypt hashes.
- Changing a client or address requires a fresh login. Connection secrets stay off the page.
- Imports reject symbolic links in configured folder paths. Catalogue requests refuse redirects.
- Request lookups have rate limits. Revoking access while a request body is arriving stops the pending change.
