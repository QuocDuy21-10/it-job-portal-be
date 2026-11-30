import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import * as fs from 'fs';
import mongoose from 'mongoose';
import * as path from 'path';
import { IMMUTABLE_CACHE_CONTROL, imageKey } from '../../files/constants/image-presets';
import { IMAGE_SIGNATURE_BYTES, matchesImageSignature } from '../../files/constants/upload-policy';
import { R2StorageProvider } from '../../files/storage/r2-storage.provider';
import { StorageService } from '../../files/storage/storage.interface';

export const IMAGE_FOLDERS = ['avatar', 'company', 'banner'] as const;
export type ImageFolder = (typeof IMAGE_FOLDERS)[number];
export type ReferenceKind =
  | 'bare'
  | 'legacy-url'
  | 'media-url'
  | 'other-images-url'
  | 'external'
  | 'invalid';

export interface LocalFile {
  folder: ImageFolder;
  name: string;
  size: number;
  read(): Promise<Buffer>;
}
export interface ReferenceSource {
  folder: ImageFolder;
  label: string;
  values(): Promise<string[]>;
}
export interface Reference {
  source: string;
  value: string;
}
export interface AuditReport {
  files: Record<ImageFolder, { count: number; bytes: number }>;
  missingFiles: Reference[];
  /** `folder/name` of files no document points at. */
  unreferenced: string[];
  invalid: Reference[];
  /** `/images/...` URLs on a host that is neither the old API nor the media domain. */
  otherImageUrls: Reference[];
  shared: Array<{ key: string; count: number }>;
}
export interface CopyReport {
  copied: string[];
  skipped: string[];
  failed: Array<{ key: string; reason: string }>;
}
export interface AvatarField {
  label: string;
  collection: {
    find(filter: object, options: object): { toArray(): Promise<Array<Record<string, unknown>>> };
    bulkWrite(operations: object[]): Promise<{ modifiedCount: number }>;
  };
  path: string;
}
export interface RewriteReport {
  matched: number;
  rewritten: number;
  /** Left unchanged because the file is not both on disk and on R2. */
  skippedMissing: string[];
}
export interface MigrationArgs {
  apply: boolean;
  copy: boolean;
  rewrite: { from: string; to: string } | null;
  concurrency: number;
  root: string | null;
  report: string | null;
  help: boolean;
}

const DETECTABLE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// No path separators and no leading dot (.DS_Store, "." and "..").
const SAFE_NAME = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/;
const AVATAR_PREFIX_SUFFIX = '/images/avatar/';
const DEFAULT_CONCURRENCY = 4;
const RETRIES = 3;
const RETRY_DELAY_MS = 500;
const BATCH_SIZE = 500;

export function detectImageType(bytes: Buffer): string | null {
  const header = bytes.subarray(0, IMAGE_SIGNATURE_BYTES);
  return DETECTABLE_TYPES.find(type => matchesImageSignature(header, type)) ?? null;
}

/** R2's ETag for a single-request PUT is the hex MD5 of the body. */
export function planCopy(
  local: { size: number; md5: string },
  remote: { size: number; etag: string | null } | null,
): 'skip' | 'upload' {
  return remote && remote.size === local.size && remote.etag === local.md5 ? 'skip' : 'upload';
}

export function fileNameOf(value: string): string {
  return value.split('?')[0].split('/').pop() ?? '';
}

export function classifyReference(
  value: string,
  legacyPrefix: string,
  mediaPrefix: string,
): ReferenceKind {
  if (value.startsWith(mediaPrefix)) return 'media-url';
  if (value.startsWith(legacyPrefix)) return 'legacy-url';
  if (/^https?:\/\//i.test(value)) {
    return /^https?:\/\/[^/]+\/images\//i.test(value) ? 'other-images-url' : 'external';
  }
  return SAFE_NAME.test(value) ? 'bare' : 'invalid';
}

