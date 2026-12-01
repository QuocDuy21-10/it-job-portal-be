import { BadRequestException, Type } from '@nestjs/common';
import { UpdateCompanyDto } from 'src/companies/dto/update-company.dto';
import { UpdateJobSourceDto } from 'src/job-ingestion/dto/update-job-source.dto';
import { UpdateJobDto } from 'src/jobs/dto/update-job.dto';
import { UpdateResumeDto } from 'src/resumes/dto/update-resume.dto';
import { UpdateSkillDto } from 'src/skills/dto/update-skill.dto';
import { UpdateSubscriberDto } from 'src/subscribers/dto/update-subscriber.dto';
import { ViValidationPipe } from './vi-validation.pipe';

// [DTO, fields where null is invalid, fields where null clears the value or is ignored]
const CASES: Array<[Type, string[], string[]]> = [
  [
    UpdateJobDto,
    [
      'name',
      'skills',
      'company',
      'salary',
      'quantity',
      'level',
      'formOfWork',
      'description',
      'startDate',
      'endDate',
      'isActive',
    ],
    // The service resolves the pair and rejects it when neither side names a place.
    ['locationCode', 'location'],
  ],
  [
    UpdateCompanyDto,
    ['name', 'address', 'description', 'website'],
    ['logo', 'numberOfEmployees', 'coverImage', 'industry', 'techStack', 'benefits'],
  ],
  [UpdateSkillDto, ['label', 'isActive'], ['aliases', 'category', 'description']],
  [UpdateSubscriberDto, ['name', 'skills'], ['location', 'locationCode']],
  [
    UpdateResumeDto,
    ['status', 'priority', 'isParsed', 'isAnalyzed'],
    ['parsedData', 'aiAnalysis', 'adminNotes', 'hrNotes', 'parseError', 'analysisError'],
  ],
  [UpdateJobSourceDto, ['enabled', 'displayPolicy'], []],
];

describe('null in update DTOs', () => {
  const pipe = new ViValidationPipe({ whitelist: true });
  const validate = (metatype: Type, body: object) =>
    pipe.transform(body, { type: 'body', metatype });

  describe.each(CASES)('%p', (metatype, rejected, allowed) => {
    it.each(rejected)('rejects %s: null', async field => {
      await expect(validate(metatype, { [field]: null })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('accepts an empty body, so every field stays optional', async () => {
      await expect(validate(metatype, {})).resolves.toEqual({});
    });

    if (allowed.length) {
      it.each(allowed)('keeps %s: null', async field => {
        await expect(validate(metatype, { [field]: null })).resolves.toEqual({ [field]: null });
      });
    }
  });
});
