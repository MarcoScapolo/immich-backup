import { createWriteStream } from 'fs';
import { mkdir, appendFile, unlink } from 'fs/promises';
import { join, extname, basename } from 'path';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import pLimit from 'p-limit';
import { SingleBar, Presets } from 'cli-progress';
import type { AssetResponseDto } from '@immich/sdk';
import { enumerateAssets, normalizeServerUrl } from './client.js';
import { writeImageMetadata, writeVideoMetadata } from './metadata.js';
import { ManifestAccumulator } from './manifest.js';
import type { UserContext, RunConfig, PreviewSize, AssetRecord, DownloadedAs } from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Derive a YYYY/MM subfolder string from an asset's date metadata.
 * Priority: EXIF dateTimeOriginal → fileCreatedAt → falls back to 'unknown/unknown'.
 */
function getDateSubfolder(asset: AssetResponseDto): string {
  const raw = asset.exifInfo?.dateTimeOriginal ?? asset.fileCreatedAt;
  if (raw) {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
      const year = d.getFullYear().toString();
      const month = (d.getMonth() + 1).toString().padStart(2, '0');
      return join(year, month);
    }
  }
  return join('unknown', 'unknown');
}

/**
 * Build a unique output path inside `dir` for `fileName`, avoiding collisions
 * tracked in `usedNames`. On a collision, appends the short asset ID; on a
 * further collision, appends a numeric counter.
 */
function buildOutputPath(
  dir: string,
  fileName: string,
  assetId: string,
  usedNames: Set<string>,
): string {
  const ext = extname(fileName);
  const base = basename(fileName, ext);

  const candidate = join(dir, fileName);
  if (!usedNames.has(candidate)) {
    usedNames.add(candidate);
    return candidate;
  }

  const shortId = assetId.slice(0, 8);
  const withId = join(dir, `${base}_${shortId}${ext}`);
  if (!usedNames.has(withId)) {
    usedNames.add(withId);
    return withId;
  }

  for (let i = 2; ; i++) {
    const withCounter = join(dir, `${base}_${shortId}_${i}${ext}`);
    if (!usedNames.has(withCounter)) {
      usedNames.add(withCounter);
      return withCounter;
    }
  }
}

/**
 * Download a URL straight to a file. Returns the response Content-Type header.
 * Throws on any non-2xx HTTP status or missing body.
 */
