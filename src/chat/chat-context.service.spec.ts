import { ChatContextService } from './chat-context.service';

describe('ChatContextService.buildQueryAwareContext', () => {
  const platform = {
    activeJobCount: 100,
    hiringCompaniesCount: 20,
    topSkills: [],
    topCompanies: [],
    jobsByLevel: [],
  };
  const jobs = [
    { _id: 'j1', name: 'Backend', company: { name: 'VNG' }, salary: 1 },
    { _id: 'j2', name: 'Fullstack', company: { name: 'FPT' }, salary: 2 },
  ];
  const stats = {
    total: 38,
    highestSalary: { id: 'j-top', name: 'Lead', company: 'VNG', salary: 173500000 },
  };
  const OPEN_QUESTION = 'Mình muốn làm việc trong môi trường startup';
  let jobsService: {
    searchJobs: jest.Mock;
    getJobSearchStats: jest.Mock;
    getHiringCompanyNames: jest.Mock;
  };
  let companiesService: { findByName: jest.Mock };
  let skillsService: { getAliasMap: jest.Mock };
  let ragRetrievalService: { searchJobs: jest.Mock };
  let cacheManager: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let service: ChatContextService;

  beforeEach(() => {
    jobsService = {
      searchJobs: jest.fn().mockResolvedValue(jobs),
      getJobSearchStats: jest.fn().mockResolvedValue(stats),
      getHiringCompanyNames: jest.fn().mockResolvedValue(['FPT Software', 'VNG', 'AB']),
    };
    companiesService = { findByName: jest.fn().mockResolvedValue([]) };
    skillsService = { getAliasMap: jest.fn().mockResolvedValue({ 'node.js': 'Node.js' }) };
    ragRetrievalService = { searchJobs: jest.fn().mockResolvedValue(jobs) };
    cacheManager = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn(),
    };
    service = new ChatContextService(
      cacheManager as any,
      jobsService as any,
      companiesService as any,
      {} as any,
      {} as any,
      skillsService as any,
      ragRetrievalService as any,
    );
  });

  it('attaches the real total and highest salary next to the ranked jobs', async () => {
    const result = await service.buildQueryAwareContext(
      'Có bao nhiêu việc làm Node.js đang tuyển?',
      platform,
    );

    expect(result.detectedJobs).toEqual(jobs);
    expect(result.jobStats).toEqual({
      skills: ['Node.js'],
      total: 38,
      shown: 2,
      highestSalary: stats.highestSalary,
    });
    expect(ragRetrievalService.searchJobs).toHaveBeenCalledWith({
      query: 'Có bao nhiêu việc làm Node.js đang tuyển?',
      filters: { skills: ['Node.js'] },
      sortBy: 'newest',
      limit: 10,
    });
    expect(jobsService.getJobSearchStats).toHaveBeenCalledWith({ skills: ['Node.js'] });
    expect(result.ragFallback).toBeUndefined();
  });

  it('sorts by salary when the question ranks jobs', async () => {
    await service.buildQueryAwareContext('Job Node.js nào có lương cao nhất?', platform);

    expect(ragRetrievalService.searchJobs).toHaveBeenCalledWith(
      expect.objectContaining({ sortBy: 'salary' }),
    );
  });

  it('still returns the ranked jobs when the stats query fails', async () => {
    jobsService.getJobSearchStats.mockRejectedValue(new Error('db down'));

    const result = await service.buildQueryAwareContext('Việc làm Node.js', platform);

    expect(result.detectedJobs).toEqual(jobs);
    expect(result.jobStats).toBeUndefined();
  });

  it('reads location, level, minimum salary and work form into the filters and stats', async () => {
    const filters = {
      skills: ['Node.js'],
      location: 'ha-noi',
      level: 'Senior',
      minSalary: 30_000_000,
      formOfWork: 'Hybrid',
    };

    const result = await service.buildQueryAwareContext(
      'Việc Node.js senior hybrid ở Hà Nội lương trên 30 triệu',
      platform,
    );

    expect(ragRetrievalService.searchJobs).toHaveBeenCalledWith(
      expect.objectContaining({ filters }),
    );
    expect(jobsService.getJobSearchStats).toHaveBeenCalledWith(filters);
    expect(result.jobStats).toEqual({
      ...filters,
      total: 38,
      shown: 2,
      highestSalary: stats.highestSalary,
    });
  });

  it('asks for no stats when nothing narrows the question', async () => {
    const result = await service.buildQueryAwareContext(OPEN_QUESTION, platform);

    expect(ragRetrievalService.searchJobs).toHaveBeenCalledWith(
      expect.objectContaining({ filters: { skills: [] } }),
    );
    expect(jobsService.getJobSearchStats).not.toHaveBeenCalled();
    expect(result.jobStats).toBeUndefined();
  });

  it('falls back to keyword search and flags it when semantic search fails', async () => {
    ragRetrievalService.searchJobs.mockRejectedValue(new Error('429 Too Many Requests'));

    const result = await service.buildQueryAwareContext('Việc làm Node.js', platform);

    expect(jobsService.searchJobs).toHaveBeenCalledWith({ skills: ['Node.js'] }, 10, 'newest');
    expect(result.detectedJobs).toEqual(jobs);
    expect(result.ragFallback).toBe(true);
  });

  it('flags the fallback without a keyword query when nothing narrows the question', async () => {
    ragRetrievalService.searchJobs.mockRejectedValue(new Error('timeout'));

    const result = await service.buildQueryAwareContext(OPEN_QUESTION, platform);

    expect(jobsService.searchJobs).not.toHaveBeenCalled();
    expect(result.detectedJobs).toEqual([]);
    expect(result.ragFallback).toBe(true);
  });

  it('does not fall back when semantic search finds nothing', async () => {
    ragRetrievalService.searchJobs.mockResolvedValue([]);

    const result = await service.buildQueryAwareContext('Việc làm Node.js', platform);

    expect(jobsService.searchJobs).not.toHaveBeenCalled();
    expect(result.ragFallback).toBeUndefined();
    expect(result.jobStats.shown).toBe(0);
  });

  it('embeds a short follow-up with the previous message but filters on the new one', async () => {
    await service.buildQueryAwareContext('còn ở Hà Nội?', platform, 'Tìm việc Node.js');

    expect(ragRetrievalService.searchJobs).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'Tìm việc Node.js\ncòn ở Hà Nội?',
        filters: { skills: [], location: 'ha-noi' },
      }),
    );
  });

  it('finds a hiring company that is not in the top 10, ignoring case and accents', async () => {
    companiesService.findByName.mockResolvedValue([
      { _id: 'c1', name: 'FPT Software', address: 'HN', description: 'd', jobCount: 15 },
    ]);

    const result = await service.buildQueryAwareContext(
      'FPT Software hiện có bao nhiêu vị trí đang tuyển trên DevLink?',
      platform,
    );

    expect(companiesService.findByName).toHaveBeenCalledWith('FPT Software', 2);
    expect(result.detectedCompanies).toHaveLength(1);
  });

  it('ignores company names shorter than 3 characters', async () => {
    await service.buildQueryAwareContext('ab có tuyển không?', platform);

    expect(companiesService.findByName).not.toHaveBeenCalled();
  });

  it('reads the hiring company list from cache when present', async () => {
    cacheManager.get.mockResolvedValue(['VNG']);

    await service.buildQueryAwareContext('VNG đang tuyển gì?', platform);

    expect(jobsService.getHiringCompanyNames).not.toHaveBeenCalled();
    expect(companiesService.findByName).toHaveBeenCalledWith('VNG', 2);
  });
});
