import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { JobsService } from './jobs.service';
import { JobRepository } from './repositories/job.repository';
import { CompanyFollowerQueueService } from 'src/queues/services/company-follower-queue.service';
import { JobExpirationQueueService } from 'src/queues/services/job-expiration-queue.service';
import { EJobApprovalStatus } from './enums/job-approval-status.enum';
import { EJobListState } from './enums/job-list-state.enum';
import { PUBLIC_JOB_PROJECTION } from './job-visibility.util';
import { IUser } from 'src/users/user.interface';
import { SkillsService } from 'src/skills/skills.service';
import { ERole } from 'src/casl/enums/role.enum';
import { StatisticsCacheService } from 'src/statistics/statistics-cache.service';
import { ListCacheService } from 'src/redis/list-cache.service';
import { CronLockService } from 'src/redis/cron-lock.service';
import { LIST_CACHE_SCOPES, LIST_CACHE_TAGS } from 'src/redis/list-cache.constants';

const hrUser = (companyId: string): IUser => ({
  _id: 'user-hr-1',
  name: 'Henry HR',
  email: 'henry@example.com',
  authProvider: 'local',
  hasPassword: true,
  role: ERole.HR,
  company: { _id: companyId, name: 'Acme' },
  savedJobs: [],
  companyFollowed: [],
});

const superAdminUser = (): IUser => ({
  _id: 'user-admin-1',
  name: 'Admin',
  email: 'admin@example.com',
  authProvider: 'local',
  hasPassword: true,
  role: ERole.SUPER_ADMIN,
  savedJobs: [],
  companyFollowed: [],
});

const publicUser = (): IUser | undefined => undefined;

const activeApprovedJob = (companyId = 'company-1') => ({
  _id: 'job-1',
  name: 'Backend Dev',
  company: { _id: companyId, name: 'Acme' },
  approvalStatus: EJobApprovalStatus.APPROVED,
  isActive: true,
  endDate: new Date(Date.now() + 86400 * 1000), // tomorrow
  createdBy: { email: 'hr@acme.com' },
});

