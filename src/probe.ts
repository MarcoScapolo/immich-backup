import { viewAsset, AssetMediaSize } from '@immich/sdk';
import { select, checkbox } from '@inquirer/prompts';
import type { PreviewSize, LibraryInfo } from './types.js';
import { sampleAssets } from './client.js';

/**
 * Try to fetch a thumbnail blob via the SDK to determine if a given
 * preview size is available. Returns true if the request succeeds.
 */
async function checkPreviewAvailable(assetId: string, size: PreviewSize): Promise<boolean> {
  try {
    const blob = await viewAsset({
      id: assetId,
      size: size === 'preview' ? AssetMediaSize.Preview : AssetMediaSize.Thumbnail,
    });
    return blob.size > 0;
  } catch {
    return false;
  }
}

export interface ProbeResult {
  previewAvailable: boolean;
  thumbnailAvailable: boolean;
}

export async function probePreviewSizes(
  serverUrl: string,
  apiKey: string,
): Promise<ProbeResult> {
  const samples = await sampleAssets(serverUrl, apiKey, 10);
  if (samples.length === 0) {
    // Instance has no image assets — skip image quality probe entirely.
    return { previewAvailable: false, thumbnailAvailable: false };
  }
  const imageAssets = samples;

  let previewAvailable = false;
  let thumbnailAvailable = false;

  for (const asset of imageAssets.slice(0, 3)) {
    if (!previewAvailable) {
      previewAvailable = await checkPreviewAvailable(asset.id, 'preview');
    }
    if (!thumbnailAvailable) {
      thumbnailAvailable = await checkPreviewAvailable(asset.id, 'thumbnail');
    }
    if (previewAvailable && thumbnailAvailable) break;
  }

  return { previewAvailable, thumbnailAvailable };
}

/**
 * Interactive prompt to select preview size.
 * If bypassed via CLI flag, returns that value directly.
 */
export async function selectPreviewSize(
  serverUrl: string,
  apiKey: string,
  flagValue?: PreviewSize,
): Promise<PreviewSize> {
  if (flagValue) {
    if (flagValue === 'thumbnail') {
      console.warn(
        '\n⚠  WARNING: You have selected thumbnail as the fallback quality. ' +
          'Original files are always tried first; thumbnails are a last resort. ' +
          'Consider using --preview-size preview instead.\n',
      );
    }
    return flagValue;
  }

  const probe = await probePreviewSizes(serverUrl, apiKey);

  if (!probe.previewAvailable && !probe.thumbnailAvailable) {
    throw new Error(
      'No preview files are available on this Immich instance. ' +
        'Cannot recover any assets.',
    );
  }

  if (probe.previewAvailable && probe.thumbnailAvailable) {
    const answer = await select({
      message:
        'Originals are always tried first. Select fallback quality when originals are missing:',
      choices: [
        {
          name: 'preview (highest quality JPEG — recommended)',
          value: 'preview' as PreviewSize,
        },
        {
          name: 'thumbnail (lower resolution)',
          value: 'thumbnail' as PreviewSize,
        },
      ],
      default: 'preview',
    });
    return answer;
  }

  if (probe.previewAvailable) {
    console.log(
      'ℹ  Only "preview" size is available on this instance. Using preview as fallback quality.',
    );
    return 'preview';
  }

  // Only thumbnail available — require explicit confirmation
  console.warn(
    '\n⚠  WARNING: Only thumbnail (low-resolution) previews are available on this instance.\n' +
      '   Assets without originals will be recovered at low resolution only.\n',
  );
  const answer = await select({
    message: 'Only thumbnails are available as fallback. Do you want to proceed?',
    choices: [
      { name: 'Yes, proceed with thumbnails as fallback', value: 'yes' },
      { name: 'No, abort', value: 'no' },
    ],
    default: 'no',
  });
  if (answer === 'no') {
    throw new Error('Aborted by user — thumbnail quality not accepted.');
  }
  return 'thumbnail';
}

/**
 * Interactive library selection checklist.
 * If --all-libraries is set, returns all library IDs without prompting.
 */
export async function selectLibraries(
  libraries: LibraryInfo[],
  username: string,
  allLibraries: boolean,
): Promise<string[]> {
  if (allLibraries || libraries.length === 0) {
    return libraries.map((l) => l.id);
  }

  const choices = libraries.map((lib) => ({
    name: `${lib.name} (${lib.assetCount} assets)`,
    value: lib.id,
    checked: true,
  }));

  const selected = await checkbox({
    message: `Select libraries for user "${username}" to include in recovery:`,
    choices,
  });

  if (selected.length === 0) {
    console.log(`  No libraries selected for user "${username}" — skipping.`);
  }

  return selected;
}
