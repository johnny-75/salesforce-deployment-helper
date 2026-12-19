import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AUTH_CONFIG, loadAuthConfig } from './auth.config.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { Authenticator, SessionAuthenticator } from './authenticator.js';
import { LoginService } from './login.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { PasswordResetService } from './password-reset.service.js';
import { SessionService } from './session.service.js';
import { SsoService } from './sso.service.js';

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    SessionService,
    LoginService,
    PasswordResetService,
    SsoService,
    ProjectAccessService,
    { provide: Authenticator, useClass: SessionAuthenticator },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [
    AUTH_CONFIG,
    Authenticator,
    SessionService,
    LoginService,
    SsoService,
    ProjectAccessService,
  ],
})
export class AuthModule {}
