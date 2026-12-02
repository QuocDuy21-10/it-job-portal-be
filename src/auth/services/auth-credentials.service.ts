import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { MailerService } from '@nestjs-modules/mailer';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import Redis from 'ioredis';
import { REDIS_CLIENT } from 'src/redis/redis.module';
import { randomUUID } from 'crypto';
import { AuthRegisterDto } from '../dto/auth-register.dto';
import { ChangePasswordDto } from '../dto/change-password.dto';
import { ForgotPasswordDto } from '../dto/forgot-password.dto';
import { ResetPasswordDto } from '../dto/reset-password.dto';
import { SetPasswordDto } from '../dto/set-password.dto';
import { IUser } from 'src/users/user.interface';
import { UsersService } from 'src/users/users.service';
import { SessionsService } from 'src/sessions/sessions.service';
import { AuthVerificationService } from './auth-verification.service';
import { assertAuthenticatedAccountState } from '../utils/assert-authenticated-account-state.util';
import { isAllowedOnPortal, LoginPortal } from '../utils/assert-login-portal.util';

const RESET_PASSWORD_TTL_MS = 10 * 60 * 1000; // 10 minutes
// Per-email lockout on top of the per-IP throttler, so a proxy pool cannot brute-force one account.
const LOGIN_FAILURE_LIMIT = 10;
const LOGIN_FAILURE_WINDOW_SECONDS = 15 * 60;
// bcrypt hash (cost 10, like real ones) of a throwaway value: unknown emails and Google-only
// accounts spend the same time in compare as a wrong password, so timing does not reveal them.
const DUMMY_PASSWORD_HASH = '$2b$10$mFAzN4DBuES8ZRHPB/BVfeJB39.J2a5j.HGmdjpOTjEto1KnwUyjq';

@Injectable()
export class AuthCredentialsService {
  private readonly logger = new Logger(AuthCredentialsService.name);
  constructor(
    private readonly usersService: UsersService,
    private readonly sessionsService: SessionsService,
    private readonly configService: ConfigService,
    private readonly mailerService: MailerService,
    private readonly authVerificationService: AuthVerificationService,
    @Inject(REDIS_CLIENT) private readonly redisClient: Redis,
  ) {}

