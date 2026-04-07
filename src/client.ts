import {
  defaults,
  getMyUser,
  getAllLibraries,
  searchAssets,
  AssetTypeEnum,
  type AssetResponseDto,
} from '@immich/sdk';
import type { LibraryInfo } from './types.js';

export function normalizeServerUrl(serverUrl: string): string {
  // Strip trailing slash and any trailing /api so users can pass either form
  return serverUrl.replace(/\/+$/, '').replace(/\/api$/i, '');
}

export function configureClient(serverUrl: string, apiKey: string): void {
  // SDK paths start with /assets/, /libraries/, etc. — Immich serves them under /api/
  defaults.baseUrl = normalizeServerUrl(serverUrl) + '/api';
  defaults.headers = { 'x-api-key': apiKey };
}

export async function fetchUserInfo(
  serverUrl: string,
  apiKey: string,
): Promise<{ userId: string; username: string; email: string }> {
  configureClient(serverUrl, apiKey);
  const user = await getMyUser();
  return {
    userId: user.id,
    username: user.name ?? user.email,
    email: user.email,
  };
}

export async function fetchLibraries(
  serverUrl: string,
  apiKey: string,
): Promise<LibraryInfo[]> {
  configureClient(serverUrl, apiKey);
  const libs = await getAllLibraries();
  return libs.map((lib) => ({
    id: lib.id,
    name: lib.name,
    assetCount: lib.assetCount ?? 0,
  }));
}

/**
 * Enumerate all assets for a given user/library combination.
 * Runs two passes: active+archived assets, then trashed assets.
 * Assets are deduplicated by ID.
 */
export async function* enumerateAssets(
  serverUrl: string,
  apiKey: string,
  libraryId?: string,
): AsyncGenerator<AssetResponseDto> {
  configureClient(serverUrl, apiKey);

  const seen = new Set<string>();
  const PAGE_SIZE = 1000;

  async function* fetchPass(withDeleted: boolean): AsyncGenerator<AssetResponseDto> {
    let page = 1;
    while (true) {
      const result = await searchAssets({
        metadataSearchDto: {
          libraryId,
          withDeleted,
          withExif: true,
          size: PAGE_SIZE,
          page,
        },
      });
      const assets = result.assets.items;
      if (assets.length === 0) break;
      for (const asset of assets) {
        if (!seen.has(asset.id)) {
          seen.add(asset.id);
          yield asset;
        }
      }
      if (!result.assets.nextPage) break;
      page++;
    }
  }

  // Pass 1: active + archived (withDeleted=false)
  yield* fetchPass(false);
  // Pass 2: include deleted/trashed (withDeleted=true catches trashed + offline)
  yield* fetchPass(true);
}

/**
 * Probe a small sample of assets to detect available preview sizes.
 * Returns up to `limit` assets.
 */
export async function sampleAssets(
  serverUrl: string,
  apiKey: string,
  limit = 10,
): Promise<AssetResponseDto[]> {
  configureClient(serverUrl, apiKey);
  const result = await searchAssets({
    metadataSearchDto: {
      size: limit,
      page: 1,
      type: AssetTypeEnum.Image,
    },
  });
  return result.assets.items;
}
