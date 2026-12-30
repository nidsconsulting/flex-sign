import { Body, Controller, Get, Headers, Inject, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { OtpRequestThrottle, OtpVerifyThrottle } from '../common/throttling/throttling';
import { SkipIdempotency } from '../common/decorators/skip-idempotency.decorator';
import { PublicSigningService, SIGNING_ACCESS_HEADER } from './public-signing.service';

class ExchangeDto {
  @IsString()
  token!: string;
}

class OtpVerifyDto {
  @IsString()
  otp!: string;
}

class FieldDto {
  value!: unknown;
}

class CompleteDto {
  @IsString()
  consent_text!: string;

  @IsString()
  consent_version!: string;
}

class DeclineDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

@ApiTags('public')
@Controller('public/sessions')
export class PublicSigningController {
  constructor(
    @Inject(PublicSigningService) private readonly publicSigning: PublicSigningService,
  ) {}

  @Post()
  exchange(@Body() body: ExchangeDto) {
    return this.publicSigning.exchangeToken(body.token);
  }

  @Post(':id/otp/request')
  @OtpRequestThrottle()
  otpRequest(@Param('id') id: string) {
    return this.publicSigning.requestOtp(id);
  }

  // SkipIdempotency : la réponse contient le secret d'accès (ne pas la stocker).
  @Post(':id/otp/verify')
  @OtpVerifyThrottle()
  @SkipIdempotency()
  otpVerify(@Param('id') id: string, @Body() body: OtpVerifyDto) {
    return this.publicSigning.verifyOtp(id, body.otp);
  }

  @Get(':id/request')
  requestView(@Param('id') id: string, @Headers(SIGNING_ACCESS_HEADER) access?: string) {
    return this.publicSigning.getRequestView(id, access);
  }

  @Post(':id/fields/:fieldId')
  submitField(
    @Param('id') id: string,
    @Param('fieldId') fieldId: string,
    @Body() body: FieldDto,
    @Headers(SIGNING_ACCESS_HEADER) access?: string,
  ) {
    return this.publicSigning.submitField(id, fieldId, body.value, access);
  }

  @Post(':id/complete')
  complete(
    @Param('id') id: string,
    @Body() body: CompleteDto,
    @Headers(SIGNING_ACCESS_HEADER) access?: string,
  ) {
    return this.publicSigning.complete(
      id,
      { text: body.consent_text, version: body.consent_version },
      access,
    );
  }

  @Post(':id/decline')
  decline(
    @Param('id') id: string,
    @Body() body: DeclineDto,
    @Headers(SIGNING_ACCESS_HEADER) access?: string,
  ) {
    return this.publicSigning.decline(id, body.reason, access);
  }
}
