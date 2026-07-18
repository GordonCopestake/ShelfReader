# Shelf Reader

A responsive, self-hosted EPUB library. It scans a local folder recursively, presents books in a searchable library, renders them as screen-sized pages, and stores each book's EPUB CFI and completion percentage on the server so reading resumes across phones and computers.

## Run with Docker Compose

The default configuration mounts `/media/books` read-only and publishes the reader on port `8889`:

```sh
docker compose up -d --build
```

Open `http://localhost:8889` or `http://<server-address>:8889`.

To use a different host folder, create `.env` beside `compose.yaml`:

```sh
cp .env.example .env
```

Then edit `HOST_BOOKS_DIR`. This changes only the host side of the mount; the app consistently sees the library at `/media/books` inside its container.

Reading state is stored in the Docker volume `reader-data`. The books mount is read-only, so the app cannot modify the EPUB library.

## Controls

- Tap or click the page edges, swipe, or use arrow/Page Up/Page Down keys to turn pages.
- Use the contents button at bottom-right to jump to a chapter.
- Use the half-circle button at top-right to cycle paper, sepia, and dark themes.
- Return to the library to see unread, in-progress, read, and percentage status.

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
| `DATA_DIR` | `./data` locally, `/data` in Docker | Persistent progress storage |

There is intentionally one shared reading profile. Anyone using this deployment sees and updates the same reading position, which is what enables seamless resume across devices.
