import { buildCompanyDocumentText, buildJobDocumentText } from './rag-document-text';

describe('RAG document text', () => {
  it('describes a job on labelled lines with plain-text description', () => {
    expect(
      buildJobDocumentText({
        name: 'Senior Backend Engineer (Go)',
        company: { name: 'MoMo' },
        skills: ['Go', 'Kafka'],
        level: 'Senior',
        formOfWork: 'Hybrid',
        location: 'TP. Hồ Chí Minh',
        salary: 60000000,
        description: '<p>Build payment APIs &amp; services.</p>',
      }),
    ).toBe(
      [
        'Senior Backend Engineer (Go)',
        'Công ty: MoMo',
        'Kỹ năng: Go, Kafka',
        'Cấp bậc: Senior | Hình thức: Hybrid | Địa điểm: TP. Hồ Chí Minh',
        'Lương: 60000000 VND/tháng',
        'Build payment APIs & services.',
      ].join('\n'),
    );
  });

  it('drops lines whose fields are empty', () => {
    expect(buildJobDocumentText({ name: 'Go Engineer', skills: [], level: 'Junior' })).toBe(
      'Go Engineer\nCấp bậc: Junior',
    );
  });

  it('describes a company with tech stack and benefits', () => {
    expect(
      buildCompanyDocumentText({
        name: 'MoMo',
        industry: 'FINTECH_BANKING',
        numberOfEmployees: 2000,
        address: 'HCM',
        techStack: ['Go'],
        benefits: [
          { type: 'REMOTE_HYBRID', note: null },
          { type: 'OTHER', note: 'Free lunch' },
        ],
        description: 'E-wallet',
      }),
    ).toBe(
      [
        'MoMo',
        'Ngành: FINTECH_BANKING | Quy mô: 2000 nhân viên | Địa chỉ: HCM',
        'Tech stack: Go',
        'Phúc lợi: REMOTE_HYBRID, OTHER (Free lunch)',
        'E-wallet',
      ].join('\n'),
    );
  });
});
