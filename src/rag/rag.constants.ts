export const RAG_SOURCE_TYPES = ['job', 'company'] as const;
export type RagSourceType = (typeof RAG_SOURCE_TYPES)[number];

export const RAG_REINDEX_CRON = 'rag-reindex';
// Small batches and a per-run cap keep one run under the free tier's ~100 embedding requests a minute.
export const RAG_EMBED_BATCH_SIZE = 40;
export const RAG_MAX_EMBEDS_PER_RUN = 80;
// shortcut: the index covers at most this many jobs/companies; page through them when the catalog grows past it.
export const RAG_MAX_INDEXED_JOBS = 5000;
export const RAG_MAX_INDEXED_COMPANIES = 1000;
// shortcut: candidate vectors are loaded from Mongo per question; cache them in memory past ~5k jobs.
export const RAG_CANDIDATE_LIMIT = 500;

// Tuned with `npm run eval:rag`.
export const RAG_MIN_SIMILARITY = 0.5;
export const RAG_SKILL_BONUS = 0.1;
export const RAG_COMPANY_LIMIT = 3;

export const RAG_QUERY_EMBED_TIMEOUT_MS = 3000;
export const RAG_QUERY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const RAG_QUERY_CACHE_PREFIX = 'rag:qemb';
export const RAG_RATE_LIMIT_COOLDOWN_MS = 60_000;
// A follow-up shorter than this ("còn ở Hà Nội?") is embedded together with the previous user message.
export const RAG_SHORT_QUERY_WORDS = 6;

export const RAG_EXCERPT_JOBS = 3;
export const RAG_EXCERPT_LENGTH = 400;
export const RAG_SELECTED_JOB_DESCRIPTION_LENGTH = 1500;

export const RAG_FALLBACK_FLAG = 'rag_fallback';
