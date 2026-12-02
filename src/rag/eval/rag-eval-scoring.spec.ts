import { isRelevantJob, recallAtK, summarizeScores } from './rag-eval-scoring';

describe('RAG eval scoring', () => {
  const job = {
    name: 'Senior DevOps Engineer (AWS/Kubernetes)',
    skills: ['AWS', 'Kubernetes'],
    locationCode: 'ha-noi',
    level: 'Senior',
    formOfWork: 'Hybrid',
    salary: 70_000_000,
  };

  it('matches a job only when every rule holds', () => {
    expect(isRelevantJob(job, { nameIncludes: ['devops engineer'], locationCode: 'ha-noi' })).toBe(
      true,
    );
    expect(isRelevantJob(job, { skillsInclude: ['kubernetes'], minSalary: 60_000_000 })).toBe(true);
    expect(isRelevantJob(job, { nameIncludes: ['DevOps'], level: 'Junior' })).toBe(false);
    expect(isRelevantJob(job, { formOfWork: 'Remote' })).toBe(false);
  });

  it('caps recall at the number of relevant items', () => {
    const relevant = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(recallAtK(['a', 'x', 'b', 'c', 'd'], relevant, 5)).toBeCloseTo(4 / 5);
    expect(recallAtK(['a'], new Set(['a', 'b']), 5)).toBeCloseTo(1 / 2);
    expect(recallAtK(['x', 'y', 'z', 'w', 'v', 'a'], new Set(['a']), 5)).toBe(0);
  });

  it('scores a question with no relevant item by whether nothing was returned', () => {
    expect(recallAtK([], new Set(), 5)).toBe(1);
    expect(recallAtK(['a'], new Set(), 5)).toBe(0);
  });

  it('passes only when RAG wins overall and loses no category', () => {
    const pass = summarizeScores([
      { id: '1', category: 'semantic', keyword: 0, rag: 1 },
      { id: '2', category: 'none', keyword: 1, rag: 1 },
    ]);
    expect(pass.overall).toEqual({ keyword: 0.5, rag: 1 });
    expect(pass.byCategory.semantic).toEqual({ keyword: 0, rag: 1, count: 1 });
    expect(pass.passed).toBe(true);

    const fail = summarizeScores([
      { id: '1', category: 'semantic', keyword: 0, rag: 1 },
      { id: '2', category: 'none', keyword: 1, rag: 0.5 },
    ]);
    expect(fail.passed).toBe(false);
  });
});
