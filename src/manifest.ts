import { writeFile } from 'fs/promises';
import { join } from 'path';
import type { AssetRecord, RunSummary } from './types.js';

export class ManifestAccumulator {
  private records: AssetRecord[] = [];

  add(record: AssetRecord): void {
    this.records.push(record);
  }

  getSummary(): RunSummary {
    const downloaded = this.records.filter((r) => r.status === 'downloaded');
    return {
      totalScanned: this.records.length,
      downloaded: downloaded.length,
      downloadedOriginal: downloaded.filter(
        (r) => r.downloadedAs === 'original' || r.downloadedAs === 'video-original',
      ).length,
      downloadedPreview: downloaded.filter(
        (r) =>
          r.downloadedAs === 'preview' ||
          r.downloadedAs === 'thumbnail' ||
          r.downloadedAs === 'video-playback',
      ).length,
      metadataWritten: this.records.filter((r) => r.metadataWritten).length,
      skipped: this.records.filter((r) => r.status === 'skipped').length,
      failed: this.records.filter((r) => r.status === 'failed').length,
    };
  }

  async writeManifest(outputDir: string): Promise<void> {
    const manifestPath = join(outputDir, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify(this.records, null, 2), 'utf8');
  }

  async writeSummary(outputDir: string): Promise<RunSummary> {
    const summary = this.getSummary();
    const text = formatSummary(summary);
    const summaryPath = join(outputDir, 'summary.txt');
    await writeFile(summaryPath, text, 'utf8');
    return summary;
  }
}

export function formatSummary(summary: RunSummary): string {
  return [
    'thumbdump recovery summary',
    '==========================',
    `Total assets scanned   : ${summary.totalScanned}`,
    `Downloaded             : ${summary.downloaded}`,
    `  Original files       : ${summary.downloadedOriginal}`,
    `  Preview/thumbnail    : ${summary.downloadedPreview}`,
    `Metadata written       : ${summary.metadataWritten}`,
    `Skipped                : ${summary.skipped}`,
    `Failed                 : ${summary.failed}`,
  ].join('\n') + '\n';
}
