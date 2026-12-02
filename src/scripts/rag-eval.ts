import { NestFactory } from '@nestjs/core';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AppModule } from '../app.module';
import { ChatContextService } from '../chat/chat-context.service';
import { JobsService } from '../jobs/jobs.service';
import {
  EvalJob,
  EvalScore,
  GoldenQuestion,
  isRelevantJob,
  recallAtK,
  summarizeScores,
} from '../rag/eval/rag-eval-scoring';
import { RagIndexerService } from '../rag/rag-indexer.service';
import { RagRetrievalService } from '../rag/rag-retrieval.service';
import { RAG_MAX_INDEXED_JOBS, RAG_RATE_LIMIT_COOLDOWN_MS } from '../rag/rag.constants';
import { buildRetrievalQuery } from '../rag/rag.util';

// Usage: npm run eval:rag
// Needs local MongoDB/Redis (npm run docker:dev), the sample data
// (SEED_PRODUCTION_SAMPLE=yes npm run seed:production-sample) and GEMINI_API_KEY in .env.
// Writes embeddings to the local rag_embeddings collection; prints scores, never keys.
const JOB_K = 5;
const COMPANY_K = 3;
const MAX_REINDEX_ROUNDS = 10;

type JobWithId = EvalJob & { _id: unknown; company?: { name?: string } };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const idsOf = (jobs: Array<{ _id?: unknown }>): string[] => jobs.map(job => String(job._id));

async function reindexUntilDone(indexer: RagIndexerService): Promise<void> {
  for (let round = 1; round <= MAX_REINDEX_ROUNDS; round++) {
    const result = await indexer.reconcile();
    console.log(`Reindex round ${round}: ${JSON.stringify(result)}`);

    if (result.pending === 0) {
      if (result.embedded > 0) {
        // Let the per-minute embedding quota refill before the questions.
        await sleep(RAG_RATE_LIMIT_COOLDOWN_MS);
      }
      return;
    }

    await sleep(RAG_RATE_LIMIT_COOLDOWN_MS);
  }

  throw new Error('Reindex did not finish; check the Gemini embedding quota');
}

function printReport(scores: EvalScore[]): void {
  console.log('\nquestion                          keyword    rag');
  for (const score of scores) {
    console.log(
      `${score.id.padEnd(32)} ${score.keyword.toFixed(2).padStart(8)} ${score.rag.toFixed(2).padStart(6)}`,
    );
  }

  const summary = summarizeScores(scores);
  console.log('\ncategory     count  keyword    rag');
  for (const [category, row] of Object.entries(summary.byCategory)) {
    console.log(
      `${category.padEnd(10)} ${String(row.count).padStart(7)} ${row.keyword
        .toFixed(2)
        .padStart(8)} ${row.rag.toFixed(2).padStart(6)}`,
    );
  }
  console.log(
    `overall            ${summary.overall.keyword.toFixed(2).padStart(8)} ${summary.overall.rag
      .toFixed(2)
      .padStart(6)}`,
  );
  console.log(
    summary.passed
      ? '\nPASS: RAG beats keyword search overall and in every category'
      : '\nFAIL: RAG loses overall or in at least one category',
  );
}

async function main(): Promise<void> {
  const questions = JSON.parse(
    readFileSync(join(__dirname, '../rag/eval/golden-questions.json'), 'utf8'),
  ) as GoldenQuestion[];
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });

  try {
    const chatContext = app.get(ChatContextService, { strict: false });
    const jobsService = app.get(JobsService, { strict: false });
    const retrieval = app.get(RagRetrievalService, { strict: false });

    await reindexUntilDone(app.get(RagIndexerService, { strict: false }));

    const visibleJobs = (await jobsService.searchJobs(
      {},
      RAG_MAX_INDEXED_JOBS,
    )) as unknown as JobWithId[];
    const platform = await chatContext.buildPlatformContext();
    const scores: EvalScore[] = [];

    for (const golden of questions) {
      const context = await chatContext.buildQueryAwareContext(
        golden.question,
        platform,
        golden.previousUserMessage,
      );
      if (context.ragFallback) {
        throw new Error(
          `Semantic search fell back to keywords on "${golden.id}"; check GEMINI_API_KEY and quota, then rerun`,
        );
      }

      if (golden.category === 'company') {
        const relevant = new Set(golden.relevant.companyNames ?? []);
        const keyword = context.detectedCompanies.map(company => company.name);
        const rag =
          keyword.length > 0
            ? keyword
            : (
                await retrieval.searchCompanies(
                  buildRetrievalQuery(golden.question, golden.previousUserMessage),
                )
              ).map(company => company.name);

        scores.push({
          id: golden.id,
          category: golden.category,
          keyword: recallAtK(keyword, relevant, COMPANY_K),
          rag: recallAtK(rag, relevant, COMPANY_K),
        });
        console.log(`${golden.id}: rag top ${rag.slice(0, COMPANY_K).join(' | ') || '(none)'}`);
        continue;
      }

      const relevant = new Set(
        idsOf(visibleJobs.filter(job => isRelevantJob(job, golden.relevant))),
      );
      if (relevant.size === 0 && golden.category !== 'none') {
        console.warn(`${golden.id}: no visible job matches its relevance rule; fix the question`);
      }

      // The old chat path searched only when the message named a skill.
      const skills = context.jobStats?.skills ?? [];
      const keywordJobs = (skills.length > 0
        ? await jobsService.searchJobs({ skills }, 10)
        : []) as unknown as JobWithId[];
      const ragJobs = context.detectedJobs as JobWithId[];

      scores.push({
        id: golden.id,
        category: golden.category,
        keyword: recallAtK(idsOf(keywordJobs), relevant, JOB_K),
        rag: recallAtK(idsOf(ragJobs), relevant, JOB_K),
      });
      const top = ragJobs.slice(0, JOB_K).map(job => `${job.name} @ ${job.company?.name}`);
      console.log(
        `${golden.id}: relevant ${relevant.size}, rag top ${top.join(' | ') || '(none)'}`,
      );
    }

    printReport(scores);
  } finally {
    await app.close();
  }
}

void main()
  .then(() => process.exit(0))
  .catch((error: Error) => {
    console.error('RAG eval failed:', error.message);
    process.exit(1);
  });
