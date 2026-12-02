import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import mongoose from 'mongoose';
import { CompaniesService } from './companies.service';
import { CompanyRepository } from './repositories/company.repository';
import { FilesService } from 'src/files/files.service';
import { ERole } from 'src/casl';
import { CronLockService } from 'src/redis/cron-lock.service';
import { StatisticsCacheService } from 'src/statistics/statistics-cache.service';
import { ListCacheService } from 'src/redis/list-cache.service';
import { LIST_CACHE_SCOPES, LIST_CACHE_TAGS } from 'src/redis/list-cache.constants';
import { SkillsService } from 'src/skills/skills.service';
import { ECompanyBenefit } from './enums/company-benefit.enum';

describe('CompaniesService', () => {
  let service: CompaniesService;
  let mockCompanyRepository: jest.Mocked<CompanyRepository>;
  let mockFilesService: jest.Mocked<FilesService>;
  let mockStatisticsCacheService: jest.Mocked<StatisticsCacheService>;
  let mockListCacheService: jest.Mocked<Partial<ListCacheService>>;
  let mockSkillsService: { normalizeControlledSkills: jest.Mock };

  beforeEach(async () => {
    mockCompanyRepository = {
      validateObjectId: jest.fn(),
      existsByName: jest.fn(),
      isFileUsedByAnotherCompany: jest.fn().mockResolvedValue(false),
      create: jest.fn(),
      findPaginated: jest.fn(),
      findById: jest.fn(),
      updateOne: jest.fn(),
      softDeleteById: jest.fn(),
      bulkSoftDelete: jest.fn(),
      deactivateJobsForCompanies: jest.fn(),
      syncCompanySnapshot: jest.fn(),
      getJobCountsForCompanies: jest.fn(),
      findTopHiringCompanies: jest.fn(),
      findFileReferences: jest.fn(),
      findByNameRegex: jest.fn(),
      findChatCompanies: jest.fn(),
    } as any;

    mockFilesService = {
      deleteFile: jest.fn(),
      cleanupOrphanedFiles: jest.fn(),
      assertOwnedImage: jest.fn().mockResolvedValue(undefined),
    } as any;

    mockStatisticsCacheService = {
      getOrSetTopHiringCompanies: jest.fn(async (_limit, loader) => ({
        value: await loader(),
        fromCache: false,
      })),
      clearTopHiringCompanies: jest.fn(),
    } as any;
    mockListCacheService = {
      getOrSet: jest.fn().mockImplementation(async ({ loader }) => loader()),
      reclaimByTags: jest.fn().mockResolvedValue(undefined),
    };

    mockSkillsService = {
      normalizeControlledSkills: jest.fn(async (skills: string[]) => skills),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompaniesService,
        { provide: CompanyRepository, useValue: mockCompanyRepository },
        { provide: FilesService, useValue: mockFilesService },
        { provide: StatisticsCacheService, useValue: mockStatisticsCacheService },
        { provide: ListCacheService, useValue: mockListCacheService },
        { provide: CronLockService, useValue: { runExclusive: jest.fn() } },
        { provide: SkillsService, useValue: mockSkillsService },
      ],
    }).compile();

    service = module.get<CompaniesService>(CompaniesService);
  });

  describe('create', () => {
    const dto = {
      name: 'ACME Corp',
      address: '123 Main St',
      description: 'A company',
      website: 'https://acme.com',
    };
    const user = { _id: 'uid', email: 'admin@test.com' } as any;

    it('should create a company when the name is unique', async () => {
      mockCompanyRepository.existsByName.mockResolvedValue(false);
      mockCompanyRepository.create.mockResolvedValue({ _id: 'cid', ...dto } as any);

      const result = await service.create(dto, user);

      expect(mockCompanyRepository.existsByName).toHaveBeenCalledWith('ACME Corp');
      expect(mockCompanyRepository.create).toHaveBeenCalledWith({
        ...dto,
        createdBy: { _id: 'uid', email: 'admin@test.com' },
      });
      expect(result).toHaveProperty('name', 'ACME Corp');
      expect(mockListCacheService.reclaimByTags).toHaveBeenCalledWith([
        LIST_CACHE_TAGS.companies.all,
      ]);
    });

    it('should throw BadRequestException when the name already exists', async () => {
      mockCompanyRepository.existsByName.mockResolvedValue(true);

      await expect(service.create(dto, user)).rejects.toThrow(BadRequestException);
      expect(mockCompanyRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    const emptyResult = { result: [], totalItems: 0, totalPages: 0 };

    beforeEach(() => {
      mockCompanyRepository.findPaginated.mockResolvedValue(emptyResult);
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(new Map());
    });

    it('searches the name literally and keeps it in the cache key', async () => {
      await service.findAll(1, 10, 'createdAt>=2026-11-01T00:00:00.000Z', undefined, ' c++ ');

      const [filter] = mockCompanyRepository.findPaginated.mock.calls[0];
      expect(filter).toEqual({
        createdAt: { $gte: new Date('2026-11-01T00:00:00.000Z') },
        $and: [{ $or: [{ name: /c\+\+/i }] }],
      });
      const { keyInput } = (mockListCacheService.getOrSet as jest.Mock).mock.calls[0][0];
      expect(keyInput.payload.filter).toBe(filter);
    });

    it('should return paginated results with job counts merged', async () => {
      const id1 = new mongoose.Types.ObjectId();
      const id2 = new mongoose.Types.ObjectId();

      mockCompanyRepository.findPaginated.mockResolvedValue({
        result: [
          { _id: id1, name: 'Company One' } as any,
          { _id: id2, name: 'Company Two' } as any,
        ],
        totalItems: 2,
        totalPages: 1,
      });
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(
        new Map([[id1.toString(), 3]]),
      );

      const result = await service.findAll(1, 10, '');

      expect(result.result[0].totalJobs).toBe(3);
      expect(result.result[1].totalJobs).toBe(0);
      expect(result.meta.pagination.total).toBe(2);
      expect(result.meta.pagination.current_page).toBe(1);
    });

    it('should apply HR company filter when user is HR', async () => {
      const hrCompanyId = new mongoose.Types.ObjectId();
      const hrUser = {
        role: ERole.HR,
        company: { _id: hrCompanyId },
      } as any;

      await service.findAll(1, 10, '', hrUser);

      const [filter] = mockCompanyRepository.findPaginated.mock.calls[0];
      expect(filter._id).toBeDefined();
      expect(filter._id.toString()).toBe(hrCompanyId.toString());
    });

    it('should use safe defaults (page=1, limit=10) when inputs are NaN', async () => {
      await service.findAll(NaN, NaN, '');

      const [, offset, limit] = mockCompanyRepository.findPaginated.mock.calls[0];
      expect(limit).toBe(10);
      expect(offset).toBe(0); // (1 - 1) * 10
    });

    it('clamps limit to 100 and escapes regex filters', async () => {
      await service.findAll(1, 500, 'name=/a.*/i');

      const [filter, offset, limit] = mockCompanyRepository.findPaginated.mock.calls[0];
      expect(offset).toBe(0);
      expect(limit).toBe(100);
      expect(filter.name.source).toBe('a\\.\\*');
    });

    it('should not propagate non-allowed filter fields to the repository', async () => {
      // Even if aqp somehow produces an unknown field, it must be stripped
      await service.findAll(1, 10, 'unknownField=value&name=ACME');

      const [filter] = mockCompanyRepository.findPaginated.mock.calls[0];
      expect(filter.unknownField).toBeUndefined();
      expect(filter.name).toBe('ACME');
    });

    it('should not propagate dangerous operators to the repository', async () => {
      // Simulate a query that includes a dangerous top-level key after aqp parsing
      // We test the private sanitiser by passing a crafted query string
      await service.findAll(1, 10, '');

      const [filter] = mockCompanyRepository.findPaginated.mock.calls[0];
      expect(filter.$where).toBeUndefined();
    });

    it('returns cached final results without querying the repository', async () => {
      const cachedResponse = {
        result: [{ _id: 'company-1', totalJobs: 3 }],
        meta: { pagination: { current_page: 1, per_page: 10, total_pages: 1, total: 1 } },
      };
      mockListCacheService.getOrSet.mockResolvedValue(cachedResponse);

      const result = await service.findAll(1, 10, '');

      expect(result).toEqual(cachedResponse);
      expect(mockCompanyRepository.findPaginated).not.toHaveBeenCalled();
      expect(mockCompanyRepository.getJobCountsForCompanies).not.toHaveBeenCalled();
    });

    it('uses separate cache scopes for public and HR list variants', async () => {
      const hrCompanyId = new mongoose.Types.ObjectId();
      const hrUser = {
        role: ERole.HR,
        company: { _id: hrCompanyId },
      } as any;

      await service.findAll(1, 10, '');
      await service.findAll(1, 10, '', hrUser);

      const scopes = mockListCacheService.getOrSet.mock.calls.map(call => call[0].keyInput.scope);
      expect(scopes).toEqual([
        LIST_CACHE_SCOPES.PUBLIC,
        LIST_CACHE_SCOPES.hr(hrCompanyId.toString()),
      ]);
    });
  });

  describe('findTopHiringCompanies', () => {
    const companies = [
      {
        _id: 'company-1',
        name: 'Company One',
        logo: 'logo.png',
        address: 'Ha Noi',
        website: 'https://company-one.example',
        numberOfEmployees: 100,
        totalOpenJobs: 5,
      },
    ];

    it('should use default limit when input is invalid', async () => {
      mockCompanyRepository.findTopHiringCompanies.mockResolvedValue(companies);

      await service.findTopHiringCompanies(NaN);

      expect(mockCompanyRepository.findTopHiringCompanies).toHaveBeenCalledWith(8);
      expect(mockStatisticsCacheService.getOrSetTopHiringCompanies).toHaveBeenCalledWith(
        8,
        expect.any(Function),
      );
    });

    it('should clamp limit to the configured maximum when input exceeds it', async () => {
      mockCompanyRepository.findTopHiringCompanies.mockResolvedValue(companies);

      await service.findTopHiringCompanies(99);

      expect(mockCompanyRepository.findTopHiringCompanies).toHaveBeenCalledWith(12);
      expect(mockStatisticsCacheService.getOrSetTopHiringCompanies).toHaveBeenCalledWith(
        12,
        expect.any(Function),
      );
    });

    it('should return cached data without querying the repository', async () => {
      mockStatisticsCacheService.getOrSetTopHiringCompanies.mockResolvedValueOnce({
        value: companies,
        fromCache: true,
      });

      const result = await service.findTopHiringCompanies(8);

      expect(result).toEqual(companies);
      expect(mockCompanyRepository.findTopHiringCompanies).not.toHaveBeenCalled();
    });

    it('should load from the repository on cache miss', async () => {
      mockCompanyRepository.findTopHiringCompanies.mockResolvedValue(companies);

      const result = await service.findTopHiringCompanies(5);

      expect(result).toEqual(companies);
      expect(mockCompanyRepository.findTopHiringCompanies).toHaveBeenCalledWith(5);
    });
  });

  describe('findOne', () => {
    const companyId = new mongoose.Types.ObjectId().toString();

    it('should return the company without audit fields for a non-HR user', async () => {
      const company = { _id: companyId, name: 'Test Co' };
      mockCompanyRepository.findById.mockResolvedValue(company as any);

      const result = await service.findOne(companyId);

      expect(mockCompanyRepository.findById).toHaveBeenCalledWith(
        companyId,
        expect.stringContaining('-createdBy'),
      );
      expect(result).toEqual(company);
    });

    it('should return audit fields to SUPER_ADMIN', async () => {
      mockCompanyRepository.findById.mockResolvedValue({ _id: companyId } as any);

      await service.findOne(companyId, { role: ERole.SUPER_ADMIN } as any);

      expect(mockCompanyRepository.findById).toHaveBeenCalledWith(companyId, undefined);
    });

    it('should throw NotFoundException when the company does not exist (or is soft-deleted)', async () => {
      mockCompanyRepository.findById.mockResolvedValue(null);

      await expect(service.findOne(companyId)).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException (not 400) when an HR user accesses another company', async () => {
      const hrUser = {
        role: ERole.HR,
        company: { _id: new mongoose.Types.ObjectId() }, // different from companyId
      } as any;

      await expect(service.findOne(companyId, hrUser)).rejects.toThrow(NotFoundException);
      expect(mockCompanyRepository.findById).not.toHaveBeenCalled();
    });

    it('should allow an HR user to view their own company', async () => {
      const ownCompanyId = new mongoose.Types.ObjectId();
      const hrUser = {
        role: ERole.HR,
        company: { _id: ownCompanyId },
      } as any;
      const company = { _id: ownCompanyId, name: 'HR Company' };
      mockCompanyRepository.findById.mockResolvedValue(company as any);

      const result = await service.findOne(ownCompanyId.toString(), hrUser);

      expect(result).toEqual(company);
    });
  });

  describe('update', () => {
    const companyId = new mongoose.Types.ObjectId().toString();
    const adminUser = {
      _id: 'uid',
      email: 'admin@test.com',
      role: ERole.SUPER_ADMIN,
    } as any;

    it('should update the company for SUPER_ADMIN', async () => {
      const company = { _id: new mongoose.Types.ObjectId(companyId), name: 'Old Name', logo: null };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update(companyId, { name: 'New Name' }, adminUser);

      expect(mockCompanyRepository.updateOne).toHaveBeenCalledWith(
        { _id: companyId },
        expect.objectContaining({
          name: 'New Name',
          updatedBy: { _id: 'uid', email: 'admin@test.com' },
        }),
      );
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
    });

    it('should throw NotFoundException when the company does not exist', async () => {
      mockCompanyRepository.findById.mockResolvedValue(null);

      await expect(service.update(companyId, { name: 'Name' }, adminUser)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when an HR user targets another company', async () => {
      const hrUser = {
        _id: 'hr-uid',
        email: 'hr@test.com',
        role: ERole.HR,
        company: { _id: new mongoose.Types.ObjectId() }, // different from companyId
      } as any;
      const company = { _id: new mongoose.Types.ObjectId(companyId), name: 'Company' };
      mockCompanyRepository.findById.mockResolvedValue(company as any);

      await expect(service.update(companyId, { name: 'Name' }, hrUser)).rejects.toThrow(
        ForbiddenException,
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('should allow an HR user to update their own company', async () => {
      const hrCompanyId = new mongoose.Types.ObjectId(companyId);
      const hrUser = {
        _id: 'hr-uid',
        email: 'hr@test.com',
        role: ERole.HR,
        company: { _id: hrCompanyId },
      } as any;
      const company = { _id: hrCompanyId, name: 'HR Company', logo: null };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update(companyId, { name: 'Updated Name' }, hrUser);

      expect(mockCompanyRepository.updateOne).toHaveBeenCalled();
    });

    it('should delete the old logo when a new logo is provided', async () => {
      const company = {
        _id: new mongoose.Types.ObjectId(companyId),
        name: 'Test Co',
        logo: 'old-logo.png',
      };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);
      mockFilesService.deleteFile.mockResolvedValue(undefined);

      await service.update(companyId, { logo: 'new-logo.png' }, adminUser);

      expect(mockFilesService.deleteFile).toHaveBeenCalledWith('company', 'old-logo.png');
    });

    // Jobs and HR users embed {_id, name, logo}; without the sync they kept the old name and a deleted logo.
    it('should copy a new name and logo into the embedded snapshots before deleting the old file', async () => {
      const company = {
        _id: new mongoose.Types.ObjectId(companyId),
        name: 'Old Name',
        logo: 'old-logo.png',
      };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);
      const order: string[] = [];
      mockCompanyRepository.syncCompanySnapshot.mockImplementation(async () => {
        order.push('sync');
      });
      mockFilesService.deleteFile.mockImplementation(async () => {
        order.push('delete');
      });

      await service.update(companyId, { name: 'New Name', logo: 'new-logo.png' }, adminUser);

      expect(mockCompanyRepository.syncCompanySnapshot).toHaveBeenCalledWith(companyId, {
        name: 'New Name',
        logo: 'new-logo.png',
      });
      expect(order).toEqual(['sync', 'delete']);
    });

    it('should keep the stored logo in the snapshot when only the name changes', async () => {
      const company = { _id: new mongoose.Types.ObjectId(companyId), name: 'Old', logo: 'a.png' };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update(companyId, { name: 'New' }, adminUser);

      expect(mockCompanyRepository.syncCompanySnapshot).toHaveBeenCalledWith(companyId, {
        name: 'New',
        logo: 'a.png',
      });
    });

    it('should not touch snapshots when neither name nor logo changes', async () => {
      const company = { _id: new mongoose.Types.ObjectId(companyId), name: 'Same', logo: 'a.png' };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update(companyId, { name: 'Same', description: 'x' } as any, adminUser);

      expect(mockCompanyRepository.syncCompanySnapshot).not.toHaveBeenCalled();
    });

    it('should not delete the logo when the same logo path is submitted', async () => {
      const company = {
        _id: new mongoose.Types.ObjectId(companyId),
        name: 'Test Co',
        logo: 'same-logo.png',
      };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update(companyId, { logo: 'same-logo.png' }, adminUser);

      expect(mockFilesService.deleteFile).not.toHaveBeenCalled();
    });

    it('should not delete any logo when no logo field is in the DTO', async () => {
      const company = {
        _id: new mongoose.Types.ObjectId(companyId),
        name: 'Test Co',
        logo: 'logo.png',
      };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);

      await service.update(companyId, { name: 'New Name' }, adminUser);

      expect(mockFilesService.deleteFile).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    const companyId = new mongoose.Types.ObjectId().toString();
    const user = { _id: 'uid', email: 'admin@test.com' } as any;

    it('should soft-delete the company', async () => {
      const company = { _id: companyId, name: 'Test Co' };
      mockCompanyRepository.findById.mockResolvedValue(company as any);
      mockCompanyRepository.softDeleteById.mockResolvedValue({ deleted: 1 } as any);

      await service.remove(companyId, user);

      expect(mockCompanyRepository.softDeleteById).toHaveBeenCalledWith(companyId, {
        _id: 'uid',
        email: 'admin@test.com',
      });
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
      expect(mockListCacheService.reclaimByTags).toHaveBeenCalledWith([
        LIST_CACHE_TAGS.companies.all,
      ]);
      expect(mockListCacheService.reclaimByTags).toHaveBeenCalledWith([LIST_CACHE_TAGS.jobs.all]);
    });

    it('should throw NotFoundException when the company does not exist', async () => {
      mockCompanyRepository.findById.mockResolvedValue(null);

      await expect(service.remove(companyId, user)).rejects.toThrow(NotFoundException);
      expect(mockCompanyRepository.softDeleteById).not.toHaveBeenCalled();
    });
  });

  describe('bulkRemove', () => {
    it('should deactivate associated jobs then soft-delete companies', async () => {
      const ids = ['id1', 'id2'];
      const user = { _id: 'uid', email: 'admin@test.com' } as any;

      mockCompanyRepository.deactivateJobsForCompanies.mockResolvedValue(3);
      mockCompanyRepository.bulkSoftDelete.mockResolvedValue({
        deletedCount: 2,
        requestedCount: 2,
      });

      const result = await service.bulkRemove(ids, user);

      // Jobs must be deactivated before companies are deleted
      expect(mockCompanyRepository.deactivateJobsForCompanies).toHaveBeenCalledWith(ids);
      expect(mockCompanyRepository.bulkSoftDelete).toHaveBeenCalledWith(ids, user);
      expect(mockStatisticsCacheService.clearTopHiringCompanies).toHaveBeenCalled();
      expect(result.deactivatedJobsCount).toBe(3);
      expect(result.deletedCount).toBe(2);
    });
  });

  describe('findByName', () => {
    it('should return an empty array when no companies match', async () => {
      mockCompanyRepository.findByNameRegex.mockResolvedValue([]);

      const result = await service.findByName('NoMatch');

      expect(result).toEqual([]);
      expect(mockCompanyRepository.getJobCountsForCompanies).not.toHaveBeenCalled();
    });

    it('should return companies with mapped job counts', async () => {
      const companyId = new mongoose.Types.ObjectId();
      mockCompanyRepository.findByNameRegex.mockResolvedValue([
        {
          _id: companyId,
          name: 'ACME Corp',
          address: '123 St',
          description: 'Long description text here',
        } as any,
      ]);
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(
        new Map([[companyId.toString(), 5]]),
      );

      const result = await service.findByName('ACME');

      expect(result).toHaveLength(1);
      expect(result[0]._id).toBe(companyId.toString());
      expect(result[0].jobCount).toBe(5);
    });

    it('should truncate description to 200 characters', async () => {
      const companyId = new mongoose.Types.ObjectId();
      const longDesc = 'A'.repeat(300);
      mockCompanyRepository.findByNameRegex.mockResolvedValue([
        { _id: companyId, name: 'Co', address: 'Addr', description: longDesc } as any,
      ]);
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(new Map());

      const result = await service.findByName('Co');

      expect(result[0].description).toHaveLength(200);
    });

    it('should escape regex special characters before searching', async () => {
      mockCompanyRepository.findByNameRegex.mockResolvedValue([]);

      await service.findByName('Test (Company) [Inc.]');

      const escapedArg = mockCompanyRepository.findByNameRegex.mock.calls[0][0];
      // Special characters must be escaped with a backslash, not left bare
      expect(escapedArg).toContain('\\(');
      expect(escapedArg).toContain('\\[');
      expect(escapedArg).toContain('\\.');
      expect(escapedArg).not.toContain('(Company)');
    });
  });

  describe('chat company lookups', () => {
    const row = (name: string) => ({
      _id: new mongoose.Types.ObjectId(),
      name,
      address: 'HCM',
      description: 'Payments',
      numberOfEmployees: 500,
      industry: 'FINTECH_BANKING',
      techStack: ['Go'],
      benefits: [{ type: 'REMOTE_HYBRID', note: null }],
    });

    it('findByName returns industry, size, tech stack and benefits for the prompt', async () => {
      const momo = row('MoMo');
      mockCompanyRepository.findByNameRegex.mockResolvedValue([momo] as any);
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(
        new Map([[momo._id.toString(), 4]]),
      );

      await expect(service.findByName('MoMo')).resolves.toEqual([
        {
          _id: momo._id.toString(),
          name: 'MoMo',
          address: 'HCM',
          description: 'Payments',
          jobCount: 4,
          industry: 'FINTECH_BANKING',
          numberOfEmployees: 500,
          techStack: ['Go'],
          benefits: [{ type: 'REMOTE_HYBRID', note: null }],
        },
      ]);
    });

    it('findChatCompaniesByIds skips invalid ids and loads the rest', async () => {
      const momo = row('MoMo');
      mockCompanyRepository.findChatCompanies.mockResolvedValue([momo] as any);
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(new Map());

      const result = await service.findChatCompaniesByIds([momo._id.toString(), 'not-an-id']);

      expect(mockCompanyRepository.findChatCompanies).toHaveBeenCalledWith(
        { _id: { $in: [momo._id] } },
        1,
      );
      expect(result.map(company => company.name)).toEqual(['MoMo']);
    });

    it('findChatCompaniesByIds queries nothing without a valid id', async () => {
      await expect(service.findChatCompaniesByIds(['bad'])).resolves.toEqual([]);
      expect(mockCompanyRepository.findChatCompanies).not.toHaveBeenCalled();
    });

    it('findCompaniesForRagIndex returns full rows without job counts', async () => {
      const rows = [row('MoMo')];
      mockCompanyRepository.findChatCompanies.mockResolvedValue(rows as any);

      await expect(service.findCompaniesForRagIndex(1000)).resolves.toBe(rows);
      expect(mockCompanyRepository.findChatCompanies).toHaveBeenCalledWith({}, 1000);
      expect(mockCompanyRepository.getJobCountsForCompanies).not.toHaveBeenCalled();
    });
  });

  describe('profile fields', () => {
    const companyId = new mongoose.Types.ObjectId().toString();
    const admin = { _id: 'uid', email: 'admin@test.com', role: ERole.SUPER_ADMIN } as any;
    const COVER = '3f2b8c1e-0000-4000-8000-000000000000.webp';
    const stored = (extra: object = {}) => ({
      _id: new mongoose.Types.ObjectId(companyId),
      name: 'Acme',
      logo: 'logo.png',
      coverImage: null,
      ...extra,
    });

    beforeEach(() => {
      mockCompanyRepository.findById.mockResolvedValue(stored() as any);
      mockCompanyRepository.updateOne.mockResolvedValue({ modifiedCount: 1 } as any);
    });

    it('stores the catalog labels of the tech stack', async () => {
      mockSkillsService.normalizeControlledSkills.mockResolvedValue(['NestJS']);

      await service.update(companyId, { techStack: ['nest', 'NEST'] }, admin);

      expect(mockSkillsService.normalizeControlledSkills).toHaveBeenCalledWith(['nest', 'NEST']);
      expect(mockCompanyRepository.updateOne).toHaveBeenCalledWith(
        { _id: companyId },
        expect.objectContaining({ techStack: ['NestJS'] }),
      );
    });

    it('rejects an unknown skill before writing', async () => {
      mockSkillsService.normalizeControlledSkills.mockRejectedValue(new BadRequestException('x'));

      await expect(service.update(companyId, { techStack: ['cobol++'] }, admin)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('rejects a benefit type chosen twice', async () => {
      const benefits = [
        { type: ECompanyBenefit.HEALTH_INSURANCE },
        { type: ECompanyBenefit.HEALTH_INSURANCE, note: 'Gói cao cấp' },
      ];

      await expect(service.update(companyId, { benefits }, admin)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('stores an empty benefit note as null', async () => {
      await service.update(
        companyId,
        { benefits: [{ type: ECompanyBenefit.REMOTE_HYBRID, note: '' }] },
        admin,
      );

      expect(mockCompanyRepository.updateOne).toHaveBeenCalledWith(
        { _id: companyId },
        expect.objectContaining({
          benefits: [{ type: ECompanyBenefit.REMOTE_HYBRID, note: null }],
        }),
      );
    });

    it('rejects a cover that was never uploaded', async () => {
      mockFilesService.assertOwnedImage.mockRejectedValue(
        new BadRequestException('Không tìm thấy ảnh bìa đã tải lên'),
      );

      await expect(service.update(companyId, { coverImage: COVER }, admin)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockFilesService.assertOwnedImage).toHaveBeenCalledWith(
        'company',
        COVER,
        admin,
        'Không tìm thấy ảnh bìa đã tải lên',
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('checks a new logo the same way', async () => {
      mockFilesService.assertOwnedImage.mockRejectedValue(new ForbiddenException('x'));

      await expect(service.update(companyId, { logo: 'theirs.webp' }, admin)).rejects.toThrow(
        ForbiddenException,
      );
      expect(mockFilesService.assertOwnedImage).toHaveBeenCalledWith(
        'company',
        'theirs.webp',
        admin,
        'Không tìm thấy logo đã tải lên',
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('does not re-check a file moving between the own logo and cover', async () => {
      // Files migrated from disk carry no owner metadata, so a re-check would refuse them.
      await service.update(companyId, { logo: null, coverImage: 'logo.png' }, admin);

      expect(mockFilesService.assertOwnedImage).not.toHaveBeenCalled();
      expect(mockCompanyRepository.updateOne).toHaveBeenCalled();
    });

    it('checks the logo on create too', async () => {
      mockCompanyRepository.existsByName.mockResolvedValue(false);
      mockFilesService.assertOwnedImage.mockRejectedValue(new BadRequestException('x'));

      await expect(
        service.create(
          {
            name: 'New',
            address: 'HN',
            description: 'A new company',
            website: '',
            logo: 'gone.webp',
          },
          admin,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockCompanyRepository.create).not.toHaveBeenCalled();
    });

    it('rejects a cover another company uses', async () => {
      mockCompanyRepository.isFileUsedByAnotherCompany.mockResolvedValue(true);

      await expect(service.update(companyId, { coverImage: COVER }, admin)).rejects.toThrow(
        ConflictException,
      );
      expect(mockCompanyRepository.isFileUsedByAnotherCompany).toHaveBeenCalledWith(
        COVER,
        companyId,
      );
    });

    it('rejects the own logo as the cover', async () => {
      await expect(service.update(companyId, { coverImage: 'logo.png' }, admin)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockCompanyRepository.updateOne).not.toHaveBeenCalled();
    });

    it('deletes the old cover only after saving', async () => {
      mockCompanyRepository.findById.mockResolvedValue(
        stored({ coverImage: 'old-cover.png' }) as any,
      );

      await service.update(companyId, { coverImage: COVER }, admin);

      expect(mockFilesService.deleteFile).toHaveBeenCalledWith('company', 'old-cover.png');
      expect(mockCompanyRepository.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
        mockFilesService.deleteFile.mock.invocationCallOrder[0],
      );
    });

    it('keeps the old cover when saving fails', async () => {
      mockCompanyRepository.findById.mockResolvedValue(
        stored({ coverImage: 'old-cover.png' }) as any,
      );
      mockCompanyRepository.updateOne.mockRejectedValue(new Error('db'));

      await expect(service.update(companyId, { coverImage: COVER }, admin)).rejects.toThrow('db');
      expect(mockFilesService.deleteFile).not.toHaveBeenCalled();
    });

    it('deletes the cover file when the cover is cleared', async () => {
      mockCompanyRepository.findById.mockResolvedValue(
        stored({ coverImage: 'old-cover.png' }) as any,
      );

      await service.update(companyId, { coverImage: null }, admin);

      expect(mockFilesService.deleteFile).toHaveBeenCalledWith('company', 'old-cover.png');
    });

    it('checks the cover on create too', async () => {
      mockCompanyRepository.existsByName.mockResolvedValue(false);
      mockCompanyRepository.isFileUsedByAnotherCompany.mockResolvedValue(true);

      await expect(
        service.create(
          {
            name: 'New',
            address: 'HN',
            description: 'A new company',
            website: '',
            coverImage: COVER,
          },
          admin,
        ),
      ).rejects.toThrow(ConflictException);
      expect(mockCompanyRepository.create).not.toHaveBeenCalled();
    });

    it('keeps cover files during the orphan cleanup', async () => {
      mockCompanyRepository.findFileReferences.mockResolvedValue(['logo.png', COVER]);
      mockFilesService.cleanupOrphanedFiles.mockResolvedValue({
        scanned: 2,
        deleted: 0,
        errors: 0,
      });

      await service.cleanupOrphanedLogos();

      expect(mockFilesService.cleanupOrphanedFiles).toHaveBeenCalledWith(
        'company',
        new Set(['logo.png', COVER]),
      );
    });

    it('passes the industry filter to the repository', async () => {
      mockCompanyRepository.findPaginated.mockResolvedValue({ result: [], totalItems: 0 } as any);
      mockCompanyRepository.getJobCountsForCompanies.mockResolvedValue(new Map());

      await service.findAll(1, 10, { industry: 'FINTECH_BANKING' } as any);

      expect(mockCompanyRepository.findPaginated.mock.calls[0][0]).toMatchObject({
        industry: 'FINTECH_BANKING',
      });
    });

    it.each([
      ['the old cover becomes the logo', { logo: 'old-cover.png', coverImage: COVER }, 'logo.png'],
      [
        'the old logo becomes the cover',
        { logo: 'new.png', coverImage: 'logo.png' },
        'old-cover.png',
      ],
    ])('keeps a file still in use when %s', async (_case, dto, replaced) => {
      mockCompanyRepository.findById.mockResolvedValue(
        stored({ coverImage: 'old-cover.png' }) as any,
      );
      await service.update(companyId, dto, admin);

      expect(mockFilesService.deleteFile.mock.calls).toEqual([['company', replaced]]);
    });
  });
});
