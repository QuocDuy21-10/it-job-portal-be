import { ForbiddenException } from '@nestjs/common';
import { ERole } from 'src/casl/enums/role.enum';

export type LoginPortal = 'admin' | 'candidate';

export const ADMIN_PORTAL_ROLES: readonly ERole[] = [ERole.SUPER_ADMIN, ERole.HR];

/** Admin roles belong to the admin portal only, every other role to the candidate one. */
export function isAllowedOnPortal(role: ERole | string | undefined, portal: LoginPortal): boolean {
  const isAdminRole = ADMIN_PORTAL_ROLES.includes(role as ERole);
  return portal === 'admin' ? isAdminRole : !isAdminRole;
}

/** Admin roles sign in through the admin portal only, candidates through the public one. */
export function assertLoginPortal(user: { role?: ERole | string }, portal: LoginPortal): void {
  const isAdminRole = ADMIN_PORTAL_ROLES.includes(user.role as ERole);

  if (portal === 'admin' && !isAdminRole) {
    throw new ForbiddenException('Tài khoản này không có quyền truy cập trang quản trị.');
  }
  if (portal === 'candidate' && isAdminRole) {
    throw new ForbiddenException('Tài khoản quản trị vui lòng đăng nhập tại trang quản trị.');
  }
}
