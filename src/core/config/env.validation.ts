import { plainToInstance } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  validateSync,
} from 'class-validator';

enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
  Provision = 'provision',
}

class EnvironmentVariables {
  @IsEnum(Environment)
  NODE_ENV: Environment;

  @IsNotEmpty()
  @IsString()
  DATABASE_URL: string;

  @IsNotEmpty()
  @IsString()
  JWT_SECRET: string;

  @IsNotEmpty()
  @IsString()
  JWT_REFRESH_SECRET: string;

  @IsString()
  JWT_EXPIRATION: string = '1h';

  @IsString()
  JWT_REFRESH_EXPIRATION: string = '7d';

  @IsNotEmpty()
  @IsString()
  REDIS_HOST: string;
  @IsNumber()
  REDIS_PORT: number = 6379;

  @IsOptional()
  @IsString()
  QUEUE_REDIS_HOST: string = 'localhost';
  @IsOptional()
  @IsNumber()
  QUEUE_REDIS_PORT: number = 6379;

  @IsOptional()
  @IsString()
  SMTP_HOST?: string;

  @IsOptional()
  @IsNumber()
  SMTP_PORT?: number;

  @IsOptional()
  @IsString()
  SMTP_USER?: string;

  @IsOptional()
  @IsString()
  SMTP_PASSWORD?: string;

  @IsOptional()
  @IsString()
  SMTP_FROM?: string;
}

export function validate(config: Record<string, unknown>) {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const invalidFields = errors.map((error) => error.property).join(', ');
    throw new Error(`Invalid environment configuration: ${invalidFields}`);
  }
  const { JWT_SECRET, JWT_REFRESH_SECRET, NODE_ENV } = validatedConfig;
  const knownDefaults = new Set([
    'fallback_secret',
    'fallback_refresh_secret',
    'super-secret-key',
    'refresh-secret-key',
    'super_secret_jwt_key_replace_in_production',
    'super_secret_refresh_jwt_key_replace_in_production',
  ]);
  const tokenSecrets = [JWT_SECRET, JWT_REFRESH_SECRET];
  if (
    tokenSecrets.some(
      (secret) => knownDefaults.has(secret.trim()) || !secret.trim(),
    )
  ) {
    throw new Error('Configure private JWT signing secrets.');
  }
  if (
    NODE_ENV === Environment.Production &&
    (JWT_SECRET === JWT_REFRESH_SECRET ||
      tokenSecrets.some((secret) => secret.trim().length < 32))
  ) {
    throw new Error(
      'Production requires distinct JWT signing secrets of at least 32 characters.',
    );
  }

  return validatedConfig;
}