describe('JobsService', () => {
  let service: JobsService;
  let mockJobRepository: jest.Mocked<Partial<JobRepository>>;
  let mockSkillsService: jest.Mocked<Partial<SkillsService>>;
  let mockCompanyFollowerQueueService: jest.Mocked<Partial<CompanyFollowerQueueService>>;
  let mockJobExpirationQueueService: jest.Mocked<Partial<JobExpirationQueueService>>;
  let mockStatisticsCacheService: jest.Mocked<Partial<StatisticsCacheService>>;
  let mockListCacheService: jest.Mocked<Partial<ListCacheService>>;
  let mockCronLockService: { runExclusive: jest.Mock };

  beforeEach(async () => {
    mockJobRepository = {
      validateObjectId: jest.fn(),
      findById: jest.fn(),
      findPaginated: jest.fn(),
      create: jest.fn(),
      updateOne: jest.fn(),
      updateMany: jest.fn(),
      softDeleteById: jest.fn(),
      countDocuments: jest.fn(),
      countJobsOwnedByCompany: jest.fn(),
      findCompanyIdsByJobIds: jest.fn(),
      bulkSoftDelete: jest.fn(),
      findLean: jest.fn(),
      findPublicChatCardJobsByIds: jest.fn(),
      findExpiredJobsLean: jest.fn(),
      aggregate: jest.fn(),
      getCompanySnapshot: jest.fn(),
    };

    mockCompanyFollowerQueueService = {
      addNewJobNotification: jest.fn().mockResolvedValue(undefined),
    };

    mockSkillsService = {
      normalizeControlledSkills: jest.fn().mockImplementation(async skills => skills ?? []),
    };

    mockJobExpirationQueueService = {
      addExpiredJobNotification: jest.fn().mockResolvedValue(undefined),
    };

    mockStatisticsCacheService = {
      clearAdminDashboard: jest.fn().mockResolvedValue(undefined),
      clearHrDashboards: jest.fn().mockResolvedValue(undefined),
      clearTopHiringCompanies: jest.fn().mockResolvedValue(undefined),
    };
    mockListCacheService = {
      getOrSet: jest.fn().mockImplementation(async ({ loader }) => loader()),
      reclaimByTags: jest.fn().mockResolvedValue(undefined),
    };

    mockCronLockService = {
      runExclusive: jest.fn(async (_name: string, fn: () => Promise<unknown>) => {
        await fn();
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JobsService,
        { provide: JobRepository, useValue: mockJobRepository },
        { provide: SkillsService, useValue: mockSkillsService },
        { provide: CompanyFollowerQueueService, useValue: mockCompanyFollowerQueueService },
        { provide: JobExpirationQueueService, useValue: mockJobExpirationQueueService },
        { provide: StatisticsCacheService, useValue: mockStatisticsCacheService },
        { provide: ListCacheService, useValue: mockListCacheService },
        { provide: CronLockService, useValue: mockCronLockService },
      ],
    }).compile();

    service = module.get<JobsService>(JobsService);
  });

  describe('findAll', () => {
    const paginatedResponse = (items: any[], total = items.length) => ({
      result: items,
      totalItems: total,
      totalPages: Math.ceil(total / 10),
    });

    it('HR users only receive jobs scoped to their own company', async () => {
      const companyId = '507f1f77bcf86cd799439041';
      mockJobRepository.findPaginated.mockResolvedValue(
        paginatedResponse([activeApprovedJob(companyId)]),
      );

      await service.findAll(1, 10, '', hrUser(companyId));

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      // The HR company ID filter must be present
      expect(passedFilter['company._id']).toBeDefined();
    });

    it('public users receive only APPROVED active non-expired jobs filter', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, '', publicUser());

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.isActive).toBe(true);
      expect(passedFilter.approvalStatus).toBe(EJobApprovalStatus.APPROVED);
    });

    it('SUPER_ADMIN sees all jobs without visibility filter', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, '', superAdminUser());

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.isActive).toBeUndefined();
      expect(passedFilter.approvalStatus).toBeUndefined();
    });

    it('strips dangerous operators from the query string', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      // Simulate aqp parsing that would produce a $where operator
      await service.findAll(1, 10, '$where=1==1', publicUser());

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter['$where']).toBeUndefined();
    });

    it('strips fields not in the allowlist', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, 'unknownField=xyz', publicUser());

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter['unknownField']).toBeUndefined();
    });

    it('uses safe defaults when page/limit are not numbers', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(NaN, NaN, '', publicUser());

      const [, offset, limit] = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0];
      expect(offset).toBe(0);
      expect(limit).toBe(10);
    });

    it('clamps limit to 100', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      const response = await service.findAll(1, 1000, '', publicUser());

      const [, offset, limit] = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0];
      expect(offset).toBe(0);
      expect(limit).toBe(100);
      expect(response.meta.pagination.per_page).toBe(100);
    });

    it('escapes client regex in name filters', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, 'name=/(a%2B)%2B$/i', publicUser());

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.name.source).toBe('\\(a\\+\\)\\+\\$');
    });

    it('returns correct pagination meta', async () => {
      mockJobRepository.findPaginated.mockResolvedValue({
        result: [],
        totalItems: 25,
        totalPages: 3,
      });

      const response = await service.findAll(2, 10, '', publicUser());

      expect(response.meta.pagination.total).toBe(25);
      expect(response.meta.pagination.total_pages).toBe(3);
    });

    it('normalizes skill filters through the catalog before querying', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));
      mockSkillsService.normalizeControlledSkills.mockResolvedValue(['TypeScript']);

      await service.findAll(1, 10, 'skills=typescript', publicUser());

      expect(mockSkillsService.normalizeControlledSkills).toHaveBeenCalledWith(['typescript']);
      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.skills).toEqual({ $in: ['TypeScript'] });
    });

    it('maps legacy location filters to canonical locationCode values', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, 'location=/Ha%20Noi/i', publicUser());

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.locationCode).toBe('ha-noi');
      expect(passedFilter.location).toBeUndefined();
    });

    it('returns cached data without querying the repository', async () => {
      const cachedResponse = {
        result: [activeApprovedJob()],
        meta: { pagination: { current_page: 1, per_page: 10, total_pages: 1, total: 1 } },
      };
      mockListCacheService.getOrSet.mockResolvedValue(cachedResponse);

      const result = await service.findAll(1, 10, '', publicUser());

      expect(result).toEqual(cachedResponse);
      expect(mockJobRepository.findPaginated).not.toHaveBeenCalled();
    });

    it('uses separate cache scopes for public, HR, and SUPER_ADMIN list variants', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, '', publicUser());
      await service.findAll(1, 10, '', hrUser('507f1f77bcf86cd799439041'));
      await service.findAll(1, 10, '', superAdminUser());

      const scopes = mockListCacheService.getOrSet.mock.calls.map(call => call[0].keyInput.scope);
      expect(scopes).toEqual([
        LIST_CACHE_SCOPES.PUBLIC,
        LIST_CACHE_SCOPES.hr('507f1f77bcf86cd799439041'),
        LIST_CACHE_SCOPES.SUPER_ADMIN,
      ]);
    });

    it('applies the public projection only to the public list scope', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, '', publicUser());
      await service.findAll(1, 10, '', hrUser('507f1f77bcf86cd799439041'));
      await service.findAll(1, 10, '', superAdminUser());

      const projections = mockJobRepository.findPaginated.mock.calls.map(call => call[4]);
      expect(projections).toEqual([PUBLIC_JOB_PROJECTION, undefined, undefined]);
    });

    it('adds the state for an admin without dropping the keyword', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, '', superAdminUser(), 'c++', EJobListState.PENDING);

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.$and).toEqual([
        { $or: [{ name: /c\+\+/i }, { skills: /c\+\+/i }, { 'company.name': /c\+\+/i }] },
        { approvalStatus: EJobApprovalStatus.PENDING },
      ]);
    });

    it('ignores the state for public callers', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));

      await service.findAll(1, 10, '', publicUser(), undefined, EJobListState.PENDING);

      const passedFilter = (mockJobRepository.findPaginated as jest.Mock).mock.calls[0][0];
      expect(passedFilter.approvalStatus).toBe(EJobApprovalStatus.APPROVED);
      expect(passedFilter.$and).toBeUndefined();
    });

    it('keeps different date ranges and states apart in the cache, but not the server time', async () => {
      mockJobRepository.findPaginated.mockResolvedValue(paginatedResponse([]));
      const keyOf = async (query: string, state?: EJobListState) => {
        mockListCacheService.getOrSet.mockClear();
        await service.findAll(1, 10, query, superAdminUser(), undefined, state);
        return JSON.stringify(mockListCacheService.getOrSet.mock.calls[0][0].keyInput);
      };

      const week = await keyOf('createdAt>=2026-11-19T00:00:00.000Z');
      expect(await keyOf('createdAt>=2026-10-27T00:00:00.000Z')).not.toBe(week);
      expect(await keyOf('createdAt>=2026-11-19T00:00:00.000Z')).toBe(week);

      const active = await keyOf('', EJobListState.ACTIVE);
      expect(await keyOf('', EJobListState.PENDING)).not.toBe(active);
      expect(await keyOf('', EJobListState.ACTIVE)).toBe(active);

      mockListCacheService.getOrSet.mockClear();
      await service.findAll(1, 10, '', publicUser());
      expect(mockListCacheService.getOrSet.mock.calls[0][0].keyInput.payload).toEqual(
        expect.objectContaining({ filter: {} }),
      );
    });
  });

  describe('countByState', () => {
    it('counts every state inside the caller scope and ignores the tab fields', async () => {
      (mockJobRepository.countDocuments as jest.Mock).mockResolvedValue(3);
      const companyId = '507f1f77bcf86cd799439041';

      const counts = await service.countByState(
        'approvalStatus=PENDING&isActive=true&level=Senior',
        hrUser(companyId),
      );

      expect(counts).toEqual({
        ALL: 3,
        PENDING: 3,
        ACTIVE: 3,
        PAUSED: 3,
        REJECTED: 3,
        EXPIRED: 3,
      });
      const [base] = (mockJobRepository.countDocuments as jest.Mock).mock.calls[0];
      expect(base).toEqual({ level: 'Senior', 'company._id': expect.anything() });
      const [pending] = (mockJobRepository.countDocuments as jest.Mock).mock.calls[1];
      expect(pending.$and[0]).toEqual(base);
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException for a non-approved job when viewed by a public user', async () => {
      mockJobRepository.findById.mockResolvedValue({
        ...activeApprovedJob(),
        approvalStatus: EJobApprovalStatus.PENDING,
      } as any);

      await expect(service.findOne('job-1', publicUser())).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException for an inactive job when viewed by a public user', async () => {
      mockJobRepository.findById.mockResolvedValue({
        ...activeApprovedJob(),
        isActive: false,
      } as any);

      await expect(service.findOne('job-1', publicUser())).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when the job does not exist (or is soft-deleted)', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.findOne('job-1', superAdminUser())).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException (not 400) when HR views a job of another company', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('other-company') as any);

      await expect(service.findOne('job-1', hrUser('my-company'))).rejects.toThrow(
        NotFoundException,
      );
    });

    it('hides audit fields from public callers but not from SUPER_ADMIN or own HR', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);

      await service.findOne('job-1', publicUser());
      await service.findOne('job-1', superAdminUser());
      await service.findOne('job-1', hrUser('my-company'));

      expect(mockJobRepository.findById.mock.calls).toEqual([
        ['job-1', PUBLIC_JOB_PROJECTION],
        ['job-1', undefined],
        ['job-1', undefined],
      ]);
    });

    it('SUPER_ADMIN can view any job regardless of status', async () => {
      const pendingJob = { ...activeApprovedJob(), approvalStatus: EJobApprovalStatus.PENDING };
      mockJobRepository.findById.mockResolvedValue(pendingJob as any);

      const result = await service.findOne('job-1', superAdminUser());
      expect(result).toEqual(pendingJob);
    });
  });

  describe('findPublicChatCardJobsByIds', () => {
    it('deduplicates incoming IDs before querying the repository', async () => {
      const job = activeApprovedJob();
      mockJobRepository.findPublicChatCardJobsByIds.mockResolvedValue([job] as any);

      const result = await service.findPublicChatCardJobsByIds(['job-1', 'job-2', 'job-1']);

      expect(mockJobRepository.findPublicChatCardJobsByIds).toHaveBeenCalledWith([
        'job-1',
        'job-2',
      ]);
      expect(result).toEqual([job]);
    });

    it('returns early when no IDs are provided', async () => {
      const result = await service.findPublicChatCardJobsByIds([]);

      expect(result).toEqual([]);
      expect(mockJobRepository.findPublicChatCardJobsByIds).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('throws ForbiddenException when HR updates a job of another company', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('other-company') as any);

      await expect(
        service.update('job-1', { name: 'Updated' } as any, hrUser('my-company')),
      ).rejects.toThrow(ForbiddenException);

      expect(mockJobRepository.updateOne).not.toHaveBeenCalled();
    });

    it('allows HR to update their own company job', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update('job-1', { name: 'Updated' } as any, hrUser('my-company'));

      expect(mockJobRepository.updateOne).toHaveBeenCalledWith(
        { _id: 'job-1' },
        expect.objectContaining({ name: 'Updated' }),
      );
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
    });

    it('sends an approved job back to PENDING when HR edits its content', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update('job-1', { description: 'changed' } as any, hrUser('my-company'));

      expect(mockJobRepository.updateOne).toHaveBeenCalledWith(
        { _id: 'job-1' },
        expect.objectContaining({
          approvalStatus: EJobApprovalStatus.PENDING,
          approvedBy: null,
          approvedAt: null,
          approvalNote: null,
        }),
      );
    });

    it('keeps an approved job approved when HR only changes scheduling fields', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update('job-1', { isActive: false } as any, hrUser('my-company'));

      expect(mockJobRepository.updateOne.mock.calls[0][1]).not.toHaveProperty('approvalStatus');
    });

    it('keeps an approved job approved when SUPER_ADMIN edits its content', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update('job-1', { description: 'changed' } as any, superAdminUser());

      expect(mockJobRepository.updateOne.mock.calls[0][1]).not.toHaveProperty('approvalStatus');
    });

    it('allows SUPER_ADMIN to update any job', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('some-company') as any);
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update('job-1', { name: 'Updated by admin' } as any, superAdminUser());

      expect(mockJobRepository.updateOne).toHaveBeenCalled();
    });

    it('throws NotFoundException when the job does not exist', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(
        service.update('job-1', { name: 'X' } as any, hrUser('my-company')),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects HR moving their own job to another company', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);

      await expect(
        service.update('job-1', { company: { _id: 'other-company' } } as any, hrUser('my-company')),
      ).rejects.toThrow(ForbiddenException);

      expect(mockJobRepository.getCompanySnapshot).not.toHaveBeenCalled();
      expect(mockJobRepository.updateOne).not.toHaveBeenCalled();
    });

    it('allows SUPER_ADMIN to move a job to another company', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('a') as any);
      mockJobRepository.getCompanySnapshot.mockResolvedValue({ _id: 'b', name: 'B' } as any);
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update('job-1', { company: { _id: 'b' } } as any, superAdminUser());

      expect(mockJobRepository.updateOne).toHaveBeenCalledWith(
        { _id: 'job-1' },
        expect.objectContaining({ company: { _id: 'b', name: 'B' } }),
      );
    });
  });

  describe('remove', () => {
    it('throws ForbiddenException when HR deletes a job of another company', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('other-company') as any);

      await expect(service.remove('job-1', hrUser('my-company'))).rejects.toThrow(
        ForbiddenException,
      );

      expect(mockJobRepository.softDeleteById).not.toHaveBeenCalled();
    });

    it('allows HR to delete their own company job', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('my-company') as any);
      mockJobRepository.softDeleteById.mockResolvedValue({ deleted: 1 } as any);

      await service.remove('job-1', hrUser('my-company'));

      expect(mockJobRepository.softDeleteById).toHaveBeenCalledWith(
        'job-1',
        expect.objectContaining({ email: 'henry@example.com' }),
      );
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
    });

    it('allows SUPER_ADMIN to delete any job', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('some-company') as any);
      mockJobRepository.softDeleteById.mockResolvedValue({ deleted: 1 } as any);

      await service.remove('job-1', superAdminUser());

      expect(mockJobRepository.softDeleteById).toHaveBeenCalled();
    });

    it('throws NotFoundException when the job does not exist', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.remove('job-1', hrUser('my-company'))).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('bulkRemove', () => {
    it('throws ForbiddenException when HR attempts to delete jobs from another company', async () => {
      // Fewer owned jobs than requested
      mockJobRepository.countJobsOwnedByCompany.mockResolvedValue(1);

      await expect(service.bulkRemove(['job-1', 'job-2'], hrUser('my-company'))).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('allows HR to bulk-delete their own jobs', async () => {
      mockJobRepository.countJobsOwnedByCompany.mockResolvedValue(2);
      mockJobRepository.bulkSoftDelete.mockResolvedValue({ deleted: 2, failed: [] } as any);

      await service.bulkRemove(['job-1', 'job-2'], hrUser('my-company'));

      expect(mockJobRepository.bulkSoftDelete).toHaveBeenCalled();
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
    });

    it('SUPER_ADMIN bulk-deletes without company check', async () => {
      mockJobRepository.findCompanyIdsByJobIds.mockResolvedValue(['company-1']);
      mockJobRepository.bulkSoftDelete.mockResolvedValue({ deleted: 3, failed: [] } as any);

      await service.bulkRemove(['job-1', 'job-2', 'job-3'], superAdminUser());

      expect(mockJobRepository.countJobsOwnedByCompany).not.toHaveBeenCalled();
      expect(mockJobRepository.findCompanyIdsByJobIds).toHaveBeenCalledWith([
        'job-1',
        'job-2',
        'job-3',
      ]);
      expect(mockJobRepository.bulkSoftDelete).toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('returns _id and createdAt on success', async () => {
      const fakeJob = { _id: 'new-job', createdAt: new Date(), company: { _id: 'c1', name: 'X' } };
      mockSkillsService.normalizeControlledSkills.mockResolvedValue(['TypeScript', 'NestJS']);
      mockJobRepository.getCompanySnapshot.mockResolvedValue({ _id: 'c1', name: 'X' } as any);
      mockJobRepository.create.mockResolvedValue(fakeJob as any);

      const result = await service.create(
        { company: { _id: 'c1' }, skills: ['typescript', 'nestjs'], locationCode: 'ha-noi' } as any,
        hrUser('c1'),
      );

      expect(mockSkillsService.normalizeControlledSkills).toHaveBeenCalledWith([
        'typescript',
        'nestjs',
      ]);
      expect(mockJobRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          skills: ['TypeScript', 'NestJS'],
          location: 'Hà Nội',
          locationCode: 'ha-noi',
        }),
      );
      expect(result._id).toBe('new-job');
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
      expect(mockListCacheService.reclaimByTags).toHaveBeenCalledWith([
        LIST_CACHE_TAGS.jobs.all,
        LIST_CACHE_TAGS.companies.company('c1'),
      ]);
    });

    it('does not notify company followers while the job is still PENDING', async () => {
      mockJobRepository.getCompanySnapshot.mockResolvedValue({ _id: 'c1', name: 'X' } as any);
      mockJobRepository.create.mockResolvedValue({
        _id: 'j1',
        createdAt: new Date(),
        company: { _id: 'c1', name: 'X' },
      } as any);

      await service.create({ company: { _id: 'c1' }, locationCode: 'ha-noi' } as any, hrUser('c1'));

      expect(mockCompanyFollowerQueueService.addNewJobNotification).not.toHaveBeenCalled();
    });

    it('rejects HR creating a job for another company before touching the DB', async () => {
      await expect(
        service.create({ company: { _id: 'other' }, locationCode: 'ha-noi' } as any, hrUser('c1')),
      ).rejects.toThrow(ForbiddenException);

      expect(mockJobRepository.getCompanySnapshot).not.toHaveBeenCalled();
      expect(mockJobRepository.create).not.toHaveBeenCalled();
    });

    it('rejects HR without a company', async () => {
      const hrWithoutCompany = { ...hrUser('c1'), company: undefined };

      await expect(
        service.create({ company: { _id: 'c1' }, locationCode: 'ha-noi' } as any, hrWithoutCompany),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows SUPER_ADMIN to create a job for any company', async () => {
      mockJobRepository.getCompanySnapshot.mockResolvedValue({ _id: 'c9', name: 'Y' } as any);
      mockJobRepository.create.mockResolvedValue({
        _id: 'j9',
        createdAt: new Date(),
        company: { _id: 'c9', name: 'Y' },
      } as any);

      await expect(
        service.create({ company: { _id: 'c9' }, locationCode: 'ha-noi' } as any, superAdminUser()),
      ).resolves.toEqual(expect.objectContaining({ _id: 'j9' }));
    });
  });

  describe('approveJob', () => {
    const pendingJob = () => ({
      ...activeApprovedJob('c1'),
      approvalStatus: EJobApprovalStatus.PENDING,
      company: { _id: 'c1', name: 'Acme' },
    });

    beforeEach(() => {
      mockJobRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);
    });

    it('notifies company followers when a PENDING job becomes APPROVED', async () => {
      mockJobRepository.findById.mockResolvedValue(pendingJob() as any);

      await service.approveJob(
        'job-1',
        { status: EJobApprovalStatus.APPROVED } as any,
        superAdminUser(),
      );

      expect(mockCompanyFollowerQueueService.addNewJobNotification).toHaveBeenCalledWith({
        jobId: 'job-1',
        companyId: 'c1',
        jobName: 'Backend Dev',
        companyName: 'Acme',
      });
    });

    it('does not notify followers when a job is rejected', async () => {
      mockJobRepository.findById.mockResolvedValue(pendingJob() as any);

      await service.approveJob(
        'job-1',
        { status: EJobApprovalStatus.REJECTED } as any,
        superAdminUser(),
      );

      expect(mockCompanyFollowerQueueService.addNewJobNotification).not.toHaveBeenCalled();
    });

    it('does not notify again when an already approved job is re-approved', async () => {
      mockJobRepository.findById.mockResolvedValue(activeApprovedJob('c1') as any);

      await service.approveJob(
        'job-1',
        { status: EJobApprovalStatus.APPROVED } as any,
        superAdminUser(),
      );

      expect(mockCompanyFollowerQueueService.addNewJobNotification).not.toHaveBeenCalled();
    });

    it('marks the job as announced with a conditional update', async () => {
      mockJobRepository.findById.mockResolvedValue(pendingJob() as any);

      await service.approveJob(
        'job-1',
        { status: EJobApprovalStatus.APPROVED } as any,
        superAdminUser(),
      );

      expect(mockJobRepository.updateOne).toHaveBeenCalledWith(
        { _id: 'job-1', followersNotifiedAt: null },
        { $set: { followersNotifiedAt: expect.any(Date) } },
      );
    });

    it('does not notify again when a job edited back to PENDING is approved again', async () => {
      mockJobRepository.findById.mockResolvedValue(pendingJob() as any);
      mockJobRepository.updateOne
        .mockResolvedValueOnce({ modifiedCount: 1 } as any) // approval fields
        .mockResolvedValueOnce({ modifiedCount: 0 } as any); // followersNotifiedAt already set

      await service.approveJob(
        'job-1',
        { status: EJobApprovalStatus.APPROVED } as any,
        superAdminUser(),
      );

      expect(mockCompanyFollowerQueueService.addNewJobNotification).not.toHaveBeenCalled();
    });

    it('still approves when queueing the notification fails', async () => {
      mockJobRepository.findById.mockResolvedValue(pendingJob() as any);
      mockCompanyFollowerQueueService.addNewJobNotification.mockRejectedValue(
        new Error('Queue down'),
      );

      await expect(
        service.approveJob(
          'job-1',
          { status: EJobApprovalStatus.APPROVED } as any,
          superAdminUser(),
        ),
      ).resolves.toEqual({ _id: 'job-1', approvalStatus: EJobApprovalStatus.APPROVED });
    });
  });

  describe('searchJobs', () => {
    const CHAT_JOB_SELECT =
      'name company location locationCode skills level salary formOfWork description';

    it('normalizes legacy text locations to exact locationCode filters', async () => {
      mockJobRepository.findLean.mockResolvedValue([]);

      await service.searchJobs({ location: 'Ho Chi Minh City' });

      expect(mockJobRepository.findLean).toHaveBeenCalledWith(
        expect.objectContaining({ locationCode: 'ho-chi-minh' }),
        CHAT_JOB_SELECT,
        { createdAt: -1 },
        10,
      );
    });

    it('matches a location outside the catalog literally, not as a regex', async () => {
      mockJobRepository.findLean.mockResolvedValue([]);

      await service.searchJobs({ location: '(a+)+$' });

      expect(mockJobRepository.findLean.mock.calls[0][0].location).toEqual({
        $regex: '\\(a\\+\\)\\+\\$',
        $options: 'i',
      });
    });

    // Job skills are catalog labels, so "Java" must not match "JavaScript"; unknown skills stay a substring match.
    it('matches catalog skills exactly and unknown skills by substring', async () => {
      (mockSkillsService as any).normalizeExtractedSkills = jest
        .fn()
        .mockResolvedValue({ normalizedSkills: ['Java'], unmappedSkills: ['Bun'] });
      mockJobRepository.findLean.mockResolvedValue([]);

      await service.searchJobs({ skills: ['java', 'Bun'] });
      await service.findMatchingJobs(['java', 'Bun']);

      for (const [filter] of mockJobRepository.findLean.mock.calls) {
        expect(filter.skills).toEqual({ $in: ['Java', /Bun/i] });
      }
    });

    it('sorts by salary when asked to rank', async () => {
      mockJobRepository.findLean.mockResolvedValue([]);

      await service.searchJobs({}, 10, 'salary');

      expect(mockJobRepository.findLean).toHaveBeenCalledWith(
        expect.any(Object),
        CHAT_JOB_SELECT,
        { salary: -1, createdAt: -1 },
        10,
      );
    });

    // Levels are stored as EJobLevel values ("Senior"); upper-casing them never matched.
    it('filters by level as stored, minimum salary and form of work', async () => {
      mockJobRepository.findLean.mockResolvedValue([]);

      await service.searchJobs({ level: 'Senior', minSalary: 30_000_000, formOfWork: 'Hybrid' });

      expect(mockJobRepository.findLean.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          level: 'Senior',
          salary: { $gte: 30_000_000 },
          formOfWork: 'Hybrid',
          isDeleted: false,
        }),
      );
    });
  });

  describe('getJobSearchStats', () => {
    it('returns the total and the highest-paid job for the same filter as searchJobs', async () => {
      (mockSkillsService as any).normalizeExtractedSkills = jest
        .fn()
        .mockResolvedValue({ normalizedSkills: ['Node.js'], unmappedSkills: [] });
      mockJobRepository.countDocuments.mockResolvedValue(38);
      mockJobRepository.findLean.mockResolvedValue([
        {
          _id: { toString: () => 'job-vng' },
          name: 'Lead Engineering Manager',
          company: { name: 'VNG' },
          salary: 173500000,
        },
      ] as any);

      const stats = await service.getJobSearchStats({ skills: ['Node.js'] });

      expect(stats).toEqual({
        total: 38,
        highestSalary: {
          id: 'job-vng',
          name: 'Lead Engineering Manager',
          company: 'VNG',
          salary: 173500000,
        },
      });
      const countFilter = mockJobRepository.countDocuments.mock.calls[0][0];
      expect(countFilter).toEqual(expect.objectContaining({ isDeleted: false }));
      expect(countFilter.skills).toEqual({ $in: ['Node.js'] });
      expect(mockJobRepository.findLean).toHaveBeenCalledWith(
        expect.objectContaining({ skills: countFilter.skills, salary: { $gt: 0 } }),
        'name company salary',
        { salary: -1 },
        1,
      );
    });

    it('returns null highestSalary when no job has a salary', async () => {
      mockJobRepository.countDocuments.mockResolvedValue(0);
      mockJobRepository.findLean.mockResolvedValue([]);

      await expect(service.getJobSearchStats()).resolves.toEqual({
        total: 0,
        highestSalary: null,
      });
    });

    it('keeps the minimum salary when looking for the highest-paid job', async () => {
      mockJobRepository.countDocuments.mockResolvedValue(3);
      mockJobRepository.findLean.mockResolvedValue([]);

      await service.getJobSearchStats({ minSalary: 30_000_000 });

      expect(mockJobRepository.countDocuments.mock.calls[0][0].salary).toEqual({
        $gte: 30_000_000,
      });
      expect(mockJobRepository.findLean.mock.calls[0][0].salary).toEqual({
        $gte: 30_000_000,
        $gt: 0,
      });
    });
  });

  describe('findPublicChatJobDetail', () => {
    it('loads one public job with its description and work form', async () => {
      const job = { _id: 'job-1', name: 'Go Engineer', description: '<p>Build</p>' };
      mockJobRepository.findPublicChatCardJobsByIds.mockResolvedValue([job] as any);

      await expect(service.findPublicChatJobDetail('job-1')).resolves.toBe(job);
      expect(mockJobRepository.findPublicChatCardJobsByIds).toHaveBeenCalledWith(
        ['job-1'],
        'name company location locationCode skills level salary formOfWork description',
      );
    });

    it('returns null when the job is not public', async () => {
      mockJobRepository.findPublicChatCardJobsByIds.mockResolvedValue([]);

      await expect(service.findPublicChatJobDetail('job-1')).resolves.toBeNull();
    });
  });

  describe('getHiringCompanyNames', () => {
    it('lists distinct company names of active jobs and drops empty values', async () => {
      mockJobRepository.aggregate.mockResolvedValue([
        { _id: 'FPT Software' },
        { _id: 'VNG' },
        { _id: null },
        { _id: '' },
      ] as any);

      await expect(service.getHiringCompanyNames()).resolves.toEqual(['FPT Software', 'VNG']);

      const pipeline = mockJobRepository.aggregate.mock.calls[0][0] as any[];
      expect(pipeline[0].$match).toEqual(expect.objectContaining({ isDeleted: false }));
      expect(pipeline[1]).toEqual({ $group: { _id: '$company.name' } });
      expect(pipeline[2]).toEqual({ $limit: 500 });
    });
  });

  describe('runExpiredJobsCron', () => {
    it('runs expired job handling through the cron lock', async () => {
      mockJobRepository.findExpiredJobsLean.mockResolvedValue([]);

      await service.runExpiredJobsCron();

      expect(mockCronLockService.runExclusive).toHaveBeenCalledWith(
        'deactivate-expired-jobs',
        expect.any(Function),
      );
      expect(mockJobRepository.findExpiredJobsLean).toHaveBeenCalled();
    });
  });

  describe('handleExpiredJobs', () => {
    const expiredJob = (id: string) => ({
      _id: id,
      name: `Job ${id}`,
      company: { _id: 'company-1', name: 'Acme' },
      createdBy: { email: 'hr@example.com' },
      endDate: new Date('2026-11-01T00:00:00.000Z'),
    });

    it('deactivates expired jobs batch by batch until none remain', async () => {
      mockJobRepository.findExpiredJobsLean
        .mockResolvedValueOnce([expiredJob('a'), expiredJob('b')] as any)
        .mockResolvedValueOnce([expiredJob('c')] as any)
        .mockResolvedValueOnce([]);
      mockJobRepository.updateMany
        .mockResolvedValueOnce({ modifiedCount: 2 } as any)
        .mockResolvedValueOnce({ modifiedCount: 1 } as any);

      await service.handleExpiredJobs();

      expect(mockJobRepository.findExpiredJobsLean).toHaveBeenCalledTimes(3);
      expect(mockJobRepository.findExpiredJobsLean).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
        '_id name company createdBy endDate',
        500,
      );
      expect(mockJobRepository.updateMany).toHaveBeenNthCalledWith(
        1,
        { _id: { $in: ['a', 'b'] } },
        { isActive: false },
      );
      expect(mockListCacheService.reclaimByTags).toHaveBeenCalledTimes(2);
      expect(mockJobExpirationQueueService.addExpiredJobNotification).toHaveBeenCalledTimes(3);
      expect(mockJobExpirationQueueService.addExpiredJobNotification).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: 'a', endDate: '2026-11-01T00:00:00.000Z' }),
      );
    });

    it('stops instead of looping when a batch cannot be deactivated', async () => {
      mockJobRepository.findExpiredJobsLean.mockResolvedValue([expiredJob('a')] as any);
      mockJobRepository.updateMany.mockResolvedValue({ modifiedCount: 0 } as any);

      await service.handleExpiredJobs();

      expect(mockJobRepository.findExpiredJobsLean).toHaveBeenCalledTimes(1);
      expect(mockJobExpirationQueueService.addExpiredJobNotification).not.toHaveBeenCalled();
    });
  });
});
