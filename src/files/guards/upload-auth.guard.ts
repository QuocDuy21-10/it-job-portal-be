import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  ALLOWED_FOLDER_TYPES,
  UPLOAD_POLICIES,
  UploadFolderType,
  getUploadFolderType,
} from '../constants/upload-policy';
import { ERole } from 'src/casl/enums/role.enum';

@Injectable()
export class UploadAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string>;
      body?: { folderType?: unknown };
      user?: { role?: ERole };
    }>();

    // The intent endpoint takes the folder from the JSON body, so the body must win over the header;
    // multipart bodies are not parsed yet when guards run, and those use the header.
    const bodyFolder = request.body?.folderType;
    const rawFolder =
      typeof bodyFolder === 'string'
        ? bodyFolder.toLowerCase()
        : getUploadFolderType(request.headers);

    if (!rawFolder || !ALLOWED_FOLDER_TYPES.includes(rawFolder)) {
      throw new BadRequestException(
        `X-Folder-Type '${rawFolder}' không hợp lệ. Giá trị cho phép: ${ALLOWED_FOLDER_TYPES.join(', ')}`,
      );
    }

    const policy = UPLOAD_POLICIES[rawFolder as UploadFolderType];

    if (policy.requiredRoles && policy.requiredRoles.length > 0) {
      const userRole = request.user?.role;
      if (!userRole || !policy.requiredRoles.includes(userRole)) {
        throw new ForbiddenException(
          `Tải lên '${rawFolder}' cần một trong các vai trò: ${policy.requiredRoles.join(', ')}`,
        );
      }
    }

    return true;
  }
}
