import { EJobFormOfWork } from 'src/jobs/enums/job-form-of-work.enum';
import { EJobLevel } from 'src/jobs/enums/job-level.enum';
import { resolveLocationFromInput } from 'src/utils/location-catalog';

export interface ChatQueryHardFilters {
  location?: string;
  level?: EJobLevel;
  minSalary?: number;
  formOfWork?: EJobFormOfWork;
}

// "manager" is left out on purpose: "Engineering Manager" jobs are stored as Lead.
const LEVEL_KEYWORDS: Array<[EJobLevel, string[]]> = [
  [EJobLevel.INTERN, ['intern', 'internship', 'thuc tap']],
  [EJobLevel.JUNIOR, ['junior', 'fresher', 'moi ra truong', 'moi tot nghiep']],
  [EJobLevel.MID_LEVEL, ['middle', 'mid', 'mid level']],
  [EJobLevel.SENIOR, ['senior']],
  [EJobLevel.LEAD, ['lead', 'leader', 'truong nhom']],
];

const FORM_OF_WORK_KEYWORDS: Array<[EJobFormOfWork, string[]]> = [
  [EJobFormOfWork.REMOTE, ['remote', 'tu xa', 'wfh', 'work from home']],
  [EJobFormOfWork.HYBRID, ['hybrid']],
  [EJobFormOfWork.PART_TIME, ['part time', 'ban thoi gian']],
  [EJobFormOfWork.FREELANCE, ['freelance', 'freelancer']],
  [EJobFormOfWork.FULL_TIME, ['full time', 'toan thoi gian']],
];

const MAX_LOCATION_WORDS = 4;
// Only VND amounts after a lower-bound word; "$" or "usd" would need an exchange rate.
const MIN_SALARY_PATTERN =
  /(?:^|\s)(?:tren|tu|it nhat|toi thieu|hon|>=?)\s*(\d+(?:[.,]\d+)?)\s*(?:trieu|tr|m)(?![a-z])/;
const VND_PER_MILLION = 1_000_000;

export function parseChatQueryFilters(message: string): ChatQueryHardFilters {
  const folded = message
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ');
  const words = folded.replace(/[^a-z0-9]+/g, ' ').trim();
  const padded = ` ${words} `;

  const filters: ChatQueryHardFilters = {};
  const location = findLocationCode(words);
  const level = findSingle(padded, LEVEL_KEYWORDS);
  const minSalary = findMinSalary(folded);
  const formOfWork = findSingle(padded, FORM_OF_WORK_KEYWORDS);

  if (location) filters.location = location;
  if (level) filters.level = level;
  if (minSalary) filters.minSalary = minSalary;
  if (formOfWork) filters.formOfWork = formOfWork;

  return filters;
}

// A value counts only when the message names exactly one ("junior hoặc senior" sets no level).
function findSingle<T>(padded: string, table: Array<[T, string[]]>): T | undefined {
  const found = table
    .filter(([, keywords]) => keywords.some(keyword => padded.includes(` ${keyword} `)))
    .map(([value]) => value);

  return found.length === 1 ? found[0] : undefined;
}

function findLocationCode(words: string): string | undefined {
  const tokens = words.split(' ').filter(Boolean);
  const codes = new Set<string>();

  for (let start = 0; start < tokens.length; start++) {
    for (let size = 1; size <= MAX_LOCATION_WORDS && start + size <= tokens.length; size++) {
      const entry = resolveLocationFromInput(tokens.slice(start, start + size).join(' '));
      // "remote" is a catalog pseudo-location; the work-form filter covers it.
      if (entry && entry.code !== 'remote') {
        codes.add(entry.code);
      }
    }
  }

  return codes.size === 1 ? [...codes][0] : undefined;
}

function findMinSalary(folded: string): number | undefined {
  const match = folded.match(MIN_SALARY_PATTERN);
  return match ? Math.round(Number(match[1].replace(',', '.')) * VND_PER_MILLION) : undefined;
}
