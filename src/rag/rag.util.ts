import { createHash } from 'crypto';
import { decode } from 'he';
import { htmlToText } from 'src/job-ingestion/ingestion-filters';
import { RAG_SHORT_QUERY_WORDS } from './rag.constants';

export const hashText = (text: string): string => createHash('sha256').update(text).digest('hex');

export const cosineSimilarity = (a: number[], b: number[]): number => {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
};

export const buildRetrievalQuery = (message: string, previousUserMessage?: string): string => {
  const current = message.trim();
  const previous = previousUserMessage?.trim();
  const wordCount = current.split(/\s+/).filter(Boolean).length;

  return previous && wordCount < RAG_SHORT_QUERY_WORDS ? `${previous}\n${current}` : current;
};

export const toPlainText = (html?: string | null): string =>
  html ? decode(htmlToText(html)).replace(/\s+/g, ' ').trim() : '';

export const truncateText = (text: string, maxLength: number): string =>
  text.length > maxLength ? `${text.slice(0, maxLength).replace(/\s+\S*$/, '')}…` : text;
