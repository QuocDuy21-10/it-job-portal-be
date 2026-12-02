export type GoldenCategory = 'semantic' | 'filter' | 'followup' | 'company' | 'none';

export interface GoldenRelevance {
  nameIncludes?: string[];
  skillsInclude?: string[];
  locationCode?: string;
  level?: string;
  formOfWork?: string;
  minSalary?: number;
  companyNames?: string[];
}

export interface GoldenQuestion {
  id: string;
  category: GoldenCategory;
  question: string;
  previousUserMessage?: string;
  relevant: GoldenRelevance;
}

export interface EvalJob {
  name: string;
  skills?: string[];
  locationCode?: string;
  level?: string;
  formOfWork?: string;
  salary?: number;
}

export interface EvalScore {
  id: string;
  category: GoldenCategory;
  keyword: number;
  rag: number;
}

export interface EvalSummary {
  byCategory: Record<string, { keyword: number; rag: number; count: number }>;
  overall: { keyword: number; rag: number };
  passed: boolean;
}

const lower = (value: string) => value.toLowerCase();

export const isRelevantJob = (job: EvalJob, relevant: GoldenRelevance): boolean => {
  const name = lower(job.name);
  const skills = (job.skills ?? []).map(lower);

  return (
    (!relevant.nameIncludes || relevant.nameIncludes.some(part => name.includes(lower(part)))) &&
    (!relevant.skillsInclude ||
      relevant.skillsInclude.some(skill => skills.includes(lower(skill)))) &&
    (!relevant.locationCode || job.locationCode === relevant.locationCode) &&
    (!relevant.level || job.level === relevant.level) &&
    (!relevant.formOfWork || job.formOfWork === relevant.formOfWork) &&
    (!relevant.minSalary || (job.salary ?? 0) >= relevant.minSalary)
  );
};

// Capped at the number of relevant items, so a question with 15 relevant jobs can still score 1.
export const recallAtK = (resultKeys: string[], relevantKeys: Set<string>, k: number): number => {
  if (relevantKeys.size === 0) {
    return resultKeys.length === 0 ? 1 : 0;
  }

  const hits = resultKeys.slice(0, k).filter(key => relevantKeys.has(key)).length;
  return hits / Math.min(k, relevantKeys.size);
};

const average = (values: number[]): number =>
  values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

export const summarizeScores = (scores: EvalScore[]): EvalSummary => {
  const byCategory: EvalSummary['byCategory'] = {};

  for (const category of new Set(scores.map(score => score.category))) {
    const rows = scores.filter(score => score.category === category);
    byCategory[category] = {
      keyword: average(rows.map(row => row.keyword)),
      rag: average(rows.map(row => row.rag)),
      count: rows.length,
    };
  }

  const overall = {
    keyword: average(scores.map(score => score.keyword)),
    rag: average(scores.map(score => score.rag)),
  };
  const passed =
    overall.rag > overall.keyword &&
    Object.values(byCategory).every(category => category.rag >= category.keyword);

  return { byCategory, overall, passed };
};
