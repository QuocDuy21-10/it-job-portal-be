import mongoose from 'mongoose';

export interface ChatCompanyBenefit {
  type: string;
  note?: string | null;
}

export interface ChatCompanyRow {
  _id: mongoose.Types.ObjectId;
  name: string;
  address: string;
  description: string;
  numberOfEmployees?: number;
  industry?: string | null;
  techStack?: string[];
  benefits?: ChatCompanyBenefit[];
}

export interface ChatCompanySummary {
  _id: string;
  name: string;
  address: string;
  description: string;
  jobCount: number;
  industry?: string | null;
  numberOfEmployees?: number;
  techStack?: string[];
  benefits?: ChatCompanyBenefit[];
}
