import { createHash } from 'crypto';
import {
  auditImages,
  classifyReference,
  copyImages,
  detectImageType,
  fileNameOf,
  LocalFile,
  mapLimit,
  parseArgs,
  planCopy,
  rewriteAvatarUrls,
  rewritePrefix,
  withRetry,
} from './images-to-r2';

const LEGACY = 'https://api.duydq.cloud/images/';
const MEDIA = 'https://media.devlink.duydq.cloud/images/';
const png = Buffer.from('89504e470d0a1a0a00000000000000', 'hex');
const md5 = (body: Buffer) => createHash('md5').update(body).digest('hex');
const info = (size: number, etag: string | null = null) => ({
  size,
  etag,
  lastModified: null,
  metadata: {},
});
const file = (folder: LocalFile['folder'], name: string, body = png): LocalFile => ({
  folder,
  name,
  size: body.length,
  read: async () => body,
});

describe('images-to-r2 helpers', () => {
  it('detects image types from magic bytes only', () => {
    expect(detectImageType(Buffer.from('89504e470d0a1a0a0000000000', 'hex'))).toBe('image/png');
    expect(detectImageType(Buffer.from('ffd8ffe000000000000000000000', 'hex'))).toBe('image/jpeg');
    expect(detectImageType(Buffer.from('474946383961000000000000', 'hex'))).toBe('image/gif');
    expect(detectImageType(Buffer.from('524946460000000057454250', 'hex'))).toBe('image/webp');
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
  });

  it('skips only when size and MD5 ETag both match', () => {
    expect(planCopy({ size: 3, md5: 'abc' }, null)).toBe('upload');
    expect(planCopy({ size: 3, md5: 'abc' }, { size: 3, etag: 'abc' })).toBe('skip');
    expect(planCopy({ size: 3, md5: 'abc' }, { size: 4, etag: 'abc' })).toBe('upload');
    expect(planCopy({ size: 3, md5: 'abc' }, { size: 3, etag: 'zzz' })).toBe('upload');
  });

  it('classifies stored values', () => {
    const classify = (value: string) => classifyReference(value, LEGACY, MEDIA);
    expect(classify('a1b2.png')).toBe('bare');
    expect(classify(`${LEGACY}avatar/a.jpg`)).toBe('legacy-url');
    expect(classify(`${MEDIA}avatar/a.jpg`)).toBe('media-url');
    expect(classify('https://lh3.googleusercontent.com/a/x')).toBe('external');
    expect(classify('http://old-host.example/images/avatar/a.jpg')).toBe('other-images-url');
    expect(classify('../etc/passwd')).toBe('invalid');
    expect(classify('..')).toBe('invalid');
    expect(classify('')).toBe('invalid');
  });

  it('extracts file names and rewrites prefixes', () => {
    expect(fileNameOf(`${LEGACY}avatar/a.jpg?v=1`)).toBe('a.jpg');
    expect(fileNameOf('a.jpg')).toBe('a.jpg');
    expect(rewritePrefix(`${LEGACY}avatar/a.jpg`, `${LEGACY}avatar/`, `${MEDIA}avatar/`)).toBe(
      `${MEDIA}avatar/a.jpg`,
    );
    expect(
      rewritePrefix('https://lh3.googleusercontent.com/a/x', `${LEGACY}avatar/`, MEDIA),
    ).toBeNull();
  });

  it('retries a bounded number of times with backoff', async () => {
    const sleep = jest.fn().mockResolvedValue(undefined);
    const flaky = jest
      .fn()
      .mockRejectedValueOnce(new Error('1'))
      .mockRejectedValueOnce(new Error('2'))
      .mockResolvedValue('ok');
    await expect(withRetry(flaky, 3, 10, sleep)).resolves.toBe('ok');
    expect(sleep.mock.calls).toEqual([[10], [20]]);

    const dead = jest.fn().mockRejectedValue(new Error('down'));
    await expect(withRetry(dead, 3, 10, sleep)).rejects.toThrow('down');
    expect(dead).toHaveBeenCalledTimes(3);
  });

  it('runs at most `limit` tasks at once and keeps order', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async n => {
      running++;
      peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
  });
});

