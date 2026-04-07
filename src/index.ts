#!/usr/bin/env node
import { Command, Option } from 'commander';
import { readFile, access, readdir, appendFile, writeFile } from 'fs/promises';
import { constants } from 'fs';
import { join } from 'path';
import { fetchUserInfo, fetchLibraries } from './client.js';
import { selectPreviewSize, selectLibraries } from './probe.js';
import { processUser } from './downloader.js';
import { ManifestAccumulator, formatSummary } from './manifest.js';
import { closeExiftool } from './metadata.js';
import type { RunConfig, UserContext, LibraryInfo } from './types.js';

const program = new Command();

program
  .name('thumbdump')
  .description(
    'Immich recovery tool — tries to download original files first, then falls back to ' +
    'generated previews. Organises output into <user>/<year>/<month>/ folders and writes ' +
    'all recoverable metadata (EXIF, GPS, timestamps) back into every file.',
  )
  .requiredOption('--server <url>', 'Immich server URL')
  .addOption(
    new Option('--api-key <key>', 'API key (repeatable, one per user)')
      .argParser((val, prev: string[]) => [...(prev ?? []), val])
      .default([]),
  )
  .option('--keys-file <path>', 'Path to plain text file with one API key per line')
  .option('--output <dir>', 'Output directory (must be empty)', '/output')
  .addOption(
    new Option(
      '--preview-size <size>',
      'Fallback quality used when the original file is unavailable (default: prompt)',
    )
      .choices(['thumbnail', 'preview'])
      .default(undefined),
  )
  .option('--all-libraries', 'Skip library selection prompt — include all', false)
  .option('--concurrency <n>', 'Parallel downloads per user', '5')
  .action(run);

program.parse();

async function run(opts: {
  server: string;
  apiKey: string[];
  keysFile?: string;
  output: string;
  previewSize?: 'thumbnail' | 'preview';
  allLibraries: boolean;
  concurrency: string;
}): Promise<void> {
  // --- Collect all API keys ---
  const apiKeys: string[] = [...(opts.apiKey ?? [])];
  if (opts.keysFile) {
    try {
      const raw = await readFile(opts.keysFile, 'utf8');
      const fileKeys = raw
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('#'));
      apiKeys.push(...fileKeys);
    } catch (err) {
      console.error(`Error reading keys file: ${opts.keysFile}`, err);
      process.exit(1);
    }
  }

  if (apiKeys.length === 0) {
    console.error('Error: At least one API key is required (--api-key or --keys-file).');
    process.exit(1);
  }

  const concurrency = parseInt(opts.concurrency, 10);
  if (isNaN(concurrency) || concurrency < 1) {
    console.error('Error: --concurrency must be a positive integer.');
    process.exit(1);
  }

  // --- Validate output directory ---
  await validateOutputDir(opts.output);

  const config: RunConfig = {
    serverUrl: opts.server,
    apiKeys,
    outputDir: opts.output,
    previewSize: opts.previewSize,
    allLibraries: opts.allLibraries,
    concurrency,
  };

  // --- Initialize skipped log ---
  const skippedLogPath = join(opts.output, 'skipped.log');
  await writeFile(skippedLogPath, 'assetId\toriginalFileName\treason\n', 'utf8');

  // --- Preview size probe (uses first API key) ---
  console.log('\nthumbdump — Immich Data Recovery Tool');
  console.log('======================================\n');

  const chosenSize = await selectPreviewSize(opts.server, apiKeys[0], opts.previewSize);
  config.previewSize = chosenSize;

  console.log(`\nUsing preview size: ${chosenSize}`);

  // --- Per-user setup ---
  const userContexts: UserContext[] = [];

  for (const apiKey of apiKeys) {
    let userInfo: { userId: string; username: string; email: string };
    try {
      userInfo = await fetchUserInfo(opts.server, apiKey);
    } catch (err) {
      console.error(`Failed to fetch user info for a key: ${err}`);
      console.error('Skipping this key and continuing.\n');
      continue;
    }

    console.log(`\nUser: ${userInfo.username} (${userInfo.email})`);

    let libraries: LibraryInfo[];
    try {
      libraries = await fetchLibraries(opts.server, apiKey);
    } catch {
      libraries = [];
    }

    const selectedLibraryIds = await selectLibraries(
      libraries,
      userInfo.username,
      opts.allLibraries,
    );

    userContexts.push({
      apiKey,
      userId: userInfo.userId,
      username: userInfo.username,
      email: userInfo.email,
      libraries,
      selectedLibraryIds,
    });
  }

  if (userContexts.length === 0) {
    console.error('\nNo valid users found. Exiting.');
    process.exit(1);
  }

  // --- Download ---
  const manifest = new ManifestAccumulator();

  for (const userCtx of userContexts) {
    await processUser(userCtx, config, manifest, skippedLogPath);
  }

  // --- Write manifest + summary ---
  await manifest.writeManifest(opts.output);
  const summary = await manifest.writeSummary(opts.output);

  // --- Shutdown exiftool ---
  await closeExiftool();

  // --- Print summary ---
  console.log('\n' + formatSummary(summary));
  console.log(`Manifest written to: ${join(opts.output, 'manifest.json')}`);
  console.log(`Summary written to:  ${join(opts.output, 'summary.txt')}`);
  if (summary.skipped > 0) {
    console.log(`Skipped log:         ${skippedLogPath}`);
  }
}

async function validateOutputDir(dir: string): Promise<void> {
  // Check directory exists and is accessible
  try {
    await access(dir, constants.R_OK | constants.W_OK);
  } catch {
    console.error(
      `Error: Output directory does not exist or is not accessible: ${dir}\n` +
        'Please create an empty directory and try again.',
    );
    process.exit(1);
  }

  // Check it is empty
  const entries = await readdir(dir);
  if (entries.length > 0) {
    console.error(
      `Error: Output directory is not empty: ${dir}\n` +
        `  Found ${entries.length} existing item(s).\n` +
        'thumbdump requires an empty output directory to avoid overwriting existing data.\n' +
        'Please provide a fresh empty directory with --output.',
    );
    process.exit(1);
  }
}
