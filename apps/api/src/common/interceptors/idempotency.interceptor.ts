import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { Observable, from, of, switchMap, tap } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service';
import { OrgContextPayload } from '../decorators/org-context.decorator';
import {
  IDEMPOTENCY_OMIT_KEY,
  SKIP_IDEMPOTENCY_KEY,
} from '../decorators/skip-idempotency.decorator';

/** Copie de la réponse sans les champs secrets déclarés par @IdempotencyOmit. */
function withoutFields(body: unknown, fields: string[] | undefined): unknown {
  if (!fields?.length || !body || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }
  const copy = { ...(body as Record<string, unknown>) };
  for (const f of fields) delete copy[f];
  return copy;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (
      this.reflector.getAllAndOverride<boolean>(SKIP_IDEMPOTENCY_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return next.handle();
    }
    const http = context.switchToHttp();
    const request = http.getRequest<{
      method: string;
      headers: Record<string, string | string[] | undefined>;
      org?: OrgContextPayload;
      body?: unknown;
    }>();
    const response = http.getResponse<{ statusCode: number }>();

    const method = request.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH'].includes(method)) {
      return next.handle();
    }

    const rawKey = request.headers['idempotency-key'];
    const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
    const organizationId = request.org?.organizationId;
    if (!key || !organizationId) {
      return next.handle();
    }

    // `idempotency_record` est sous FORCE RLS : lecture et écriture dans le
    // contexte de l'organisation authentifiée.
    return from(
      this.prisma.withOrganization(organizationId, (tx) =>
        tx.idempotencyRecord.findUnique({
          where: {
            organizationId_key: { organizationId, key },
          },
        }),
      ),
    ).pipe(
      switchMap((existing) => {
        if (existing?.responseBody != null) {
          response.statusCode = existing.statusCode;
          return of(existing.responseBody);
        }
        const omit = this.reflector.getAllAndOverride<string[] | undefined>(
          IDEMPOTENCY_OMIT_KEY,
          [context.getHandler(), context.getClass()],
        );
        return next.handle().pipe(
          tap(async (raw) => {
            const body = withoutFields(raw, omit);
            const responseHash = createHash('sha256')
              .update(JSON.stringify(body ?? null))
              .digest('hex');
            await this.prisma.withOrganization(organizationId, (tx) =>
              tx.idempotencyRecord.upsert({
                where: {
                  organizationId_key: { organizationId, key },
                },
                create: {
                  organizationId,
                  key,
                  responseHash,
                  responseBody: body as object,
                  statusCode: response.statusCode || 200,
                },
                update: {
                  responseHash,
                  responseBody: body as object,
                  statusCode: response.statusCode || 200,
                },
              }),
            );
          }),
        );
      }),
    );
  }
}
