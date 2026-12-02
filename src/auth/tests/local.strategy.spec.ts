import { UnauthorizedException } from '@nestjs/common';
import { LocalStrategy } from '../passport/local.strategy';

describe('LocalStrategy', () => {
  const authService = { validateUser: jest.fn() };
  const strategy = new LocalStrategy(authService as any);

  beforeEach(() => jest.clearAllMocks());

  it('validates against the candidate portal by default', async () => {
    authService.validateUser.mockResolvedValue({ email: 'a@b.co' });

    await strategy.validate({} as any, 'a@b.co', 'pw');

    expect(authService.validateUser).toHaveBeenCalledWith('a@b.co', 'pw', 'candidate');
  });

  it('validates against the admin portal when the admin guard marked the request', async () => {
    authService.validateUser.mockResolvedValue({ email: 'a@b.co' });

    await strategy.validate({ loginPortal: 'admin' } as any, 'a@b.co', 'pw');

    expect(authService.validateUser).toHaveBeenCalledWith('a@b.co', 'pw', 'admin');
  });

  it('answers every failure with the same 401', async () => {
    authService.validateUser.mockResolvedValue(null);

    await expect(strategy.validate({} as any, 'a@b.co', 'pw')).rejects.toThrow(
      new UnauthorizedException('Email hoặc mật khẩu không chính xác'),
    );
  });
});
