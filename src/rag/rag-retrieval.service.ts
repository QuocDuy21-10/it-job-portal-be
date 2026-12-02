import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cache } from 'cache-manager';
import { Model, Types } from 'mongoose';
import { CompaniesService } from 'src/companies/companies.service';
import { ChatCompanySummary } from 'src/companies/interfaces/chat-company.interface';
import { GeminiService } from 'src/gemini/gemini.service';
import { hasJobSearchFilters, JobSearchFilters } from 'src/jobs/job-search-filters';
import { JobsService } from 'src/jobs/jobs.service';
import { Job } from 'src/jobs/schemas/job.schema';
import {
  RAG_CANDIDATE_LIMIT,
  RAG_COMPANY_LIMIT,
  RAG_MIN_SIMILARITY,
  RAG_QUERY_CACHE_PREFIX,
  RAG_QUERY_CACHE_TTL_MS,
  RAG_QUERY_EMBED_TIMEOUT_MS,
  RAG_RATE_LIMIT_COOLDOWN_MS,
  RAG_SKILL_BONUS,
  RagSourceType,
} from './rag.constants';
import { cosineSimilarity, hashText } from './rag.util';
import { RagEmbedding, RagEmbeddingDocument } from './schemas/rag-embedding.schema';

export interface RagJobSearchInput {
  query: string;
  filters: JobSearchFilters;
  sortBy: 'newest' | 'salary';
  limit: number;
}

const skillOverlap = (jobSkills: string[] | undefined, querySkills: Set<string>): number => {
  if (querySkills.size === 0 || !jobSkills?.length) {
    return 0;
  }

  return jobSkills.filter(skill => querySkills.has(skill.toLowerCase())).length / querySkills.size;
};

@Injectable()
export class RagRetrievalService {
  private rateLimitedUntil = 0;

  constructor(
    @InjectModel(RagEmbedding.name)
    private readonly ragEmbeddingModel: Model<RagEmbeddingDocument>,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly jobsService: JobsService,
    private readonly companiesService: CompaniesService,
    private readonly geminiService: GeminiService,
  ) {}

  async searchJobs(input: RagJobSearchInput): Promise<Job[]> {
    const [candidates, queryVector] = await Promise.all([
      this.jobsService.searchJobs(input.filters, RAG_CANDIDATE_LIMIT),
      this.embedQuery(input.query),
    ]);

    if (candidates.length === 0) {
      return [];
    }

    // With a hard filter every candidate answers the question, so it is ranked, never dropped.
    const filtered = hasJobSearchFilters(input.filters);
    const vectors = await this.loadVectors(
      'job',
      candidates.map(job => String((job as any)._id)),
    );
    const querySkills = new Set((input.filters.skills ?? []).map(skill => skill.toLowerCase()));
    const ranked: Array<{ job: Job; score: number }> = [];
    const unindexed: Job[] = [];

    for (const job of candidates) {
      const vector = vectors.get(String((job as any)._id));
      if (!vector) {
        unindexed.push(job);
        continue;
      }

      const similarity = cosineSimilarity(queryVector, vector);
      if (!filtered && similarity < RAG_MIN_SIMILARITY) {
        continue;
      }

      ranked.push({
        job,
        score: similarity + RAG_SKILL_BONUS * skillOverlap(job.skills, querySkills),
      });
    }

    ranked.sort((a, b) =>
      input.sortBy === 'salary' ? (b.job.salary ?? 0) - (a.job.salary ?? 0) : b.score - a.score,
    );

    // Jobs approved since the last reindex have no vector yet; only a hard filter vouches for them.
    return [...ranked.map(item => item.job), ...(filtered ? unindexed : [])].slice(0, input.limit);
  }

  async searchCompanies(
    query: string,
    limit: number = RAG_COMPANY_LIMIT,
  ): Promise<ChatCompanySummary[]> {
    const queryVector = await this.embedQuery(query);
    // shortcut: every company vector is scored per question; fine for a few hundred companies.
    const rows = await this.ragEmbeddingModel
      .find({ sourceType: 'company', model: this.geminiService.getEmbeddingModelName() })
      .select('sourceId vector')
      .lean()
      .exec();
    const topIds = rows
      .map(row => ({
        id: String(row.sourceId),
        similarity: cosineSimilarity(queryVector, row.vector),
      }))
      .filter(row => row.similarity >= RAG_MIN_SIMILARITY)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit)
      .map(row => row.id);

    if (topIds.length === 0) {
      return [];
    }

    const rank = new Map(topIds.map((id, index) => [id, index]));
    const companies = await this.companiesService.findChatCompaniesByIds(topIds);
    return companies.sort((a, b) => (rank.get(a._id) ?? 0) - (rank.get(b._id) ?? 0));
  }

  private async embedQuery(query: string): Promise<number[]> {
    if (Date.now() < this.rateLimitedUntil) {
      throw new Error('RAG query embedding is cooling down after a rate limit');
    }

    const model = this.geminiService.getEmbeddingModelName();
    const cacheKey = `${RAG_QUERY_CACHE_PREFIX}:${model}:${hashText(
      query.toLowerCase().replace(/\s+/g, ' ').trim(),
    )}`;
    const cached = await this.cacheManager.get<number[]>(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const [vector] = await this.geminiService.embedTexts([query], 'RETRIEVAL_QUERY', {
        timeoutMs: RAG_QUERY_EMBED_TIMEOUT_MS,
      });
      await this.cacheManager.set(cacheKey, vector, RAG_QUERY_CACHE_TTL_MS);
      return vector;
    } catch (error) {
      if (this.geminiService.isRateLimitError(error)) {
        this.rateLimitedUntil = Date.now() + RAG_RATE_LIMIT_COOLDOWN_MS;
      }
      throw error;
    }
  }

  private async loadVectors(
    sourceType: RagSourceType,
    ids: string[],
  ): Promise<Map<string, number[]>> {
    const rows = await this.ragEmbeddingModel
      .find({
        sourceType,
        model: this.geminiService.getEmbeddingModelName(),
        sourceId: { $in: ids.map(id => new Types.ObjectId(id)) },
      })
      .select('sourceId vector')
      .lean()
      .exec();

    return new Map(rows.map(row => [String(row.sourceId), row.vector]));
  }
}
