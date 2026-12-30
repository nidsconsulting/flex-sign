import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, MinLength } from 'class-validator';
import { Request, Response } from 'express';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import {
  AllowMfaEnrollment,
  AllowMfaPending,
} from '../common/decorators/mfa-policy.decorator';
import { SkipIdempotency } from '../common/decorators/skip-idempotency.decorator';
import { SessionAuthGuard } from '../common/guards/session-auth.guard';
import { SignupEnabledGuard } from '../common/guards/signup-enabled.guard';
import { AuthThrottle } from '../common/throttling/throttling';
import { IdentityService } from './identity.service';
import { isSignupEnabled } from '@gopaas-sign/server-runtime';

class RegisterDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(12)
  password!: string;

  @IsOptional()
  @IsString()
  preferred_locale?: string;

  @IsOptional()
  @IsString()
  organization_name?: string;
}

class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;
}

class ForgotDto {
  @IsEmail()
  email!: string;
}

// Pas de @MinLength : la longueur est contrôlée par le service (PASSWORD_TOO_SHORT).
class TokenPasswordDto {
  @IsString()
  token!: string;

  @IsString()
  password!: string;
}

/** L'utilisateur est toujours celui de la session (plus de `user_id` dans le corps). */
class MfaTokenDto {
  @IsString()
  token!: string;
}

@ApiTags('auth')
@Controller('auth')
export class IdentityController {
  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  @Get('options')
  options() {
    return { signup_enabled: isSignupEnabled(process.env) };
  }

  @Post('register')
  @AuthThrottle()
  @UseGuards(SignupEnabledGuard)
  async register(
    @Body() body: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const created = await this.identity.register({
      email: body.email,
      password: body.password,
      preferredLocale: body.preferred_locale,
      organizationName: body.organization_name,
    });
    const session = await this.identity.login(body.email, body.password, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    });
    res.cookie('session', session.sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      expires: session.expiresAt,
      path: '/',
    });
    return {
      user: { id: created.userId, email: created.email },
      organization_id: created.organizationId,
      expires_at: session.expiresAt,
    };
  }

  @Post('login')
  @AuthThrottle()
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.identity.login(body.email, body.password, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    });
    res.cookie('session', result.sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      expires: result.expiresAt,
      path: '/',
    });
    return {
      user: { id: result.userId, email: body.email.toLowerCase() },
      expires_at: result.expiresAt,
      mfa_required: result.mfaRequired,
    };
  }

  @Get('me')
  @UseGuards(SessionAuthGuard)
  @AllowMfaPending()
  @AllowMfaEnrollment()
  me(@OrgContext() org: OrgContextPayload) {
    return this.identity.getSessionUser(org.userId!, org.sessionId);
  }

  /** Sans guard (révoque le cookie s'il existe) ; métadonnées posées si un guard est ajouté. */
  @Post('logout')
  @AllowMfaPending()
  @AllowMfaEnrollment()
  async logout(
    @Req() req: Request & { cookies?: Record<string, string> },
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = req.cookies?.session;
    if (token) {
      await this.identity.logout(token);
    }
    res.clearCookie('session');
    return { ok: true };
  }

  @Post('forgot-password')
  @AuthThrottle()
  @HttpCode(200)
  forgot(@Body() body: ForgotDto) {
    return this.identity.forgotPassword(body.email);
  }

  @Post('reset-password')
  @AuthThrottle()
  @HttpCode(200)
  reset(@Body() body: TokenPasswordDto) {
    return this.identity.resetPassword(body.token, body.password);
  }

  /** Volontairement sans SignupEnabledGuard : les invités activent leur compte même inscription fermée. */
  @Post('activate')
  @AuthThrottle()
  @HttpCode(200)
  activate(@Body() body: TokenPasswordDto) {
    return this.identity.activateAccount(body.token, body.password);
  }

  // SkipIdempotency : la réponse contient le secret TOTP (ne pas la stocker) et
  // les vérifications de code doivent toujours s'exécuter (pas de rejeu en cache).
  @Post('mfa/setup')
  @UseGuards(SessionAuthGuard)
  @AllowMfaEnrollment()
  @SkipIdempotency()
  mfaSetup(@OrgContext() org: OrgContextPayload) {
    return this.identity.mfaSetup(org.userId!);
  }

  @Post('mfa/verify')
  @AuthThrottle()
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  @AllowMfaEnrollment()
  @SkipIdempotency()
  mfaVerify(@OrgContext() org: OrgContextPayload, @Body() body: MfaTokenDto) {
    return this.identity.mfaVerify(org.userId!, org.sessionId!, body.token);
  }

  @Post('mfa/challenge')
  @AuthThrottle()
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  @AllowMfaPending()
  @SkipIdempotency()
  mfaChallenge(@OrgContext() org: OrgContextPayload, @Body() body: MfaTokenDto) {
    return this.identity.mfaChallenge(org.userId!, org.sessionId!, body.token);
  }

  @Get('oidc/:provider/start')
  oidcStart(@Param('provider') provider: string) {
    return this.identity.oidcStart(provider);
  }

  @Get('oidc/:provider/callback')
  oidcCallback(
    @Param('provider') provider: string,
    @Query('code') code: string,
    @Query('state') state: string,
  ) {
    return this.identity.oidcCallback(provider, code, state);
  }
}