  // Async bcryptjs yields to the event loop between rounds instead of holding it for the whole hash.
  hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
  }

  async validateUser(email: string, password: string, portal: LoginPortal): Promise<any> {
    const failureKey = `login:fail:${email.toLowerCase()}`;
    const failures = Number((await this.redisClient.get(failureKey)) ?? 0);
    if (failures >= LOGIN_FAILURE_LIMIT) {
      throw new HttpException(
        'Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.usersService.findOneByUserEmail(email);
    const passwordMatches = await this.usersService.isValidPassword(
      password,
      user?.password || DUMMY_PASSWORD_HASH,
    );

    // A wrong portal fails exactly like a wrong password, so neither reveals the account's role.
    if (user?.password && passwordMatches && isAllowedOnPortal(user.role, portal)) {
      assertAuthenticatedAccountState(user);
      await this.redisClient.del(failureKey);

      return {
        ...user.toObject(),
      };
    }

    // Unknown emails count too, so the lockout does not reveal which accounts exist.
    await this.redisClient
      .pipeline()
      .incr(failureKey)
      .expire(failureKey, LOGIN_FAILURE_WINDOW_SECONDS, 'NX')
      .exec();
    return null;
  }

  async register(registerUserDto: AuthRegisterDto) {
    const { email } = registerUserDto;

    const existingUser = await this.usersService.findUserByEmail(email);
    if (existingUser && existingUser.isActive) {
      throw new BadRequestException('Email đã tồn tại');
    }

    let newUser: any;
    if (existingUser && !existingUser.isActive) {
      newUser = await this.usersService.updateUnverifiedUser(
        existingUser._id.toString(),
        registerUserDto,
      );
    } else {
      try {
        newUser = await this.usersService.register(registerUserDto);
      } catch (err) {
        if (err?.code === 11000) {
          throw new BadRequestException('Email đã tồn tại');
        }
        throw err;
      }
    }

    await this.authVerificationService.sendVerificationCode(newUser);

    return {
      _id: newUser?._id,
      createdAt: newUser?.createdAt,
      message: 'Vui lòng kiểm tra email để kích hoạt tài khoản',
    };
  }

  async changePassword(user: IUser, changePasswordDto: ChangePasswordDto) {
    const { currentPassword, newPassword } = changePasswordDto;

    const userInDb = await this.usersService.findOneByUserEmail(user.email);
    if (!userInDb) throw new BadRequestException('Không tìm thấy người dùng');

    if (!userInDb.password) {
      throw new BadRequestException(
        'Tài khoản này chưa có mật khẩu. Vui lòng sử dụng chức năng tạo mật khẩu.',
      );
    }

    const isValid = await this.usersService.isValidPassword(currentPassword, userInDb.password);
    if (!isValid) {
      throw new BadRequestException('Mật khẩu hiện tại không chính xác');
    }

    const newPasswordHash = await this.hashPassword(newPassword);
    await this.usersService.updatePassword(userInDb._id.toString(), newPasswordHash);
    await this.sessionsService.deleteAllUserSessions(userInDb._id.toString());

    return { message: 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại.' };
  }

  async setPassword(user: IUser, setPasswordDto: SetPasswordDto) {
    const { newPassword } = setPasswordDto;

    const userInDb = await this.usersService.findOneByUserEmail(user.email);
    if (!userInDb) throw new BadRequestException('Không tìm thấy người dùng');

    if (userInDb.password) {
      throw new BadRequestException(
        'Tài khoản đã có mật khẩu. Vui lòng sử dụng chức năng đổi mật khẩu.',
      );
    }

    const newPasswordHash = await this.hashPassword(newPassword);
    await this.usersService.updatePassword(userInDb._id.toString(), newPasswordHash);
    await this.sessionsService.deleteAllUserSessions(userInDb._id.toString());

    return { message: 'Tạo mật khẩu thành công. Vui lòng đăng nhập lại.' };
  }

  async forgotPassword(forgotPasswordDto: ForgotPasswordDto) {
    const { email } = forgotPasswordDto;
    const user = await this.usersService.findUserByEmail(email);

    if (!user) {
      return { message: 'Nếu email tồn tại, bạn sẽ nhận được hướng dẫn đặt lại mật khẩu.' };
    }

    const token = randomUUID();
    // Only the newest link per email stays valid: swap in the new token and drop the previous one.
    const previousToken = await this.redisClient.set(
      `reset_password_latest:${email}`,
      token,
      'PX',
      RESET_PASSWORD_TTL_MS,
      'GET',
    );
    const pipeline = this.redisClient
      .pipeline()
      .set(`reset_password:${token}`, email, 'PX', RESET_PASSWORD_TTL_MS);
    if (previousToken) pipeline.del(`reset_password:${previousToken}`);
    await pipeline.exec();

    const query = new URLSearchParams({ token, email });
    const url = `${this.configService.get<string>('FE_URL')}/reset-password?${query}`;

    // Not awaited: waiting on SMTP made known emails answer seconds slower than unknown ones.
    // shortcut: no retry if the process dies mid-send, move to a BullMQ job if delivery must be guaranteed.
    void this.mailerService
      .sendMail({
        to: email,
        subject: 'Reset Password Request',
        template: 'forgot-password',
        context: {
          name: user.name,
          url,
          currentYear: new Date().getFullYear(),
        },
      })
      .catch(err => this.logger.error('Failed to send reset-password email', err));

    return { message: 'Nếu email tồn tại, bạn sẽ nhận được hướng dẫn đặt lại mật khẩu.' };
  }

  async resetPassword(resetPasswordDto: ResetPasswordDto) {
    const { token, email, newPassword } = resetPasswordDto;

    // GETDEL consumes the token atomically, so two parallel resets cannot both succeed.
    const emailStored = await this.redisClient.getdel(`reset_password:${token}`);
    if (!emailStored || emailStored !== email) {
      throw new BadRequestException('Token không hợp lệ hoặc đã hết hạn');
    }

    const user = await this.usersService.findUserByEmail(email);
    if (!user) throw new BadRequestException('Không tìm thấy người dùng');

    const newPasswordHash = await this.hashPassword(newPassword);
    await this.usersService.updatePassword(user._id.toString(), newPasswordHash);
    await this.sessionsService.deleteAllUserSessions(user._id.toString());
    // Anyone can lock an email's login with wrong passwords; proving ownership of the email ends it.
    await this.redisClient.del(`login:fail:${email.toLowerCase()}`);

    return { message: 'Đặt lại mật khẩu thành công' };
  }
}
