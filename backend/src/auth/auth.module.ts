import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './jwt.strategy';
import { getJwtSecret } from './jwt-secret';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [
    PassportModule,
    // Con useFactory el secreto se lee cuando el .env ya cargó (igual que en JwtStrategy).
    JwtModule.registerAsync({
      useFactory: () => ({ secret: getJwtSecret(), signOptions: { expiresIn: '8h' } }),
    }),
  ],
  controllers: [AuthController, UsersController],
  providers: [AuthService, JwtStrategy, UsersService],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
