import { Types } from 'mongoose';
import { RagRetrievalService } from './rag-retrieval.service';
import {
  RAG_CANDIDATE_LIMIT,
  RAG_QUERY_CACHE_TTL_MS,
  RAG_QUERY_EMBED_TIMEOUT_MS,
  RAG_RATE_LIMIT_COOLDOWN_MS,
  RAG_SKILL_BONUS,
} from './rag.constants';

// Unit vectors at a chosen cosine to the query vector [1, 0].
const at = (cosine: number) => [cosine, Math.sqrt(1 - cosine * cosine)];
const QUERY = [1, 0];
const HIGH = at(1);
const MID = at(0.8);
const LOW = at(0);

const job = (name: string, extra: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(),
  name,
  skills: [] as string[],
  salary: 0,
  ...extra,
});

describe('RagRetrievalService', () => {
  let model: { find: jest.Mock };
  let cacheManager: { get: jest.Mock; set: jest.Mock };
  let jobsService: { searchJobs: jest.Mock };
  let companiesService: { findChatCompaniesByIds: jest.Mock };
  let geminiService: {
    embedTexts: jest.Mock;
    getEmbeddingModelName: jest.Mock;
    isRateLimitError: jest.Mock;
  };
  let service: RagRetrievalService;

  const storedVectors = (rows: Array<[{ _id: Types.ObjectId }, number[]]>) =>
    model.find.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: () => Promise.resolve(rows.map(([doc, vector]) => ({ sourceId: doc._id, vector }))),
        }),
      }),
    });
  const search = (filters: Record<string, unknown>, sortBy: 'newest' | 'salary' = 'newest') =>
    service.searchJobs({ query: 'q', filters, sortBy, limit: 10 });

  beforeEach(() => {
    model = { find: jest.fn() };
    storedVectors([]);
    cacheManager = { get: jest.fn().mockResolvedValue(undefined), set: jest.fn() };
    jobsService = { searchJobs: jest.fn().mockResolvedValue([]) };
    companiesService = { findChatCompaniesByIds: jest.fn().mockResolvedValue([]) };
    geminiService = {
      embedTexts: jest.fn().mockResolvedValue([QUERY]),
      getEmbeddingModelName: jest.fn().mockReturnValue('m'),
      isRateLimitError: jest.fn().mockReturnValue(false),
    };
    service = new RagRetrievalService(
      model as any,
      cacheManager as any,
      jobsService as any,
      companiesService as any,
      geminiService as any,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('ranks by similarity and drops weak matches when nothing narrows the search', async () => {
    const [low, mid, high] = [job('low'), job('mid'), job('high')];
    jobsService.searchJobs.mockResolvedValue([low, mid, high]);
    storedVectors([
      [low, LOW],
      [mid, MID],
      [high, HIGH],
    ]);

    await expect(search({ skills: [] })).resolves.toEqual([high, mid]);
    expect(jobsService.searchJobs).toHaveBeenCalledWith({ skills: [] }, RAG_CANDIDATE_LIMIT);
    expect(model.find).toHaveBeenCalledWith({
      sourceType: 'job',
      model: 'm',
      sourceId: { $in: [low._id, mid._id, high._id] },
    });
  });

  it('keeps every job that matches a hard filter and puts unindexed ones last', async () => {
    const [fresh, low, high] = [job('fresh'), job('low'), job('high')];
    jobsService.searchJobs.mockResolvedValue([fresh, low, high]);
    storedVectors([
      [low, LOW],
      [high, HIGH],
    ]);

    await expect(search({ location: 'ha-noi' })).resolves.toEqual([high, low, fresh]);
  });

  it('never shows unindexed jobs when no hard filter vouches for them', async () => {
    const [fresh, high] = [job('fresh'), job('high')];
    jobsService.searchJobs.mockResolvedValue([fresh, high]);
    storedVectors([[high, HIGH]]);

    await expect(search({})).resolves.toEqual([high]);
  });

  it('lifts a job that shares the asked skills', async () => {
    const withSkill = job('go', { skills: ['Go'] });
    const closer = job('closer');
    jobsService.searchJobs.mockResolvedValue([closer, withSkill]);
    // closer beats withSkill on similarity by half the bonus, so only the bonus can reorder them.
    storedVectors([
      [withSkill, MID],
      [closer, at(0.8 + RAG_SKILL_BONUS / 2)],
    ]);

    await expect(search({ skills: ['go'] })).resolves.toEqual([withSkill, closer]);
  });

  it('orders kept jobs by salary when the question ranks by pay', async () => {
    const [high, mid] = [job('high', { salary: 10 }), job('mid', { salary: 50 })];
    jobsService.searchJobs.mockResolvedValue([high, mid]);
    storedVectors([
      [high, HIGH],
      [mid, MID],
    ]);

    await expect(search({}, 'salary')).resolves.toEqual([mid, high]);
  });

  it('returns no jobs without loading vectors when no job matches the filters', async () => {
    await expect(search({ location: 'can-tho' })).resolves.toEqual([]);
    expect(model.find).not.toHaveBeenCalled();
  });

  it('embeds the query with the query task type and a short timeout, then caches it', async () => {
    await search({});
    expect(geminiService.embedTexts).toHaveBeenCalledWith(['q'], 'RETRIEVAL_QUERY', {
      timeoutMs: RAG_QUERY_EMBED_TIMEOUT_MS,
    });
    expect(cacheManager.set).toHaveBeenCalledWith(
      expect.stringMatching(/^rag:qemb:m:[0-9a-f]{64}$/),
      QUERY,
      RAG_QUERY_CACHE_TTL_MS,
    );

    cacheManager.get.mockResolvedValue(QUERY);
    await search({});
    expect(geminiService.embedTexts).toHaveBeenCalledTimes(1);
  });

  it('stops calling Gemini for a while after a rate limit', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    geminiService.embedTexts.mockRejectedValue(new Error('429 Too Many Requests'));
    geminiService.isRateLimitError.mockReturnValue(true);

    await expect(search({})).rejects.toThrow('429');
    await expect(search({})).rejects.toThrow('cooling down');
    expect(geminiService.embedTexts).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000 + RAG_RATE_LIMIT_COOLDOWN_MS + 1);
    geminiService.embedTexts.mockResolvedValue([QUERY]);
    await expect(search({})).resolves.toEqual([]);
  });

  it('returns the closest companies above the threshold in rank order', async () => {
    const [mid, high, low] = [job('MoMo'), job('VNPAY'), job('FPT')];
    storedVectors([
      [mid, MID],
      [high, HIGH],
      [low, LOW],
    ]);
    const summary = (doc: { _id: Types.ObjectId; name: string }) => ({
      _id: doc._id.toString(),
      name: doc.name,
    });
    companiesService.findChatCompaniesByIds.mockResolvedValue([summary(mid), summary(high)]);

    await expect(service.searchCompanies('ví điện tử')).resolves.toEqual([
      summary(high),
      summary(mid),
    ]);
    expect(model.find).toHaveBeenCalledWith({ sourceType: 'company', model: 'm' });
    expect(companiesService.findChatCompaniesByIds).toHaveBeenCalledWith([
      high._id.toString(),
      mid._id.toString(),
    ]);
  });

  it('looks up no company when none is close enough', async () => {
    storedVectors([[job('FPT'), LOW]]);

    await expect(service.searchCompanies('ví điện tử')).resolves.toEqual([]);
    expect(companiesService.findChatCompaniesByIds).not.toHaveBeenCalled();
  });
});
