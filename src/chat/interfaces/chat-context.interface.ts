import { ChatCompanySummary } from 'src/companies/interfaces/chat-company.interface';
import { JobSalarySummary } from 'src/jobs/job-search-stats.interface';
import { MatchResultDto } from 'src/matching/dto/match-result.dto';
import { EChatIntent } from '../enums/chat-intent.enum';

export interface PlatformContext {
  activeJobCount: number;
  hiringCompaniesCount: number;
  topSkills: Array<{ name: string; count: number }>;
  topCompanies: Array<{ _id: string; name: string; jobCount: number }>;
  jobsByLevel: Array<{ level: string; count: number }>;
}

export interface UserContext {
  user: { name: string; email: string } | null;
  profile: {
    skills: string[];
    experience: any[];
    education: any[];
    summary?: string;
    yearsOfExperience?: number;
  } | null;
  matchingJobs: any[];
  appliedJobsCount: number;
}

export interface QueryAwareContext {
  detectedJobs: any[];
  detectedCompanies: ChatCompanySummary[];
  includeStats: boolean;
  // Real DB numbers for the filters in the question; detectedJobs holds at most 10 jobs.
  jobStats?: {
    skills: string[];
    location?: string;
    level?: string;
    minSalary?: number;
    formOfWork?: string;
    total: number;
    shown: number;
    highestSalary: JobSalarySummary | null;
  };
  // Semantic retrieval failed and the keyword search filled in.
  ragFallback?: boolean;
}

export interface FullChatContext {
  platform: PlatformContext;
  user: UserContext;
  queryAware: QueryAwareContext;
}

export interface ChatFaqContext {
  topic: string;
  answer: string;
}

export interface ChatCvReviewContext {
  hasProfile: boolean;
  missingFields: string[];
  recommendations: string[];
}

export interface ChatJobMatchingContext {
  selectedJob: any | null;
  matchResult?: MatchResultDto;
  missingReason?: string;
}

export interface IntentAwareChatContext {
  intent: EChatIntent;
  platform?: PlatformContext;
  user: UserContext;
  queryAware: QueryAwareContext;
  faq?: ChatFaqContext;
  cvReview?: ChatCvReviewContext;
  jobMatching?: ChatJobMatchingContext;
  // The job the user is viewing (request jobId), with its description.
  selectedJob?: any;
  contextJobs: any[];
  validJobIds: string[];
}