export function rewritePrefix(value: string, from: string, to: string): string | null {
  return value.startsWith(from) ? `${to}${value.slice(from.length)}` : null;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function withRetry<T>(
  task: () => Promise<T>,
  attempts: number,
  baseDelayMs: number,
  sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export function parseArgs(argv: string[]): MigrationArgs {
  const args: MigrationArgs = {
    apply: false,
    copy: false,
    rewrite: null,
    concurrency: DEFAULT_CONCURRENCY,
    root: null,
    report: null,
    help: false,
  };
  let rewrite = false;
  let from: string | undefined;
  let to: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = (): string => {
      const next = argv[++i];
      if (!next || next.startsWith('--')) throw new Error(`${flag} needs a value`);
      return next;
    };
    switch (flag) {
      case '--apply':
        args.apply = true;
        break;
      case '--copy':
        args.copy = true;
        break;
      case '--rewrite-avatars':
        rewrite = true;
        break;
      case '--from':
        from = value();
        break;
      case '--to':
        to = value();
        break;
      case '--concurrency':
        args.concurrency = Number(value());
        break;
      case '--root':
        args.root = value();
        break;
      case '--report':
        args.report = value();
        break;
      case '--help':
        args.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }

  if (!Number.isInteger(args.concurrency) || args.concurrency < 1) {
    throw new Error('--concurrency must be a positive integer');
  }
  if (rewrite) {
    if (!from?.endsWith(AVATAR_PREFIX_SUFFIX) || !to?.endsWith(AVATAR_PREFIX_SUFFIX)) {
      throw new Error(
        `--rewrite-avatars needs --from and --to, both ending in ${AVATAR_PREFIX_SUFFIX}`,
      );
    }
    args.rewrite = { from, to };
  }
  return args;
}

export async function auditImages(
  files: LocalFile[],
  sources: ReferenceSource[],
  legacyPrefix: string,
  mediaPrefix: string,
): Promise<AuditReport> {
  const report: AuditReport = {
    files: {
      avatar: { count: 0, bytes: 0 },
      company: { count: 0, bytes: 0 },
      banner: { count: 0, bytes: 0 },
    },
    missingFiles: [],
    unreferenced: [],
    invalid: [],
    otherImageUrls: [],
    shared: [],
  };
  const onDisk = new Set<string>();
  for (const file of files) {
    report.files[file.folder].count++;
    report.files[file.folder].bytes += file.size;
    onDisk.add(`${file.folder}/${file.name}`);
  }

  const counts = new Map<string, number>();
  for (const source of sources) {
    for (const value of await source.values()) {
      const kind = classifyReference(value, legacyPrefix, mediaPrefix);
      const reference = { source: source.label, value };
      if (kind === 'invalid') report.invalid.push(reference);
      if (kind === 'other-images-url') report.otherImageUrls.push(reference);
      if (kind !== 'bare' && kind !== 'legacy-url') continue;

      const key = `${source.folder}/${fileNameOf(value)}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!onDisk.has(key)) report.missingFiles.push(reference);
    }
  }

  report.unreferenced = [...onDisk].filter(key => !counts.has(key)).sort();
  report.shared = [...counts]
    .filter(([, count]) => count > 1)
    .map(([key, count]) => ({ key, count }));
  return report;
}

/** Copies each file to the same key, byte for byte. Never deletes or changes a local file. */
export async function copyImages(
  files: LocalFile[],
  storage: Pick<StorageService, 'head' | 'put'>,
  options: {
    apply: boolean;
    concurrency: number;
    retries: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<CopyReport> {
  const report: CopyReport = { copied: [], skipped: [], failed: [] };
  const retry = <T>(task: () => Promise<T>) =>
    withRetry(task, options.retries, RETRY_DELAY_MS, options.sleep);

  await mapLimit(files, options.concurrency, async file => {
    const key = imageKey(file.folder, file.name);
    try {
      const body = await file.read();
      const contentType = detectImageType(body);
      if (!contentType) {
        report.failed.push({ key, reason: 'not a supported image (magic bytes)' });
        return;
      }
      const local = { size: body.length, md5: createHash('md5').update(body).digest('hex') };
      if (planCopy(local, await retry(() => storage.head('media', key))) === 'skip') {
        report.skipped.push(key);
        return;
      }
      if (options.apply) {
        await retry(() =>
          storage.put({
            bucket: 'media',
            key,
            body,
            contentType,
            cacheControl: IMMUTABLE_CACHE_CONTROL,
          }),
        );
        if (planCopy(local, await retry(() => storage.head('media', key))) !== 'skip') {
          report.failed.push({ key, reason: 'verification failed after upload' });
          return;
        }
      }
      report.copied.push(key);
    } catch (error) {
      report.failed.push({ key, reason: error instanceof Error ? error.message : String(error) });
    }
  });

  return report;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const readPath = (document: Record<string, unknown>, fieldPath: string): unknown =>
  fieldPath
    .split('.')
    .reduce<unknown>(
      (value, part) => (value as Record<string, unknown> | undefined)?.[part],
      document,
    );

export async function rewriteAvatarUrls(
  fields: AvatarField[],
  storage: Pick<StorageService, 'head'>,
  options: {
    from: string;
    to: string;
    onDisk: ReadonlySet<string>;
    apply: boolean;
    batchSize?: number;
  },
): Promise<Record<string, RewriteReport>> {
  const batchSize = options.batchSize ?? BATCH_SIZE;
  const reports: Record<string, RewriteReport> = {};

  for (const field of fields) {
    const report: RewriteReport = { matched: 0, rewritten: 0, skippedMissing: [] };
    const documents = await field.collection
      .find(
        { [field.path]: { $regex: `^${escapeRegex(options.from)}` } },
        { projection: { [field.path]: 1 } },
      )
      .toArray();

    const operations: object[] = [];
    for (const document of documents) {
      const value = readPath(document, field.path);
      if (typeof value !== 'string') continue;
      const next = rewritePrefix(value, options.from, options.to);
      if (!next) continue;
      report.matched++;
      const name = fileNameOf(value);
      // Both copies must exist, so the new URL works whichever direction the rewrite runs in.
      const present =
        options.onDisk.has(name) &&
        (await withRetry(
          () => storage.head('media', imageKey('avatar', name)),
          RETRIES,
          RETRY_DELAY_MS,
        ));
      if (!present) {
        report.skippedMissing.push(value);
        continue;
      }
      // The old value is part of the filter: a profile edited meanwhile is left alone.
      operations.push({
        updateOne: {
          filter: { _id: document._id, [field.path]: value },
          update: { $set: { [field.path]: next } },
        },
      });
    }

    if (options.apply) {
      for (let i = 0; i < operations.length; i += batchSize) {
        const result = await field.collection.bulkWrite(operations.slice(i, i + batchSize));
        report.rewritten += result.modifiedCount;
      }
    }
    reports[field.label] = report;
  }
  return reports;
}

const USAGE = `Usage: node dist/databases/migrations/images-to-r2.js [options]
  (npm run migrate:images-to-r2 -- [options] in development)
  --copy                      copy local images to the media bucket
  --rewrite-avatars           rewrite avatar URLs; needs --from and --to
  --from <url>/images/avatar/
  --to <url>/images/avatar/
  --apply                     write changes; without it nothing is written
  --concurrency <n>           parallel uploads (default ${DEFAULT_CONCURRENCY})
  --root <dir>                image folder (default ./public/images)
  --report <file>             JSON report (default ./storage/images-to-r2-<time>.json)
The audit of database references always runs.`;

async function listLocalFiles(root: string) {
  const files: LocalFile[] = [];
  const ignored: string[] = [];
  for (const folder of IMAGE_FOLDERS) {
    const directory = path.join(root, folder);
    if (!fs.existsSync(directory)) continue;
    for (const name of await fs.promises.readdir(directory)) {
      const fullPath = path.join(directory, name);
      const stat = await fs.promises.stat(fullPath);
      if (!stat.isFile() || !SAFE_NAME.test(name)) {
        ignored.push(`${folder}/${name}`);
        continue;
      }
      files.push({ folder, name, size: stat.size, read: () => fs.promises.readFile(fullPath) });
    }
  }
  return { files, ignored };
}

async function run(args: MigrationArgs): Promise<void> {
  const { MONGO_URL, MEDIA_BASE_URL, API_DOMAIN, PORT = '8081' } = process.env;
  if (!MONGO_URL || !MEDIA_BASE_URL) {
    throw new Error('MONGO_URL and MEDIA_BASE_URL must be set');
  }
  // The same base the old FilesService stored in avatar URLs.
  const legacyBase = `${API_DOMAIN ? `https://${API_DOMAIN}` : `http://localhost:${PORT}`}/images/`;
  const mediaBase = `${MEDIA_BASE_URL}/images/`;
  const root = args.root ?? path.join(process.cwd(), 'public', 'images');
  if (!fs.existsSync(root)) {
    throw new Error(`Image folder not found: ${root}`);
  }

  const storage = new R2StorageProvider(new ConfigService(process.env));
  const { files, ignored } = await listLocalFiles(root);

  await mongoose.connect(MONGO_URL, { autoIndex: false });
  try {
    // Raw collections: soft-deleted documents can be restored, so they still count as references.
    const collection = (name: string) => mongoose.connection.collection(name);
    const source = (folder: ImageFolder, name: string, field: string): ReferenceSource => ({
      folder,
      label: `${name}.${field}`,
      values: async () =>
        ((await collection(name).distinct(field)) as unknown[]).filter(
          (value): value is string => typeof value === 'string' && value.length > 0,
        ),
    });
    const avatarFields: Array<[string, string]> = [
      ['users', 'avatar'],
      ['cvprofiles', 'personalInfo.avatar'],
      ['resumes', 'cvStructuredData.personalInfo.avatar'],
    ];

    const result: Record<string, unknown> = {
      mode: args.apply ? 'apply' : 'dry-run',
      startedAt: new Date().toISOString(),
      legacyBase,
      mediaBase,
      ignoredEntries: ignored,
    };
    const audit = await auditImages(
      files,
      [
        ...avatarFields.map(([name, field]) => source('avatar', name, field)),
        source('company', 'companies', 'logo'),
        source('company', 'companies', 'coverImage'),
        source('company', 'jobs', 'company.logo'),
        source('company', 'users', 'company.logo'),
        source('banner', 'banners', 'fileName'),
        source('banner', 'banners', 'mobileFileName'),
      ],
      legacyBase,
      mediaBase,
    );
    result.audit = audit;
    console.log(
      `audit: files=${files.length} missing=${audit.missingFiles.length} unreferenced=${audit.unreferenced.length} ` +
        `invalid=${audit.invalid.length} otherImageUrls=${audit.otherImageUrls.length} shared=${audit.shared.length}`,
    );

    let failed = 0;
    if (args.copy) {
      const copy = await copyImages(files, storage, {
        apply: args.apply,
        concurrency: args.concurrency,
        retries: RETRIES,
      });
      result.copy = copy;
      failed = copy.failed.length;
      console.log(
        `copy (${result.mode}): ${args.apply ? 'copied' : 'wouldCopy'}=${copy.copied.length} skipped=${copy.skipped.length} failed=${failed}`,
      );
    }

    if (args.rewrite) {
      const rewrite = await rewriteAvatarUrls(
        avatarFields.map(([name, field]) => ({
          label: `${name}.${field}`,
          collection: collection(name) as unknown as AvatarField['collection'],
          path: field,
        })),
        storage,
        {
          ...args.rewrite,
          onDisk: new Set(files.filter(f => f.folder === 'avatar').map(f => f.name)),
          apply: args.apply,
        },
      );
      result.rewrite = rewrite;
      for (const [label, report] of Object.entries(rewrite)) {
        console.log(
          `rewrite (${result.mode}) ${label}: matched=${report.matched} rewritten=${report.rewritten} skippedMissing=${report.skippedMissing.length}`,
        );
      }
    }

    // storage/ is a persistent volume in production, so the report outlives a one-off container.
    const reportFile =
      args.report ?? path.join(process.cwd(), 'storage', `images-to-r2-${Date.now()}.json`);
    await fs.promises.mkdir(path.dirname(reportFile), { recursive: true });
    await fs.promises.writeFile(reportFile, JSON.stringify(result, null, 2));
    console.log(`report: ${reportFile}`);
    process.exitCode = failed ? 1 : 0;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  (async () => {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log(USAGE);
      return;
    }
    await run(args);
  })().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
