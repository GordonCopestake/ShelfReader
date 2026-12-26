# Shelf Reader

A responsive, self-hosted EPUB library. It scans a local folder recursively, presents books in a searchable library, renders them as screen-sized pages, and stores each book's EPUB CFI and completion percentage on the server so reading resumes across phones and computers.

## Run with Docker Compose

The default configuration mounts `/media/books` read-only and publishes the reader on port `8889`:

```sh
docker compose up -d --build
```

Open `http://localhost:8889`. By default the service listens only on the host loopback address. For access from another device on a trusted private network, set `BIND_ADDRESS` to the Docker host’s private network address in `.env`. The service has no built-in authentication; do not expose it directly to the public internet.

To use a different host folder, create `.env` beside `compose.yaml`:

```sh
cp .env.example .env
```

Then edit `HOST_BOOKS_DIR`. This changes only the host side of the mount; the app consistently sees the library at `/media/books` inside its container.

Reading state, cover choices, and cached cover images are stored in the Docker volume `reader-data`. The books mount is read-only, so the app cannot modify the EPUB library.

## Controls

- Tap or click the page edges, swipe, or use arrow/Page Up/Page Down keys to turn pages.
- Use the contents button at bottom-right to jump to a chapter.
- Use the half-circle button at top-right to cycle paper, sepia, and dark themes.
- Return to the library to see unread, in-progress, read, and percentage status.
- Use the `…` button on a book to change, remove, or restore its automatic cover.

Shelf Reader uses an EPUB's embedded cover when one is present. Otherwise, visible books are looked up lazily through Open Library and a high-confidence result is cached locally. Removing a cover is persistent and suppresses automatic lookup until automatic cover selection is restored.

The reader marks a book read when it reaches the end or passes 98%.

## Run without Docker

Requires Node.js 22 or newer:

```sh
npm install
BOOKS_DIR=/media/books DATA_DIR=./data npm start
```

Configuration variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8889` | HTTP port |
| `BOOKS_DIR` | `/media/books` | EPUB library directory inside the runtime |
| `DATA_DIR` | `./data` locally, `/data` in Docker | Persistent progress and cover storage |
| `COVER_LOOKUP` | `auto` | Set to `off` to disable internet searches; embedded covers still work |
| `COVER_LOOKUP_CONTACT` | empty | Optional contact included in the Open Library API user agent |

Automatic cover lookup sends a book's ISBN or title and author to Open Library. Searches are rate-limited and cached; the application does not use a general-purpose web image search or send requests directly from the browser.

There is intentionally one shared reading profile. Anyone using this deployment sees and updates the same reading position, which is what enables seamless resume across devices.

## Licence

Shelf Reader is released under the [MIT License](LICENSE). Bundled third-party libraries retain their own licence notices in `public/vendor/`.
