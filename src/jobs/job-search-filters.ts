export interface JobSearchFilters {
  skills?: string[];
  level?: string;
  // A catalog code or free text; resolved like the public job list.
  location?: string;
  minSalary?: number;
  formOfWork?: string;
}

export const hasJobSearchFilters = (filters: JobSearchFilters): boolean =>
  Boolean(
    filters.skills?.length ||
      filters.level ||
      filters.location ||
      filters.minSalary ||
      filters.formOfWork,
  );
