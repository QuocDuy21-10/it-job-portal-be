import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { Model, Types } from 'mongoose';
import { CvProfile, CvProfileDocument } from './schemas/cv-profile.schema';
import { CreateCvProfileDto } from './dto/create-cv-profile.dto';
import { UpdateCvProfileDto } from './dto/update-cv-profile.dto';
import { FilesService } from '../files/files.service';
import { UploadFolderType } from '../files/constants/upload-policy';
import {
  ProfileIdentitySyncService,
  UserIdentitySnapshot,
} from 'src/profile-identity/profile-identity-sync.service';
import { CronLockService } from 'src/redis/cron-lock.service';

// A plain file name: no slashes, and it cannot start with a dot.
const AVATAR_FILE_NAME = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/;
const ORPHANED_AVATAR_CLEANUP_CRON = 'cleanup-orphaned-avatars';

export interface CvProfileDraft {
  isDraft: true;
  userId: string;
  personalInfo: {
    fullName: string;
    title: string;
    avatar?: string;
    phone: string;
    email: string;
    birthday: string;
    gender: string;
    address: string;
    personalLink: string;
    bio: string;
  };
  education: [];
  experience: [];
  skills: [];
  languages: [];
  projects: [];
  certificates: [];
  awards: [];
  isActive: true;
}

@Injectable()
export class CvProfilesService {
  constructor(
    @InjectModel(CvProfile.name)
    private cvProfileModel: Model<CvProfileDocument>,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    private readonly filesService: FilesService,
    private readonly profileIdentitySyncService: ProfileIdentitySyncService,
    private readonly cronLockService: CronLockService,
  ) {}

  private readonly logger = new Logger(CvProfilesService.name);

  // Every signed-in user can upload avatars, and replacing one never deletes the old file.
  @Cron('30 2 * * *', {
    name: ORPHANED_AVATAR_CLEANUP_CRON,
    timeZone: 'Asia/Ho_Chi_Minh',
  })
  async runOrphanedAvatarCleanupCron(): Promise<void> {
    await this.cronLockService.runExclusive(ORPHANED_AVATAR_CLEANUP_CRON, () =>
      this.cleanupOrphanedAvatars(),
    );
  }

