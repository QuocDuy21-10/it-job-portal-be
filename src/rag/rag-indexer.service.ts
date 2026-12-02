import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { CompaniesService } from 'src/companies/companies.service';
import { GeminiService } from 'src/gemini/gemini.service';
import { JobsService } from 'src/jobs/jobs.service';
import { CronLockService } from 'src/redis/cron-lock.service';
import { buildCompanyDocumentText, buildJobDocumentText } from './rag-document-text';
import {
  RAG_EMBED_BATCH_SIZE,
  RAG_MAX_EMBEDS_PER_RUN,
  RAG_MAX_INDEXED_COMPANIES,
  RAG_MAX_INDEXED_JOBS,
  RAG_REINDEX_CRON,
  RagSourceType,
} from './rag.constants';
import { hashText } from './rag.util';
import { RagEmbedding, RagEmbeddingDocument } from './schemas/rag-embedding.schema';

export interface RagReconcileResult {
  embedded: number;
  deleted: number;
  pending: number;
}

interface RagSource {
  sourceType: RagSourceType;
  sourceId: Types.ObjectId;
  text: string;
  textHash: string;
}

const sourceKey = (sourceType: string, sourceId: unknown): string =>
  `${sourceType}:${String(sourceId)}`;

@Injectable()
export class RagIndexerService {
  private readonly logger = new Logger(RagIndexerService.name);

  constructor(
    @InjectModel(RagEmbedding.name)
    private readonly ragEmbeddingModel: Model<RagEmbeddingDocument>,
    private readonly jobsService: JobsService,
    private readonly companiesService: CompaniesService,
    private readonly geminiService: GeminiService,
    private readonly cronLockService: CronLockService,
  ) {}

  @Cron('*/10 * * * *', { name: RAG_REINDEX_CRON, timeZone: 'Asia/Ho_Chi_Minh' })
  async runReindexCron(): Promise<void> {
    await this.cronLockService.runExclusive(RAG_REINDEX_CRON, () => this.reconcile());
  }

  // One place compares what is visible with what is embedded, so no job write path can be missed.
  async reconcile(): Promise<RagReconcileResult> {
    const model = this.geminiService.getEmbeddingModelName();
    const [jobs, companies] = await Promise.all([
      this.jobsService.searchJobs({}, RAG_MAX_INDEXED_JOBS),
      this.companiesService.findCompaniesForRagIndex(RAG_MAX_INDEXED_COMPANIES),
    ]);
    const sources = [
      ...jobs.map(job => this.toSource('job', (job as any)._id, buildJobDocumentText(job))),
      ...companies.map(company =>
        this.toSource('company', company._id, buildCompanyDocumentText(company)),
      ),
    ];

    const existing = await this.ragEmbeddingModel
      .find()
      .select('sourceType sourceId textHash model')
      .lean()
      .exec();
    const existingByKey = new Map(
      existing.map(row => [sourceKey(row.sourceType, row.sourceId), row]),
    );
    const liveKeys = new Set(sources.map(source => sourceKey(source.sourceType, source.sourceId)));

    const orphanIds = existing
      .filter(row => !liveKeys.has(sourceKey(row.sourceType, row.sourceId)))
      .map(row => row._id);
    if (orphanIds.length > 0) {
      await this.ragEmbeddingModel.deleteMany({ _id: { $in: orphanIds } });
    }

    const stale = sources.filter(source => {
      const row = existingByKey.get(sourceKey(source.sourceType, source.sourceId));
      return !row || row.textHash !== source.textHash || row.model !== model;
    });
    const embedded = await this.embedAndStore(stale.slice(0, RAG_MAX_EMBEDS_PER_RUN), model);

    const result = { embedded, deleted: orphanIds.length, pending: stale.length - embedded };
    if (result.embedded || result.deleted || result.pending) {
      this.logger.log(`RAG reindex: ${JSON.stringify(result)}`);
    }
    return result;
  }

  private async embedAndStore(sources: RagSource[], model: string): Promise<number> {
    let embedded = 0;

    for (let start = 0; start < sources.length; start += RAG_EMBED_BATCH_SIZE) {
      const batch = sources.slice(start, start + RAG_EMBED_BATCH_SIZE);

      try {
        const vectors = await this.geminiService.embedTexts(
          batch.map(source => source.text),
          'RETRIEVAL_DOCUMENT',
        );
        if (!Array.isArray(vectors) || vectors.length !== batch.length) {
          throw new Error(`Expected ${batch.length} embedding(s)`);
        }

        await this.ragEmbeddingModel.bulkWrite(
          batch.map((source, index) => ({
            updateOne: {
              filter: { sourceType: source.sourceType, sourceId: source.sourceId },
              update: { $set: { vector: vectors[index], textHash: source.textHash, model } },
              upsert: true,
            },
          })),
        );
        embedded += batch.length;
      } catch (error) {
        // The next run picks up where this one stopped.
        this.logger.warn(
          `RAG reindex stopped after ${embedded} embedding(s): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        break;
      }
    }

    return embedded;
  }

  private toSource(sourceType: RagSourceType, id: unknown, text: string): RagSource {
    return {
      sourceType,
      sourceId: new Types.ObjectId(String(id)),
      text,
      textHash: hashText(text),
    };
  }
}
