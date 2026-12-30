import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { assertProductionEnv, ProductionConfigError } from '@gopaas-sign/server-runtime';
import { configureApp } from './bootstrap/configure-app';

async function bootstrap() {
  try {
    assertProductionEnv(process.env, 'api');
  } catch (err) {
    if (err instanceof ProductionConfigError) {
      // eslint-disable-next-line no-console
      console.error(err.problems.join('\n'));
      process.exit(1);
    }
    throw err;
  }

  const app = await NestFactory.create(AppModule, { rawBody: true });

  configureApp(app);

  const swaggerConfig = new DocumentBuilder()
    .setTitle('GoPaaS Sign API')
    .setDescription('Signature électronique multi-tenant')
    .setVersion('1.0')
    .addBearerAuth()
    .addCookieAuth('session')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/v1/openapi', app, document, {
    jsonDocumentUrl: 'api/v1/openapi.json',
  });

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`GoPaaS Sign API listening on :${port}`);
}

bootstrap();
