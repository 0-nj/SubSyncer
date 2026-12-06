# Run SubSyncer with Docker

SubSyncer's container image is configured for publishing to GitHub Container Registry:

```text
ghcr.io/0-nj/subsyncer:stable
```

Anonymous pulls require the package visibility to be **Public** and a successful image publishing workflow. Keeping the source repository private does not require keeping the image private.

The image supports `linux/amd64` and `linux/arm64`. It runs as an unprivileged
user, exposes port `7010`, and stores configuration and generated data under
`/app/data`.

Create a `.env` file with the settings you need. Start from the repository's
`.env.example`, set `PUBLIC_URL` to the address people will use, and keep any
provider credentials private. Then create `compose.yaml`:

```yaml
services:
  subsyncer:
    image: ghcr.io/0-nj/subsyncer:stable
    container_name: subsyncer
    restart: unless-stopped
    init: true
    env_file: .env
    environment:
      HOST: 0.0.0.0
      PORT: 7010
      CONFIG_DIR: /app/data/configs
    ports:
      - "127.0.0.1:7010:7010"
    volumes:
      - subsyncer-data:/app/data
    labels:
      com.centurylinklabs.watchtower.enable: "true"

volumes:
  subsyncer-data:
```

Start it with:

```sh
docker compose up -d
```

Keep the named volume when upgrading so saved configuration and generated
data persist. Put a reverse proxy in front of the service for an Internet
deployment. The Watchtower label above opts this service in when Watchtower
uses `WATCHTOWER_LABEL_ENABLE=true`. Set `WATCHTOWER_CLEANUP=true` on
Watchtower to remove the replaced local image after a successful update.

`stable` (and `latest`) follow the `stable` branch; `beta` follows the `beta` branch and
may break. Version tags such as `v1.2.3` publish `1.2.3`, `1.2`, and `1` tags.
