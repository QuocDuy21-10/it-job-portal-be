import { BadRequestException, Type } from '@nestjs/common';
import { CreateCompanyDto } from 'src/companies/dto/create-company.dto';
import { UpdateCompanyDto } from 'src/companies/dto/update-company.dto';
import { ViValidationPipe } from 'src/utils/validation/vi-validation.pipe';

const validCompany = {
  name: 'Acme',
  address: 'Hà Nội',
  description: 'A company that builds things',
};

// Website is optional: the admin form sends "" when the field is left empty.
describe('company website', () => {
  const pipe = new ViValidationPipe({ whitelist: true });
  const validate = (metatype: Type, body: object) =>
    pipe.transform(body, { type: 'body', metatype });

  it.each([
    ['empty', { website: '' }],
    ['missing', {}],
    ['null', { website: null }],
  ])('create accepts a %s website', async (_label, website) => {
    await expect(
      validate(CreateCompanyDto, { ...validCompany, ...website }),
    ).resolves.toMatchObject(validCompany);
  });

  it('update clears the website with ""', async () => {
    await expect(validate(UpdateCompanyDto, { website: '' })).resolves.toEqual({
      website: '',
    });
  });

  it.each([CreateCompanyDto, UpdateCompanyDto])(
    '%p refuses a website over 100 characters',
    async metatype => {
      await expect(
        validate(metatype, {
          ...validCompany,
          website: `https://${'a'.repeat(93)}`,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
});
