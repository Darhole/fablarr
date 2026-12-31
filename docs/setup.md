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

Open a terminal in the folder with Fablarr's code.

1. Make your own copy of the example, and folders for its records and secrets:

   ```sh
   cp compose.example.yml compose.yml
   mkdir -p data secrets
   ```

2. Edit `compose.yml`:
   - **`user`:** the account that owns the media folder. `id -u` and `id -g` show its two numbers. It needs to be able to write to `data` and the library folders.
   - **`/path/to/media`:** in both places. `QBIT_MEDIA_DIR` is that folder as qBittorrent sees it.
   - **`arr_default`:** the Docker network Prowlarr is on. `docker network ls` lists yours.
   - **`PROWLARR_URL` and `QBIT_URL`:** the addresses Fablarr can reach them at from inside Docker.
3. Save the Prowlarr key, the qBittorrent key and a new Fablarr password in `secrets/`, as `prowlarr_api_key`, `qbit_api_key` and `fablarr_password`. Make the files readable only by you, and use a password you don't use anywhere else.
4. Start it:

   ```sh
   docker compose up -d --build
   ```

5. Open `http://<this computer's address>:8787`. Any username works, with the password you chose.

Books already in `Author/Title/` or `Author/Series/02 - Title/` folders are listed straight away. Their covers and details are looked up one at a time in the background, which can take hours for a large library.

The connection isn't encrypted. Keep it on your home network, and don't forward the port on your router.

If you use a qBittorrent username and password instead of a key:

1. In `compose.yml`, replace the `QBIT_API_KEY_FILE` line with `QBIT_USERNAME` and `QBIT_PASSWORD_FILE: /run/secrets/qbit_password`.
2. Change `qbit_api_key` to `qbit_password` in both secrets lists, and save the password as `secrets/qbit_password`.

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
4. In Fablarr, open Settings, tick the sites it may search and press **Save changes**. None are ticked at first.
5. Leave automatic search off until you've picked a few books yourself and like the results.

To lock it again, set `TRACKER_ACCESS` back to `"off"` and run the same command.

## Let people ask for books in Silo

1. Make a long random key and save it as `secrets/request_key`:

   ```sh
   (umask 077 && openssl rand -hex 32 > secrets/request_key)
   ```

2. In `compose.yml`, add the key to both secrets lists and put Fablarr on Silo's network. These are only the lines to add or change, so keep the rest:

   ```yaml
   services:
     fablarr:
       environment:
         REQUEST_KEY_FILE: /run/secrets/request_key
         ALLOWED_HOSTS: fablarr
       secrets: [prowlarr_api_key, qbit_api_key, fablarr_password, request_key] # the ones you have, plus the last
       networks: [default, silo]

   networks:
     silo: { name: silo_default, external: true }

   secrets:
     request_key: { file: ./secrets/request_key }
   ```

   `silo_default` is the usual name of Silo's network. `docker network ls` lists yours.

3. Run `docker compose up -d`.
4. Install [Fablarr for Silo](https://github.com/Darhole/fablarr-silo/blob/main/docs/setup.md), and give it `http://fablarr:8787` and the key.

Keep the request key private. Anyone with it can ask for books as a Silo admin, or see and withdraw other people's requests. It doesn't open Fablarr's own page.

## Update and back up

Fablarr keeps its records in `data/fablarr.db`. Keep `data` and `backups` private, because saved search results can include your Prowlarr key. Back up `compose.yml` and `secrets` separately.

```sh
mkdir -p backups
sqlite3 data/fablarr.db ".backup backups/fablarr.db"
git pull
docker compose up -d --build
```

Fablarr updates its records when it starts. To go back, stop it, move the whole `data` folder aside and make a new one. Copy the backup into it as `fablarr.db`, then build the older code.

## If something's wrong

| What you see | What to check |
|---|---|
| "This address isn't allowed" | You opened it by a name it doesn't know. Add the name to `ALLOWED_HOSTS` |
| It stops as soon as it starts | Its log says why. Usually `APP_PASSWORD` is missing |
| "Couldn't reach Prowlarr" or "qBittorrent" | The address, and that the container is on the same network as Prowlarr |
| "The download isn't in the media folder" | `QBIT_MEDIA_DIR` doesn't match the path qBittorrent uses |
| "Prowlarr's download links don't go through Prowlarr" | `PROWLARR_URL` has to be the address Prowlarr uses in its own links |
| "Prowlarr is set to redirect for this site" | Turn off Redirect for that site in Prowlarr |
