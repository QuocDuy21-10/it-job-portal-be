import { ERole } from 'src/casl/enums/role.enum';

export type LoginPortal = 'admin' | 'candidate';

export const ADMIN_PORTAL_ROLES: readonly ERole[] = [ERole.SUPER_ADMIN, ERole.HR];

/** Admin roles belong to the admin portal only, every other role to the candidate one. */
export function isAllowedOnPortal(role: ERole | string | undefined, portal: LoginPortal): boolean {
  const isAdminRole = ADMIN_PORTAL_ROLES.includes(role as ERole);
  return portal === 'admin' ? isAdminRole : !isAdminRole;
}
