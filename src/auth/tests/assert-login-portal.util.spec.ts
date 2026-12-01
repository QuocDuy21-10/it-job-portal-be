import { ForbiddenException } from '@nestjs/common';
import { ERole } from 'src/casl/enums/role.enum';
import { assertLoginPortal } from '../utils/assert-login-portal.util';

describe('assertLoginPortal', () => {
  it.each([ERole.SUPER_ADMIN, ERole.HR])('lets %s into the admin portal', role => {
    expect(() => assertLoginPortal({ role }, 'admin')).not.toThrow();
  });

  it('keeps a candidate out of the admin portal', () => {
    expect(() => assertLoginPortal({ role: ERole.NORMAL_USER }, 'admin')).toThrow(
      new ForbiddenException('Tài khoản này không có quyền truy cập trang quản trị.'),
    );
  });

  it('keeps a user with no role out of the admin portal', () => {
    expect(() => assertLoginPortal({}, 'admin')).toThrow(ForbiddenException);
  });

  it('lets a candidate into the candidate portal', () => {
    expect(() => assertLoginPortal({ role: ERole.NORMAL_USER }, 'candidate')).not.toThrow();
  });

  it.each([ERole.SUPER_ADMIN, ERole.HR])('sends %s away from the candidate portal', role => {
    expect(() => assertLoginPortal({ role }, 'candidate')).toThrow(
      new ForbiddenException('Tài khoản quản trị vui lòng đăng nhập tại trang quản trị.'),
    );
  });
});
