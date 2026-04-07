export type PreviewSize = 'thumbnail' | 'preview';

/** What was actually saved to disk for a given asset. */
export type DownloadedAs =
  | 'original'        // image: original uploaded file
  | 'preview'         // image: high-quality JPEG/WebP preview
  | 'thumbnail'       // image: low-resolution thumbnail
  | 'video-original'  // video: original uploaded file
  | 'video-playback'  // video: server-transcoded playback stream
  | null;

export interface RunConfig {
  serverUrl: string;
  apiKeys: string[];
  outputDir: string;
  previewSize?: PreviewSize;
  allLibraries: boolean;
  concurrency: number;
}

export interface LibraryInfo {
  id: string;
  name: string;
  assetCount: number;
}

export interface UserContext {
  apiKey: string;
  userId: string;
  username: string;
  email: string;
  libraries: LibraryInfo[];
  selectedLibraryIds: string[];
}

export type AssetStatus = 'downloaded' | 'skipped' | 'failed';

export interface AssetRecord {
  assetId: string;
  userId: string;
  username: string;
  originalFileName: string;
  outputPath: string | null;
  status: AssetStatus;
  downloadedAs: DownloadedAs;
  metadataWritten: boolean;
  error?: string;
}

export interface RunSummary {
  totalScanned: number;
  downloaded: number;
  downloadedOriginal: number;
  downloadedPreview: number;
  metadataWritten: number;
  skipped: number;
  failed: number;
}
