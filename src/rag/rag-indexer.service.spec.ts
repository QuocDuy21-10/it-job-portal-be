import { Types } from 'mongoose';
import { buildCompanyDocumentText, buildJobDocumentText } from './rag-document-text';
import { RagIndexerService } from './rag-indexer.service';
import {
  RAG_EMBED_BATCH_SIZE,
  RAG_MAX_EMBEDS_PER_RUN,
  RAG_MAX_INDEXED_COMPANIES,
  RAG_MAX_INDEXED_JOBS,
  RAG_REINDEX_CRON,
} from './rag.constants';
import { hashText } from './rag.util';

const MODEL = 'gemini-embedding-001';
const job = (name: string) => ({
  _id: new Types.ObjectId(),
  name,
  company: { name: 'Acme' },
  skills: ['Go'],
  level: 'Senior',
  location: 'Hà Nội',
  salary: 50_000_000,
  description: '<p>Build APIs</p>',
});
const company = (name: string) => ({
  _id: new Types.ObjectId(),
  name,
  address: 'HN',
  description: 'Payments',
});
const vectorFor = (text: string) => [text.length, 1, 0];

describe('RagIndexerService', () => {
  let model: { find: jest.Mock; deleteMany: jest.Mock; bulkWrite: jest.Mock };
  let jobsService: { searchJobs: jest.Mock };
  let companiesService: { findCompaniesForRagIndex: jest.Mock };
  let geminiService: { embedTexts: jest.Mock; getEmbeddingModelName: jest.Mock };
  let cronLockService: { runExclusive: jest.Mock };
  let service: RagIndexerService;

  const existing = (rows: unknown[]) =>
    model.find.mockReturnValue({
      select: () => ({ lean: () => ({ exec: () => Promise.resolve(rows) }) }),
    });

  beforeEach(() => {
    model = {
      find: jest.fn(),
      deleteMany: jest.fn().mockResolvedValue({}),
      bulkWrite: jest.fn().mockResolvedValue({}),
    };
    existing([]);
    jobsService = { searchJobs: jest.fn().mockResolvedValue([]) };
    companiesService = { findCompaniesForRagIndex: jest.fn().mockResolvedValue([]) };
    geminiService = {
      embedTexts: jest.fn((texts: string[]) => Promise.resolve(texts.map(vectorFor))),
      getEmbeddingModelName: jest.fn().mockReturnValue(MODEL),
    };
    cronLockService = {
      runExclusive: jest.fn((_name: string, fn: () => Promise<unknown>) => fn()),
    };
    service = new RagIndexerService(
      model as any,
      jobsService as any,
      companiesService as any,
      geminiService as any,
      cronLockService as any,
    );
  });

  it('embeds new jobs and companies and upserts them with hash and model', async () => {
    const j = job('Go Engineer');
    const c = company('MoMo');
    jobsService.searchJobs.mockResolvedValue([j]);
    companiesService.findCompaniesForRagIndex.mockResolvedValue([c]);
    const jobText = buildJobDocumentText(j);
    const companyText = buildCompanyDocumentText(c);

    await expect(service.reconcile()).resolves.toEqual({ embedded: 2, deleted: 0, pending: 0 });

    expect(jobsService.searchJobs).toHaveBeenCalledWith({}, RAG_MAX_INDEXED_JOBS);
    expect(companiesService.findCompaniesForRagIndex).toHaveBeenCalledWith(
      RAG_MAX_INDEXED_COMPANIES,
    );
    expect(geminiService.embedTexts).toHaveBeenCalledWith(
      [jobText, companyText],
      'RETRIEVAL_DOCUMENT',
    );
    expect(model.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { sourceType: 'job', sourceId: j._id },
          update: {
            $set: { vector: vectorFor(jobText), textHash: hashText(jobText), model: MODEL },
          },
          upsert: true,
        },
      },
      {
        updateOne: {
          filter: { sourceType: 'company', sourceId: c._id },
          update: {
            $set: {
              vector: vectorFor(companyText),
              textHash: hashText(companyText),
              model: MODEL,
            },
          },
          upsert: true,
        },
      },
    ]);
  });

  it('skips documents whose text and model are unchanged', async () => {
    const j = job('Go Engineer');
    jobsService.searchJobs.mockResolvedValue([j]);
    existing([
      {
        _id: 'e1',
        sourceType: 'job',
        sourceId: j._id,
        textHash: hashText(buildJobDocumentText(j)),
        model: MODEL,
      },
    ]);

    await expect(service.reconcile()).resolves.toEqual({ embedded: 0, deleted: 0, pending: 0 });
    expect(geminiService.embedTexts).not.toHaveBeenCalled();
  });

  it('re-embeds a document stored with another model', async () => {
    const j = job('Go Engineer');
    jobsService.searchJobs.mockResolvedValue([j]);
    existing([
      {
        _id: 'e1',
        sourceType: 'job',
        sourceId: j._id,
        textHash: hashText(buildJobDocumentText(j)),
        model: 'text-embedding-004',
      },
    ]);

    await expect(service.reconcile()).resolves.toEqual({ embedded: 1, deleted: 0, pending: 0 });
  });

  it('deletes embeddings of jobs that are no longer visible', async () => {
    existing([
      {
        _id: 'gone',
        sourceType: 'job',
        sourceId: new Types.ObjectId(),
        textHash: 'h',
        model: MODEL,
      },
    ]);

    await expect(service.reconcile()).resolves.toEqual({ embedded: 0, deleted: 1, pending: 0 });
    expect(model.deleteMany).toHaveBeenCalledWith({ _id: { $in: ['gone'] } });
  });

  it('stops at the first failed batch and reports the rest as pending', async () => {
    jobsService.searchJobs.mockResolvedValue(
      Array.from({ length: RAG_EMBED_BATCH_SIZE + 10 }, (_, i) => job(`Job ${i}`)),
    );
    geminiService.embedTexts
      .mockImplementationOnce((texts: string[]) => Promise.resolve(texts.map(vectorFor)))
      .mockRejectedValueOnce(new Error('429 Too Many Requests'));

    await expect(service.reconcile()).resolves.toEqual({
      embedded: RAG_EMBED_BATCH_SIZE,
      deleted: 0,
      pending: 10,
    });
    expect(model.bulkWrite).toHaveBeenCalledTimes(1);
  });

  it('embeds at most RAG_MAX_EMBEDS_PER_RUN documents per run', async () => {
    jobsService.searchJobs.mockResolvedValue(
      Array.from({ length: RAG_MAX_EMBEDS_PER_RUN + 20 }, (_, i) => job(`Job ${i}`)),
    );

    await expect(service.reconcile()).resolves.toEqual({
      embedded: RAG_MAX_EMBEDS_PER_RUN,
      deleted: 0,
      pending: 20,
    });
    expect(geminiService.embedTexts).toHaveBeenCalledTimes(
      Math.ceil(RAG_MAX_EMBEDS_PER_RUN / RAG_EMBED_BATCH_SIZE),
    );
  });

  it('writes nothing when the embedding response is not one vector per text', async () => {
    jobsService.searchJobs.mockResolvedValue([job('Go Engineer')]);
    geminiService.embedTexts.mockResolvedValue(undefined);

    await expect(service.reconcile()).resolves.toEqual({ embedded: 0, deleted: 0, pending: 1 });
    expect(model.bulkWrite).not.toHaveBeenCalled();
  });

  it('runs the cron under the cron lock', async () => {
    await service.runReindexCron();

    expect(cronLockService.runExclusive).toHaveBeenCalledWith(
      RAG_REINDEX_CRON,
      expect.any(Function),
    );
    expect(jobsService.searchJobs).toHaveBeenCalled();
  });
});
