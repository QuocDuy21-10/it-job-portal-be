import { ERole } from 'src/casl/enums/role.enum';
import { isAllowedOnPortal } from '../utils/login-portal.util';

describe('isAllowedOnPortal', () => {
  it.each([
    [ERole.SUPER_ADMIN, 'admin', true],
    [ERole.HR, 'admin', true],
    [ERole.NORMAL_USER, 'admin', false],
    [undefined, 'admin', false],
    [ERole.NORMAL_USER, 'candidate', true],
    [ERole.SUPER_ADMIN, 'candidate', false],
    [ERole.HR, 'candidate', false],
  ] as const)('%s on the %s portal → %s', (role, portal, allowed) => {
    expect(isAllowedOnPortal(role, portal)).toBe(allowed);
  });
});