async function downloadUrl(url: string, apiKey: string, destPath: string): Promise<string> {
  const resp = await fetch(url, { headers: { 'x-api-key': apiKey } });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${resp.statusText} from ${url}`);
  }
  if (!resp.body) {
    throw new Error('No response body');
  }
  const contentType = resp.headers.get('content-type') ?? 'application/octet-stream';
  const dest = createWriteStream(destPath);
  await pipeline(Readable.fromWeb(resp.body as Parameters<typeof Readable.fromWeb>[0]), dest);
  return contentType;
}

async function tryUnlink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // best-effort
  }
}

/**
 * If the server returned a WebP content-type, rename the .jpg placeholder to .webp.
 */
async function maybeRenameForContentType(
  path: string,
  contentType: string,
  usedNames: Set<string>,
): Promise<string> {
  if (!contentType.includes('webp')) return path;
  const newPath = path.replace(/\.jpg$/, '.webp');
  if (newPath === path) return path;
  if (!usedNames.has(newPath)) {
    usedNames.delete(path);
    usedNames.add(newPath);
    const { rename } = await import('fs/promises');
    await rename(path, newPath);
    return newPath;
  }
  // Collision on .webp name — keep the existing .jpg path (content is valid)
  return path;
}

// ---------------------------------------------------------------------------
// Per-asset processing
// ---------------------------------------------------------------------------

async function processAsset(
  asset: AssetResponseDto,
  userCtx: UserContext,
  config: RunConfig,
  userDir: string,
  usedNames: Set<string>,
  skippedLogPath: string,
): Promise<AssetRecord> {
  const baseUrl = normalizeServerUrl(config.serverUrl);
  const apiKey = userCtx.apiKey;

  // Compute date-based subfolder and ensure the directory exists
  const dateSub = getDateSubfolder(asset);
  const assetDir = join(userDir, dateSub);
  await mkdir(assetDir, { recursive: true });

  const record: AssetRecord = {
    assetId: asset.id,
    userId: userCtx.userId,
    username: userCtx.username,
    originalFileName: asset.originalFileName,
    outputPath: null,
    status: 'skipped',
    downloadedAs: null,
    metadataWritten: false,
  };

  try {
    // -----------------------------------------------------------------------
    // IMAGE assets
    // -----------------------------------------------------------------------
    if (asset.type === 'IMAGE') {
      let finalPath: string | null = null;
      let downloadedAs: DownloadedAs = null;

      // 1. Try the original uploaded file
      const originalUrl = `${baseUrl}/api/assets/${asset.id}/original`;
      const originalDest = buildOutputPath(assetDir, asset.originalFileName, asset.id, usedNames);
      try {
        await downloadUrl(originalUrl, apiKey, originalDest);
        finalPath = originalDest;
        downloadedAs = 'original';
      } catch {
        // Clean up — the file may be partially written
        await tryUnlink(originalDest);
        usedNames.delete(originalDest);

        // 2. Fallback: try preview sizes in preferred order
        const origBase = basename(asset.originalFileName, extname(asset.originalFileName));
        const fallbackOrder: PreviewSize[] =
          config.previewSize === 'thumbnail'
            ? ['thumbnail', 'preview']
            : ['preview', 'thumbnail'];

        for (const size of fallbackOrder) {
          const url = `${baseUrl}/api/assets/${asset.id}/thumbnail?size=${size}`;
          const destPath = buildOutputPath(assetDir, `${origBase}.jpg`, asset.id, usedNames);
          try {
            const contentType = await downloadUrl(url, apiKey, destPath);
            finalPath = await maybeRenameForContentType(destPath, contentType, usedNames);
            downloadedAs = size;
            break;
          } catch {
            await tryUnlink(destPath);
            usedNames.delete(destPath);
          }
        }
      }

      if (finalPath === null || downloadedAs === null) {
        record.status = 'skipped';
        record.error = 'no preview available';
        await appendFile(
          skippedLogPath,
          `${asset.id}\t${asset.originalFileName}\tno preview available\n`,
        );
        return record;
      }

      record.outputPath = finalPath;
      record.status = 'downloaded';
      record.downloadedAs = downloadedAs;

      // Always write metadata back — corrects dates, GPS, camera info even on
      // originals whose embedded EXIF may have been wrong or stripped.
      try {
        await writeImageMetadata(finalPath, asset);
        record.metadataWritten = true;
      } catch (metaErr) {
        record.error = `metadata: ${metaErr instanceof Error ? metaErr.message : String(metaErr)}`;
      }

    // -----------------------------------------------------------------------
    // VIDEO assets
    // -----------------------------------------------------------------------
    } else if (asset.type === 'VIDEO') {
      let finalPath: string | null = null;
      let downloadedAs: DownloadedAs = null;

      // 1. Try the original uploaded file
      const originalUrl = `${baseUrl}/api/assets/${asset.id}/original`;
      const originalDest = buildOutputPath(assetDir, asset.originalFileName, asset.id, usedNames);
      try {
        await downloadUrl(originalUrl, apiKey, originalDest);
        finalPath = originalDest;
        downloadedAs = 'video-original';
      } catch {
        await tryUnlink(originalDest);
        usedNames.delete(originalDest);

        // 2. Fallback: server-transcoded playback stream (.mp4)
        const playbackUrl = `${baseUrl}/api/assets/${asset.id}/video/playback`;
        const mp4Name =
          basename(asset.originalFileName, extname(asset.originalFileName)) + '.mp4';
        const destPath = buildOutputPath(assetDir, mp4Name, asset.id, usedNames);
        try {
          await downloadUrl(playbackUrl, apiKey, destPath);
          finalPath = destPath;
          downloadedAs = 'video-playback';
        } catch {
          await tryUnlink(destPath);
          usedNames.delete(destPath);
        }
      }

      if (finalPath === null || downloadedAs === null) {
        record.status = 'skipped';
        record.error = 'no video available';
        await appendFile(
          skippedLogPath,
          `${asset.id}\t${asset.originalFileName}\tno video available\n`,
        );
        return record;
      }

      record.outputPath = finalPath;
      record.status = 'downloaded';
      record.downloadedAs = downloadedAs;

      try {
        await writeVideoMetadata(finalPath, asset);
        record.metadataWritten = true;
      } catch (metaErr) {
        record.error = `metadata: ${metaErr instanceof Error ? metaErr.message : String(metaErr)}`;
      }

    // -----------------------------------------------------------------------
    // Unknown type
    // -----------------------------------------------------------------------
    } else {
      const reason = `unknown asset type: ${(asset as AssetResponseDto).type}`;
      record.status = 'skipped';
      record.error = reason;
      await appendFile(skippedLogPath, `${asset.id}\t${asset.originalFileName}\t${reason}\n`);
    }
  } catch (err) {
    record.status = 'failed';
    record.error = err instanceof Error ? err.message : String(err);
    await appendFile(
      skippedLogPath,
      `${asset.id}\t${asset.originalFileName}\t${record.error}\n`,
    );
  }

  return record;
}

// ---------------------------------------------------------------------------
// Per-user orchestration
// ---------------------------------------------------------------------------

export async function processUser(
  userCtx: UserContext,
  config: RunConfig,
  manifest: ManifestAccumulator,
  skippedLogPath: string,
): Promise<void> {
  const userDir = join(config.outputDir, sanitizeUsername(userCtx.username));
  await mkdir(userDir, { recursive: true });

  console.log(`\nEnumerating assets for user "${userCtx.username}"...`);

  // Collect all assets, deduplicating across library passes
  const assets: AssetResponseDto[] = [];
  const seenIds = new Set<string>();

  const collect = async (gen: AsyncGenerator<AssetResponseDto>) => {
    for await (const asset of gen) {
      if (!seenIds.has(asset.id)) {
        seenIds.add(asset.id);
        assets.push(asset);
      }
    }
  };

  if (userCtx.selectedLibraryIds.length === 0) {
    await collect(enumerateAssets(config.serverUrl, userCtx.apiKey));
  } else {
    for (const libId of userCtx.selectedLibraryIds) {
      await collect(enumerateAssets(config.serverUrl, userCtx.apiKey, libId));
    }
  }

  if (assets.length === 0) {
    console.log(`  No assets found for user "${userCtx.username}".`);
    return;
  }

  console.log(`  Found ${assets.length} assets. Downloading...`);

  const bar = new SingleBar(
    {
      format: `  {bar} {percentage}% | {value}/{total} | ETA: {eta}s`,
      clearOnComplete: false,
      hideCursor: true,
    },
    Presets.shades_classic,
  );
  bar.start(assets.length, 0);

  // usedNames is shared across concurrent tasks — buildOutputPath is synchronous
  // so name reservation never races between microtasks.
  const usedNames = new Set<string>();
  const limit = pLimit(config.concurrency);
  const tasks: Promise<void>[] = [];

  for (const asset of assets) {
    const task = limit(async () => {
      const record = await processAsset(
        asset,
        userCtx,
        config,
        userDir,
        usedNames,
        skippedLogPath,
      );
      manifest.add(record);
      bar.increment();
    });
    tasks.push(task);
  }

  await Promise.all(tasks);
  bar.stop();
}

function sanitizeUsername(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, '_').slice(0, 200);
}
