import { toPlainText } from './rag.util';

export interface RagJobSource {
  name: string;
  company?: { name?: string };
  skills?: string[];
  level?: string;
  formOfWork?: string;
  location?: string;
  salary?: number;
  description?: string;
}

export interface RagCompanySource {
  name: string;
  industry?: string | null;
  numberOfEmployees?: number;
  address?: string;
  techStack?: string[];
  benefits?: Array<{ type: string; note?: string | null }>;
  description?: string;
}

type Part = string | number | false | null | undefined;

const joinParts = (parts: Part[], separator: string): string =>
  parts.filter(Boolean).join(separator);

export const buildJobDocumentText = (job: RagJobSource): string =>
  joinParts(
    [
      job.name,
      job.company?.name && `Công ty: ${job.company.name}`,
      job.skills?.length && `Kỹ năng: ${job.skills.join(', ')}`,
      joinParts(
        [
          job.level && `Cấp bậc: ${job.level}`,
          job.formOfWork && `Hình thức: ${job.formOfWork}`,
          job.location && `Địa điểm: ${job.location}`,
        ],
        ' | ',
      ),
      job.salary && `Lương: ${job.salary} VND/tháng`,
      toPlainText(job.description),
    ],
    '\n',
  );

export const buildCompanyDocumentText = (company: RagCompanySource): string =>
  joinParts(
    [
      company.name,
      joinParts(
        [
          company.industry && `Ngành: ${company.industry}`,
          company.numberOfEmployees && `Quy mô: ${company.numberOfEmployees} nhân viên`,
          company.address && `Địa chỉ: ${company.address}`,
        ],
        ' | ',
      ),
      company.techStack?.length && `Tech stack: ${company.techStack.join(', ')}`,
      company.benefits?.length &&
        `Phúc lợi: ${company.benefits
          .map(benefit => (benefit.note ? `${benefit.type} (${benefit.note})` : benefit.type))
          .join(', ')}`,
      toPlainText(company.description),
    ],
    '\n',
  );