describe('parseArgs', () => {
  it('is a dry run with no actions by default', () => {
    expect(parseArgs([])).toMatchObject({
      apply: false,
      copy: false,
      rewrite: null,
      concurrency: 4,
    });
  });

  it('reads actions, paths and concurrency', () => {
    expect(
      parseArgs([
        '--copy',
        '--apply',
        '--concurrency',
        '2',
        '--root',
        '/tmp/images',
        '--rewrite-avatars',
        '--from',
        `${LEGACY}avatar/`,
        '--to',
        `${MEDIA}avatar/`,
      ]),
    ).toMatchObject({
      apply: true,
      copy: true,
      concurrency: 2,
      root: '/tmp/images',
      rewrite: { from: `${LEGACY}avatar/`, to: `${MEDIA}avatar/` },
    });
  });

  // A typo must stop the run, not turn it into one that silently does less than asked.
  it.each([
    ['an unknown flag', ['--aply']],
    ['a concurrency that is not a positive integer', ['--concurrency', 'four']],
    ['zero concurrency', ['--concurrency', '0']],
    ['a flag without its value', ['--root']],
    ['a rewrite without --to', ['--rewrite-avatars', '--from', `${LEGACY}avatar/`]],
    [
      'a rewrite prefix that is not the avatar folder',
      ['--rewrite-avatars', '--from', LEGACY, '--to', MEDIA],
    ],
  ])('rejects %s', (_case, argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});

describe('auditImages', () => {
  it('reports missing, unreferenced, invalid, foreign and shared references', async () => {
    const report = await auditImages(
      [file('company', 'a.png'), file('company', 'orphan.png'), file('avatar', 'u.png')],
      [
        {
          folder: 'company',
          label: 'companies.logo',
          values: async () => ['a.png', 'gone.png', '../x'],
        },
        { folder: 'company', label: 'jobs.company.logo', values: async () => ['a.png'] },
        {
          folder: 'avatar',
          label: 'users.avatar',
          values: async () => [
            `${LEGACY}avatar/u.png`,
            'https://lh3.googleusercontent.com/a/x',
            'http://old-host.example/images/avatar/z.png',
          ],
        },
      ],
      LEGACY,
      MEDIA,
    );
    expect(report.files.company).toEqual({ count: 2, bytes: png.length * 2 });
    expect(report.missingFiles).toEqual([{ source: 'companies.logo', value: 'gone.png' }]);
    expect(report.unreferenced).toEqual(['company/orphan.png']);
    expect(report.invalid).toEqual([{ source: 'companies.logo', value: '../x' }]);
    expect(report.otherImageUrls).toEqual([
      { source: 'users.avatar', value: 'http://old-host.example/images/avatar/z.png' },
    ]);
    // The same file used by a company and by the job snapshot of that company.
    expect(report.shared).toEqual([{ key: 'company/a.png', count: 2 }]);
  });
});

describe('copyImages', () => {
  const storage = () => ({ head: jest.fn(), put: jest.fn().mockResolvedValue(undefined) });

  it('writes nothing in a dry run, only reports what it would copy', async () => {
    const s = storage();
    s.head.mockResolvedValue(null);
    const report = await copyImages([file('company', 'a.png')], s, {
      apply: false,
      concurrency: 2,
      retries: 3,
    });
    expect(report.copied).toEqual(['images/company/a.png']);
    expect(s.put).not.toHaveBeenCalled();
  });

  it('skips verified objects, uploads the rest byte for byte and re-verifies', async () => {
    const s = storage();
    s.head
      .mockResolvedValueOnce(info(png.length, md5(png))) // a.png already there
      .mockResolvedValueOnce(null) // b.png missing
      .mockResolvedValueOnce(info(png.length, md5(png))); // b.png verification
    const report = await copyImages([file('company', 'a.png'), file('company', 'b.png')], s, {
      apply: true,
      concurrency: 1,
      retries: 3,
    });
    expect(report).toEqual({
      copied: ['images/company/b.png'],
      skipped: ['images/company/a.png'],
      failed: [],
    });
    expect(s.put).toHaveBeenCalledTimes(1);
    expect(s.put).toHaveBeenCalledWith({
      bucket: 'media',
      key: 'images/company/b.png',
      body: png,
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, immutable',
    });
  });

  it('uses the content type of the bytes, not of the file name', async () => {
    const webp = Buffer.from('524946460000000057454250', 'hex');
    const s = storage();
    s.head.mockResolvedValueOnce(null).mockResolvedValueOnce(info(webp.length, md5(webp)));
    await copyImages([file('company', 'old.jpg', webp)], s, {
      apply: true,
      concurrency: 1,
      retries: 1,
    });
    expect(s.put).toHaveBeenCalledWith(expect.objectContaining({ contentType: 'image/webp' }));
  });

  it('refuses non-images, reports failures and carries on', async () => {
    const s = storage();
    s.head
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(info(1, 'x'))
      .mockRejectedValueOnce(new Error('network'));
    const report = await copyImages(
      [
        file('company', 'evil.png', Buffer.from('<svg/>')),
        file('company', 'b.png'),
        file('company', 'c.png'),
      ],
      s,
      { apply: true, concurrency: 1, retries: 1, sleep: async () => undefined },
    );
    expect(report.failed).toEqual([
      { key: 'images/company/evil.png', reason: 'not a supported image (magic bytes)' },
      { key: 'images/company/b.png', reason: 'verification failed after upload' },
      { key: 'images/company/c.png', reason: 'network' },
    ]);
  });
});

describe('rewriteAvatarUrls', () => {
  const from = `${LEGACY}avatar/`;
  const to = `${MEDIA}avatar/`;
  const onDisk = new Set(['a.jpg', 'not-copied.jpg']);
  const collection = (docs: object[]) => ({
    find: jest.fn().mockReturnValue({ toArray: async () => docs }),
    bulkWrite: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  });
  const storage = {
    head: jest.fn(async (_bucket: string, key: string) =>
      key.endsWith('not-copied.jpg') ? null : info(1),
    ),
  };

  it('writes only with --apply, only verified files, with compare-and-set', async () => {
    const col = collection([
      { _id: 1, avatar: `${from}a.jpg` },
      { _id: 2, avatar: `${from}not-copied.jpg` },
      // On R2 but not on disk: uploaded after the cutover, so a rollback must leave it alone.
      { _id: 3, avatar: `${from}new-upload.jpg` },
    ]);
    const fields = [{ label: 'users.avatar', collection: col, path: 'avatar' }];
    const options = { from, to, onDisk };

    const dry = await rewriteAvatarUrls(fields, storage, { ...options, apply: false });
    expect(dry['users.avatar']).toEqual({
      matched: 3,
      rewritten: 0,
      skippedMissing: [`${from}not-copied.jpg`, `${from}new-upload.jpg`],
    });
    expect(col.bulkWrite).not.toHaveBeenCalled();

    const real = await rewriteAvatarUrls(fields, storage, { ...options, apply: true });
    expect(col.find).toHaveBeenCalledWith(
      { avatar: { $regex: '^https://api\\.duydq\\.cloud/images/avatar/' } },
      { projection: { avatar: 1 } },
    );
    expect(col.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: 1, avatar: `${from}a.jpg` },
          update: { $set: { avatar: `${to}a.jpg` } },
        },
      },
    ]);
    expect(real['users.avatar'].rewritten).toBe(1);
  });

  it('reads nested paths and writes in batches', async () => {
    const col = collection(
      [1, 2, 3].map(_id => ({ _id, personalInfo: { avatar: `${from}a.jpg` } })),
    );
    await rewriteAvatarUrls(
      [{ label: 'cvprofiles', collection: col, path: 'personalInfo.avatar' }],
      storage,
      { from, to, onDisk, apply: true, batchSize: 2 },
    );
    expect(col.bulkWrite).toHaveBeenCalledTimes(2);
    expect(col.bulkWrite.mock.calls[0][0][0].updateOne.update).toEqual({
      $set: { 'personalInfo.avatar': `${to}a.jpg` },
    });
  });
});
