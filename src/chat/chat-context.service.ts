import { Injectable, Inject, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { CvProfilesService } from '../cv-profiles/cv-profiles.service';
import { UsersService } from '../users/users.service';
import { JobsService } from '../jobs/jobs.service';
import { CompaniesService } from '../companies/companies.service';
import {
  PlatformContext,
  UserContext,
  QueryAwareContext,
  FullChatContext,
} from './interfaces/chat-context.interface';
import { SkillsService } from 'src/skills/skills.service';
import { ChatCompanySummary } from 'src/companies/interfaces/chat-company.interface';
import { hasJobSearchFilters, JobSearchFilters } from 'src/jobs/job-search-filters';
import { parseChatQueryFilters } from 'src/rag/chat-query-filters';
import { RagRetrievalService } from 'src/rag/rag-retrieval.service';
import { buildRetrievalQuery } from 'src/rag/rag.util';

@Injectable()
export class ChatContextService {
  private readonly logger = new Logger(ChatContextService.name);

  private readonly CACHE_TTL_USER_CONTEXT = 300000; // 5 minutes
  private readonly CACHE_TTL_PLATFORM_CONTEXT = 1800000; // 30 minutes
  private readonly CACHE_PREFIX_CTX = 'chat_ctx:';
  private readonly CACHE_KEY_PLATFORM = 'chat_platform_ctx';
  private readonly CACHE_KEY_HIRING_COMPANIES = 'chat_hiring_companies';
  private readonly RANKING_KEYWORDS = ['cao nhat', 'highest', 'luong cao'];
  private readonly SEARCH_RESULT_LIMIT = 10;

  // Stats keywords for Vietnamese + English
  private readonly STATS_KEYWORDS = [
    'how many',
    'bao nhiêu',
    'statistics',
    'thống kê',
    'tổng số',
    'total',
    'count',
    'số lượng',
  ];

  constructor(
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    private jobsService: JobsService,
    private companiesService: CompaniesService,
    private cvProfilesService: CvProfilesService,
    private usersService: UsersService,
    private skillsService: SkillsService,
    private ragRetrievalService: RagRetrievalService,
  ) {}

  async buildFullContext(userId: string, message: string): Promise<FullChatContext> {
    const [platform, user] = await Promise.all([
      this.buildPlatformContext(),
      this.buildUserContext(userId),
    ]);

    const queryAware = await this.buildQueryAwareContext(message, platform);

    return { platform, user, queryAware };
  }

  async invalidateUserContext(userId: string): Promise<void> {
    await this.cacheManager.del(`${this.CACHE_PREFIX_CTX}${userId}`);
  }

  async buildPlatformContext(): Promise<PlatformContext> {
    const cached = await this.cacheManager.get<PlatformContext>(this.CACHE_KEY_PLATFORM);
    if (cached) return cached;

    try {
      const stats = await this.jobsService.getPlatformJobStats();
      await this.cacheManager.set(this.CACHE_KEY_PLATFORM, stats, this.CACHE_TTL_PLATFORM_CONTEXT);
      return stats;
    } catch (error) {
      this.logger.warn('Error building platform context:', error);
      return {
        activeJobCount: 0,
        hiringCompaniesCount: 0,
        topSkills: [],
        topCompanies: [],
        jobsByLevel: [],
      };
    }
  }

  async buildUserContext(userId: string): Promise<UserContext> {
    const cacheKey = `${this.CACHE_PREFIX_CTX}${userId}`;

    const cached = await this.cacheManager.get<UserContext>(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const [user, cvProfile] = await Promise.all([
        this.usersService.findOne(userId).catch(() => null),
        this.cvProfilesService.findByUserId(userId).catch(() => null),
      ]);

      const userSkills = cvProfile?.skills?.map(s => s.name || s) || [];
      const matchingJobs = await this.jobsService.findMatchingJobs(userSkills, 5);

      let appliedJobsCount = 0;
      if (cvProfile && cvProfile.appliedJobs) {
        appliedJobsCount = cvProfile.appliedJobs.length;
      }

      const context: UserContext = {
        user: user
          ? {
              name: user.name,
              email: user.email,
            }
          : null,
        profile: cvProfile
          ? {
              skills: userSkills,
              experience: cvProfile.experience || [],
              education: cvProfile.education || [],
              summary: cvProfile.summary,
              yearsOfExperience: cvProfile.yearsOfExperience,
            }
          : null,
        matchingJobs,
        appliedJobsCount,
      };

      await this.cacheManager.set(cacheKey, context, this.CACHE_TTL_USER_CONTEXT);
      return context;
    } catch (error) {
      this.logger.warn(`Error building user context for ${userId}:`, error);
      return {
        user: null,
        profile: null,
        matchingJobs: [],
        appliedJobsCount: 0,
      };
    }
  }

  async buildQueryAwareContext(
    message: string,
    platform: PlatformContext,
    previousUserMessage?: string,
  ): Promise<QueryAwareContext> {
    const result: QueryAwareContext = {
      detectedJobs: [],
      detectedCompanies: [],
      includeStats: false,
    };

    const lowerMessage = message.toLowerCase();
    const aliasMap = await this.skillsService.getAliasMap().catch(error => {
      this.logger.warn('Error loading skills alias map for chat context:', error);
      return {} as Record<string, string>;
    });

    result.includeStats = this.STATS_KEYWORDS.some(kw => lowerMessage.includes(kw));

    // Hard filters come from this message only; a follow-up's earlier message only shapes the embedding.
    const filters: JobSearchFilters = {
      skills: this.detectSkillsInMessage(lowerMessage, platform, aliasMap),
      ...parseChatQueryFilters(message),
    };
    const sortBy = this.isRankingQuery(lowerMessage) ? 'salary' : 'newest';
    const detectedCompanyNames = await this.detectCompaniesInMessage(lowerMessage);

    const [jobs, stats, companies] = await Promise.all([
      this.findJobs(buildRetrievalQuery(message, previousUserMessage), filters, sortBy, result),
      hasJobSearchFilters(filters)
        ? this.jobsService.getJobSearchStats(filters).catch(err => {
            this.logger.warn('Error fetching job stats for chat filters:', err);
            return null;
          })
        : Promise.resolve(null),
      this.findCompaniesByName(detectedCompanyNames),
    ]);

    result.detectedJobs = jobs;
    result.detectedCompanies = companies;
    if (stats) {
      result.jobStats = {
        ...filters,
        skills: filters.skills ?? [],
        total: stats.total,
        shown: jobs.length,
        highestSalary: stats.highestSalary,
      };
    }

    return result;
  }

  private async findJobs(
    query: string,
    filters: JobSearchFilters,
    sortBy: 'newest' | 'salary',
    result: QueryAwareContext,
  ): Promise<any[]> {
    try {
      return await this.ragRetrievalService.searchJobs({
        query,
        filters,
        sortBy,
        limit: this.SEARCH_RESULT_LIMIT,
      });
    } catch (error) {
      this.logger.warn(
        `Semantic job search failed; using keyword search: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      result.ragFallback = true;

      if (!hasJobSearchFilters(filters)) {
        return [];
      }

      return this.jobsService.searchJobs(filters, this.SEARCH_RESULT_LIMIT, sortBy).catch(err => {
        this.logger.warn('Error fetching jobs for chat filters:', err);
        return [];
      });
    }
  }

  private async findCompaniesByName(names: string[]): Promise<ChatCompanySummary[]> {
    const groups = await Promise.all(
      names.slice(0, 3).map(name =>
        this.companiesService.findByName(name, 2).catch(err => {
          this.logger.warn(`Error fetching company "${name}":`, err);
          return [] as ChatCompanySummary[];
        }),
      ),
    );

    return groups.flat();
  }

  private detectSkillsInMessage(
    lowerMessage: string,
    platform: PlatformContext,
    aliasMap: Record<string, string>,
  ): string[] {
    const detected = new Set<string>();
    const normalizedMessage = this.normalizeSkillLookup(lowerMessage);
    const words = normalizedMessage.split(/\s+/).filter(word => word.length >= 1);

    // Check against platform top skills
    for (const skill of platform.topSkills) {
      const normalizedSkillName = this.normalizeSkillLookup(skill.name);
      if (
        lowerMessage.includes(skill.name.toLowerCase()) ||
        normalizedMessage.includes(normalizedSkillName)
      ) {
        detected.add(skill.name);
      }
    }

    // Check against single-token aliases for quick exact matches.
    for (const word of words) {
      if (aliasMap[word]) {
        detected.add(aliasMap[word]);
      }
    }

    // Also check phrase aliases such as "react native" or "machine learning".
    for (const [alias, canonicalSkill] of Object.entries(aliasMap)) {
      if (alias.includes(' ') && normalizedMessage.includes(alias)) {
        detected.add(canonicalSkill);
      }
    }

    return [...detected];
  }

  private normalizeSkillLookup(value: string): string {
    return value
      .toLowerCase()
      .replace(/[^\w\s+#.]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private async detectCompaniesInMessage(lowerMessage: string): Promise<string[]> {
    const names = await this.getHiringCompanyNames();
    const paddedMessage = ` ${this.normalizeForMatch(lowerMessage)} `;

    return names
      .map(name => ({ name, normalized: this.normalizeForMatch(name) }))
      .filter(
        ({ normalized }) => normalized.length >= 3 && paddedMessage.includes(` ${normalized} `),
      )
      .sort((a, b) => b.normalized.length - a.normalized.length)
      .map(({ name }) => name);
  }

  private async getHiringCompanyNames(): Promise<string[]> {
    const cached = await this.cacheManager.get<string[]>(this.CACHE_KEY_HIRING_COMPANIES);
    if (cached) return cached;

    try {
      const names = await this.jobsService.getHiringCompanyNames();
      await this.cacheManager.set(
        this.CACHE_KEY_HIRING_COMPANIES,
        names,
        this.CACHE_TTL_PLATFORM_CONTEXT,
      );
      return names;
    } catch (error) {
      this.logger.warn('Error loading hiring company names for chat context:', error);
      return [];
    }
  }

  private isRankingQuery(lowerMessage: string): boolean {
    const normalized = this.normalizeForMatch(lowerMessage);
    return this.RANKING_KEYWORDS.some(keyword => normalized.includes(keyword));
  }

  // "đ" has no Unicode decomposition, so it needs its own replacement.
  private normalizeForMatch(value: string): string {
    return value
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }
}
