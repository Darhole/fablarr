# Set it up

## What you need

- **Prowlarr** and its API key (Prowlarr > Settings > General).
- **qBittorrent** with its web interface turned on. Version 5.2 or newer can use an API key. Otherwise use its username and password.
- **One media folder** that holds these folders, all on the same disk. Hard links can't cross disks.

  ```
  media/
    Downloads/Audiobooks/
    Downloads/Ebooks/
    Audiobooks/
    Ebooks/
  ```

- **Two qBittorrent categories**, `Audiobooks` and `Ebooks`, saving to the two `Downloads` folders above.
- Optional: a free [Hardcover API key](https://hardcover.app/account/api/keys/new?scope=read:catalog). It fills in series, mostly for ebooks. It only needs the `read:catalog` permission.

## Install

1. Copy [compose.example.yml](../compose.example.yml) to `compose.yml`.
2. Change both `/path/to/media` lines, and `user` to the account that owns the folder. `QBIT_MEDIA_DIR` is that folder as qBittorrent sees it, which differs from `/mnt/media` if qBittorrent runs outside Docker.
3. Put each secret in its own file in `secrets/`, readable only by you. Choose a Fablarr password you don't use anywhere else.
4. Start it:

   ```sh
   docker compose up -d --build
   ```

5. Open `http://<this computer's address>:8787`. Any username works, with the password you chose.

Books already in the library folders are listed straight away. Covers and details fill in over a few minutes.

The connection isn't encrypted. Keep it on your home network, and don't forward the port on your router.

## Settings

These are environment variables. For a secret, add `_FILE` to the name and give the path of a file that holds it, such as `APP_PASSWORD_FILE`. `TRACKER_ACCESS` can't be set from a file.

| Name | Default | Meaning |
|---|---|---|
| `TRACKER_ACCESS` | locked | Exactly `on` allows searching and downloading. Anything else keeps it locked |
| `APP_PASSWORD` | | The password for the page. It won't open to other devices without one |
| `PROWLARR_URL` | `http://prowlarr:9696` | |
| `PROWLARR_API_KEY` | | |
| `QBIT_URL` | `http://host.docker.internal:8080` | |
| `QBIT_API_KEY` | | For qBittorrent 5.2 or newer |
| `QBIT_USERNAME`, `QBIT_PASSWORD` | | Used when there's no API key |
| `HARDCOVER_API_KEY` | | Optional |
| `MEDIA_DIR` | `/mnt/media` | The media folder as Fablarr sees it |
| `QBIT_MEDIA_DIR` | same as `MEDIA_DIR` | The same folder as qBittorrent sees it |
| `DATA_DIR` | `/config` | Where it keeps its records |
| `BIND`, `PORT` | `127.0.0.1`, `8787` | The container uses `0.0.0.0`, so other devices can open it |
| `ALLOWED_HOSTS` | | Extra names you open it with, separated by commas. IP addresses, `localhost` and `.local` names always work |
| `REQUEST_KEY` | | Lets another app ask for books on people's behalf. Without it, none can |

## Unlock it

1. Check the rules of each site you plan to use, including any on automated tools.
2. Set `TRACKER_ACCESS: "on"` in `compose.yml`. Keep the quotes.
3. Run `docker compose up -d`.
4. In Fablarr, open Settings and tick the sites it may search. None are ticked at first.
5. Leave automatic search off until you've picked a few books yourself and like the results.

To lock it again, set `TRACKER_ACCESS` back to `"off"` and run the same command.

## Let people ask for books in Silo

This lets people with a Silo account ask for books on a page called Library Card.

1. Make a long random key and save it as `secrets/request_key`:

   ```sh
   openssl rand -hex 32 > secrets/request_key
   ```

2. In `compose.yml`, add the key and put Fablarr on Silo's network. Keep what's already in each part:

   ```yaml
   services:
     fablarr:
       environment:
         REQUEST_KEY_FILE: /run/secrets/request_key
         ALLOWED_HOSTS: fablarr
       secrets: [request_key]
       networks: [default, silo]

   networks:
     silo: { name: silo_default, external: true }

   secrets:
     request_key: { file: ./secrets/request_key }
   ```

   `silo_default` is the usual name of Silo's network. `docker network ls` lists yours.

3. Run `docker compose up -d`.
4. Install [Fablarr for Silo](https://github.com/Darhole/fablarr-silo/blob/main/docs/setup.md), and give it `http://fablarr:8787` and the key.

The key only allows searching for books and making requests. It doesn't open the page or anything else.

## Update and back up

Everything Fablarr knows is in `data/fablarr.db`. Treat copies of it as private, because saved search results can include your Prowlarr key.

```sh
mkdir -p backups
sqlite3 data/fablarr.db ".backup backups/fablarr.db"
git pull
docker compose up -d --build
```

Run `git pull` where the code is. An update brings the records up to date by itself. To go back, use the older code and put the backup in place while Fablarr is stopped.

## If something's wrong

| What you see | What to check |
|---|---|
| "This address isn't allowed" | You opened it by a name it doesn't know. Add the name to `ALLOWED_HOSTS` |
| It stops as soon as it starts | Its log says why. Usually `APP_PASSWORD` is missing |
| "Couldn't reach Prowlarr" or "qBittorrent" | The address, and that the container is on the same network as Prowlarr |
| "The download isn't in the media folder" | `QBIT_MEDIA_DIR` doesn't match the path qBittorrent uses |
| "Prowlarr's download links don't go through Prowlarr" | `PROWLARR_URL` has to be the address Prowlarr uses in its own links |
| "Prowlarr is set to redirect for this site" | Turn off Redirect for that site in Prowlarr |