  async cleanupOrphanedAvatars(): Promise<{ scanned: number; deleted: number; errors: number }> {
    try {
      const referenced = await this.profileIdentitySyncService.findReferencedAvatarFileNames();
      // cleanupOrphanedFiles keeps files younger than 24 h: an upload not yet saved to a profile.
      return await this.filesService.cleanupOrphanedFiles('avatar', referenced);
    } catch (error) {
      this.logger.error(
        `Orphaned avatar cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      return { scanned: 0, deleted: 0, errors: 1 };
    }
  }

  /**
   * Upsert CV Profile
   * If user already has CV -> update
   * If not -> create new
   */
  async upsertCvProfile(
    userId: string,
    createCvProfileDto: CreateCvProfileDto,
  ): Promise<CvProfile> {
    this.validateUserId(userId);

    const userIdentity = await this.profileIdentitySyncService.getUserIdentity(userId);
    const existingCv = await this.findByUserId(userId);
    await this.assertAvatarUsable(
      createCvProfileDto.personalInfo?.avatar,
      [existingCv?.personalInfo?.avatar, userIdentity.avatar],
      userId,
    );
    const canonicalCvProfileDto = this.buildCanonicalCvProfileDto(
      createCvProfileDto,
      userIdentity,
      existingCv,
    );

    const result = existingCv
      ? await this.updateCvProfile(userId, canonicalCvProfileDto)
      : await this.createCvProfile(userId, canonicalCvProfileDto);

    await this.profileIdentitySyncService.syncUserIdentityFromCv(
      userId,
      canonicalCvProfileDto.personalInfo,
    );

    // Invalidate chat user context cache so next chat message gets fresh profile data
    await this.cacheManager.del(`chat_ctx:${userId}`);

    return result;
  }

  // Only an avatar the user already has, or one they uploaded through /files, may be saved: the value
  // is also synced to the account, so anything else could point it at an arbitrary host.
  private async assertAvatarUsable(
    avatar: string | undefined,
    current: Array<string | undefined>,
    userId: string,
  ): Promise<void> {
    if (!avatar) return;
    // Old records may hold a bare file name, which the API returns as a full URL.
    const known = current.flatMap(value =>
      value && !value.startsWith('http') ? [value, this.legacyAvatarUrl(value)] : [value],
    );
    if (known.includes(avatar)) return;

    const prefix = this.filesService.buildFileUrl(UploadFolderType.AVATAR, 'x').slice(0, -1);
    const fileName = avatar.startsWith(prefix) ? avatar.slice(prefix.length) : '';
    const image = AVATAR_FILE_NAME.test(fileName)
      ? await this.filesService.headImage(UploadFolderType.AVATAR, fileName)
      : null;
    if (image?.owner !== userId) {
      throw new BadRequestException('Ảnh đại diện không hợp lệ, vui lòng tải ảnh lên lại');
    }
  }

  private legacyAvatarUrl(stored: string): string {
    return this.filesService.buildFileUrl(
      UploadFolderType.AVATAR,
      stored.split('/').pop() as string,
    );
  }

  private buildCanonicalCvProfileDto(
    createCvProfileDto: CreateCvProfileDto,
    userIdentity: UserIdentitySnapshot,
    existingCv: CvProfile | null,
  ): CreateCvProfileDto {
    if (!createCvProfileDto.personalInfo) {
      throw new BadRequestException('Thông tin cá nhân là bắt buộc');
    }

    this.profileIdentitySyncService.assertCvEmailMatchesUser(
      createCvProfileDto.personalInfo.email,
      userIdentity.email,
    );

    const existingAvatar = existingCv?.personalInfo?.avatar;
    const avatar = createCvProfileDto.personalInfo.avatar || existingAvatar || userIdentity.avatar;

    return {
      ...createCvProfileDto,
      personalInfo: {
        ...createCvProfileDto.personalInfo,
        ...(avatar ? { avatar } : {}),
        email: userIdentity.email,
      },
    };
  }

  /**
   * Create new CV Profile
   * Private method - only called from upsert
   */
  private async createCvProfile(
    userId: string,
    createCvProfileDto: CreateCvProfileDto,
  ): Promise<CvProfile> {
    const cvProfile = new this.cvProfileModel({
      ...createCvProfileDto,
      userId: new Types.ObjectId(userId),
      isActive: true,
      lastUpdated: new Date(),
    });

    try {
      return await cvProfile.save();
    } catch (error) {
      if (error.code === 11000) {
        throw new ConflictException('Người dùng này đã có hồ sơ CV');
      }
      throw error;
    }
  }

  /**
   * Update existing CV Profile
   * Private method - only called from upsert
   */
  private async updateCvProfile(
    userId: string,
    updateCvProfileDto: UpdateCvProfileDto,
  ): Promise<CvProfile> {
    const updatedCv = await this.cvProfileModel
      .findOneAndUpdate(
        { userId: new Types.ObjectId(userId) },
        {
          ...updateCvProfileDto,
          lastUpdated: new Date(),
        },
        { new: true, runValidators: true },
      )
      .exec();

    if (!updatedCv) {
      throw new NotFoundException('Không tìm thấy hồ sơ CV');
    }

    return updatedCv;
  }

  /**
   * Get CV Profile by User ID
   */
  async findByUserId(userId: string): Promise<CvProfile | null> {
    this.validateUserId(userId);

    return this.cvProfileModel.findOne({ userId: new Types.ObjectId(userId) }).exec();
  }

  /**
   * Get current user's CV Profile
   * Throws error if not found
   */
  async getCurrentUserCv(userId: string): Promise<CvProfile | null>;
  async getCurrentUserCv(
    userId: string,
    options: { includeDraft: true },
  ): Promise<CvProfile | CvProfileDraft>;
  async getCurrentUserCv(
    userId: string,
    options: { includeDraft?: boolean } = {},
  ): Promise<CvProfile | CvProfileDraft | null> {
    const cvProfile = await this.findByUserId(userId);

    if (cvProfile) {
      return this.transformCvProfileUrls(cvProfile);
    }

    if (!options.includeDraft) {
      return null;
    }

    const userIdentity = await this.profileIdentitySyncService.getUserIdentity(userId);
    return this.buildDraftCvProfile(userIdentity);
  }

  private buildDraftCvProfile(userIdentity: UserIdentitySnapshot): CvProfileDraft {
    return {
      isDraft: true,
      userId: userIdentity._id,
      personalInfo: {
        fullName: userIdentity.name,
        title: '',
        ...(userIdentity.avatar ? { avatar: userIdentity.avatar } : {}),
        phone: '',
        email: userIdentity.email,
        birthday: '',
        gender: '',
        address: '',
        personalLink: '',
        bio: '',
      },
      education: [],
      experience: [],
      skills: [],
      languages: [],
      projects: [],
      certificates: [],
      awards: [],
      isActive: true,
    };
  }

  /**
   * Transform CV Profile avatar path to full URL
   * @param cvProfile - CV Profile document
   * @returns CV Profile with full avatar URL
   */
  private transformCvProfileUrls(cvProfile: CvProfile): any {
    if (!cvProfile) {
      return cvProfile;
    }

    const cvObject = (cvProfile as any).toObject ? (cvProfile as any).toObject() : { ...cvProfile };

    // Transform avatar URL if exists and is not already a full URL
    if (cvObject.personalInfo?.avatar && !cvObject.personalInfo.avatar.startsWith('http')) {
      cvObject.personalInfo.avatar = this.legacyAvatarUrl(cvObject.personalInfo.avatar);
    }

    return cvObject;
  }

  /**
   * Delete CV Profile
   */
  async deleteCvProfile(userId: string): Promise<void> {
    this.validateUserId(userId);

    const result = await this.cvProfileModel
      .deleteOne({ userId: new Types.ObjectId(userId) })
      .exec();

    if (result.deletedCount === 0) {
      throw new NotFoundException('Không tìm thấy hồ sơ CV');
    }
  }

  /**
   * Soft delete - deactivate CV Profile
   */
  async deactivateCvProfile(userId: string): Promise<CvProfile> {
    const updatedCv = await this.cvProfileModel
      .findOneAndUpdate(
        { userId: new Types.ObjectId(userId) },
        { isActive: false, lastUpdated: new Date() },
        { new: true },
      )
      .exec();

    if (!updatedCv) {
      throw new NotFoundException('Không tìm thấy hồ sơ CV');
    }

    return updatedCv;
  }

  /**
   * Activate CV Profile
   */
  async activateCvProfile(userId: string): Promise<CvProfile> {
    const updatedCv = await this.cvProfileModel
      .findOneAndUpdate(
        { userId: new Types.ObjectId(userId) },
        { isActive: true, lastUpdated: new Date() },
        { new: true },
      )
      .exec();

    if (!updatedCv) {
      throw new NotFoundException('Không tìm thấy hồ sơ CV');
    }

    return updatedCv;
  }

  /**
   * Check if user has CV Profile
   */
  async hasCvProfile(userId: string): Promise<boolean> {
    this.validateUserId(userId);

    const count = await this.cvProfileModel
      .countDocuments({ userId: new Types.ObjectId(userId) })
      .exec();

    return count > 0;
  }

  /**
   * Get CV Profile by ID
   */
  async findById(cvProfileId: string): Promise<CvProfile> {
    this.validateUserId(cvProfileId);

    const cvProfile = await this.cvProfileModel.findById(cvProfileId).exec();

    if (!cvProfile) {
      throw new NotFoundException('Không tìm thấy hồ sơ CV');
    }

    return cvProfile;
  }

  /**
   * Validate User ID format
   */
  private validateUserId(userId: string): void {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('ID người dùng không đúng định dạng');
    }
  }

  /**
   * Get all CV Profiles (Admin only)
   * With pagination
   */
  async findAll(
    page: number = 1,
    limit: number = 10,
  ): Promise<{ data: CvProfile[]; total: number; page: number; limit: number }> {
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.cvProfileModel.find().skip(skip).limit(limit).sort({ createdAt: -1 }).exec(),
      this.cvProfileModel.countDocuments().exec(),
    ]);

    return {
      data,
      total,
      page,
      limit,
    };
  }
}
