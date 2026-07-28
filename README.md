# thumbdump

> **Note:** This is a revision of the original script from [https://github.com/bo0tzz/thumbdump](https://www.google.com/search?q=https://github.com/bo0tzz/thumbdump).

An Immich recovery tool that **tries to download original files first**, then falls back to the best available preview (high-quality JPEG/WebP) or thumbnail. It writes all recoverable metadata (EXIF, GPS, timestamps, camera info) back into every recovered file — even originals whose embedded EXIF may have been wrong.

**This tool is read-only with respect to your Immich server.** It never writes anything back.

## Run

Create an empty directory on your host, then mount it to `/output`:

```sh
mkdir recovery

docker run --rm -it \
  -v $(pwd)/recovery:/output \
  ghcr.io/bo0tzz/thumbdump \
  --server https://immich.example.com \
  --api-key YOUR_API_KEY

```

The container writes to `/output` by default. On startup it will interactively ask which preview quality to download and which libraries to include.

To run non-interactively:

```sh
docker run --rm \
  -v $(pwd)/recovery:/output \
  ghcr.io/bo0tzz/thumbdump \
  --server https://immich.example.com \
  --api-key YOUR_API_KEY \
  --preview-size preview \
  --all-libraries

```

## Multiple users

Repeat `--api-key` once per user, or supply a keys file:

```sh
docker run --rm \
  -v $(pwd)/recovery:/output \
  -v $(pwd)/keys.txt:/keys.txt:ro \
  ghcr.io/bo0tzz/thumbdump \
  --server https://immich.example.com \
  --keys-file /keys.txt \
  --all-libraries

```

`keys.txt` — one API key per line, `#` comments ignored:

```
# alice
abc123...
# bob
def456...

```

## Options

| Flag | Default | Description |
| --- | --- | --- |
| `--server <url>` | required | Immich server URL |
| `--api-key <key>` | required* | API key; repeatable for multiple users |
| `--keys-file <path>` | — | File with one API key per line |
| `--preview-size preview|thumbnail` | interactive | Fallback quality when originals are unavailable |
| `--all-libraries` | false | Skip library selection prompt |
| `--concurrency <n>` | `5` | Parallel downloads per user |

* Either `--api-key` or `--keys-file` is required.

## Output

```text
recovery/
  <username>/
    <year>/
      <month>/
        <originalFileName>        # original file when available
        <originalBaseName>.jpg    # preview/thumbnail fallback
  manifest.json                  # per-asset status (assetId, path, downloadedAs, errors, …)
  summary.txt                    # counts: scanned / downloaded / originals / previews / skipped / failed
  skipped.log                    # assets with no usable file

```

A summary is also printed to stdout at the end of the run.

### Download strategy (per asset)

| Priority | Images | Videos |
| --- | --- | --- |
| 1st | Original uploaded file | Original uploaded file |
| 2nd | Preview JPEG (or WebP) | Server-transcoded MP4 |
| 3rd | Thumbnail | — |

Metadata (date/time, GPS, camera make/model, lens, description) is written back into **every** recovered file regardless of which source was used.
