import { Strategy } from 'passport-local';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { AuthService } from '../auth.service';
import { LoginPortal } from '../utils/assert-login-portal.util';

export type LoginPortalRequest = Request & { loginPortal?: LoginPortal };

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy) {
  constructor(private authService: AuthService) {
    super({
      usernameField: 'email',
      passwordField: 'password',
      passReqToCallback: true,
    });
  }

  async validate(req: LoginPortalRequest, email: string, password: string): Promise<any> {
    // Set by AdminLocalAuthGuard; every other route is the candidate portal.
    const portal: LoginPortal = req.loginPortal === 'admin' ? 'admin' : 'candidate';
    const user = await this.authService.validateUser(email, password, portal);
    if (!user) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác');
    }
    return user;
  }
}
