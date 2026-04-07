import { exiftool, ExifDateTime } from 'exiftool-vendored';
import type { WriteTags } from 'exiftool-vendored';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import { rename, unlink } from 'fs/promises';
import type { AssetResponseDto } from '@immich/sdk';

if (typeof ffmpegStatic === 'string') {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}

export async function writeImageMetadata(
  filePath: string,
  asset: AssetResponseDto,
): Promise<void> {
  const exif = asset.exifInfo;
  const tags: WriteTags = {};

  const isoDate = exif?.dateTimeOriginal ?? asset.fileCreatedAt;
  if (isoDate) {
    const dt = ExifDateTime.fromISO(isoDate, exif?.timeZone ?? undefined);
    if (dt != null) {
      tags.DateTimeOriginal = dt;
      tags.CreateDate = dt;
    }
  }

  if (exif) {
    if (exif.latitude != null) tags.GPSLatitude = exif.latitude;
    if (exif.longitude != null) tags.GPSLongitude = exif.longitude;
    if (exif.latitude != null) tags.GPSLatitudeRef = exif.latitude >= 0 ? 'N' : 'S';
    if (exif.longitude != null) tags.GPSLongitudeRef = exif.longitude >= 0 ? 'E' : 'W';
    if (exif.description) tags.ImageDescription = exif.description;
    if (exif.make) tags.Make = exif.make;
    if (exif.model) tags.Model = exif.model;
    if (exif.lensModel) tags.LensModel = exif.lensModel;
    if (exif.fNumber != null) tags.FNumber = exif.fNumber;
    if (exif.exposureTime != null) tags.ExposureTime = String(exif.exposureTime);
    if (exif.iso != null) tags.ISO = exif.iso;
    if (exif.focalLength != null) tags.FocalLength = exif.focalLength;
  }

  const result = await exiftool.write(filePath, tags, ['-overwrite_original']);
  if (result.warnings?.length && result.updated === 0 && result.created === 0) {
    throw new Error(`exiftool wrote nothing: ${result.warnings.join('; ')}`);
  }
}

export async function writeVideoMetadata(
  filePath: string,
  asset: AssetResponseDto,
): Promise<void> {
  const tmpPath = filePath + '.tmp.mp4';
  const exif = asset.exifInfo;

  const metadataArgs: Record<string, string> = {
    title: asset.originalFileName,
  };

  if (asset.fileCreatedAt) {
    metadataArgs['creation_time'] = new Date(asset.fileCreatedAt).toISOString();
  }

  if (exif?.latitude != null && exif?.longitude != null) {
    const lat = exif.latitude >= 0 ? `+${exif.latitude}` : `${exif.latitude}`;
    const lon = exif.longitude >= 0 ? `+${exif.longitude}` : `${exif.longitude}`;
    metadataArgs['location'] = `${lat}${lon}/`;
  }

  if (exif?.description) {
    metadataArgs['comment'] = exif.description;
  }

  let cmd = ffmpeg(filePath).outputOptions(['-map_metadata', '0', '-c', 'copy']);

  for (const [key, value] of Object.entries(metadataArgs)) {
    cmd = cmd.outputOptions(['-metadata', `${key}=${value}`]);
  }

  await new Promise<void>((resolve, reject) => {
    cmd
      .output(tmpPath)
      .on('error', (err) => {
        unlink(tmpPath).catch(() => {});
        reject(new Error(`ffmpeg metadata write failed: ${err.message}`));
      })
      .on('end', () => resolve())
      .run();
  });

  try {
    await rename(tmpPath, filePath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function closeExiftool(): Promise<void> {
  await exiftool.end();
}
