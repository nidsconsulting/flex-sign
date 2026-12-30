import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { FieldType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface TemplateFieldInput {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  type: FieldType;
  required?: boolean;
  role_key: string;
  label_i18n_key?: string;
}

@Injectable()
export class TemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  create(organizationId: string, name: string) {
    return this.prisma.withOrganization(organizationId, (tx) =>
      tx.template.create({
        data: { organizationId, name },
      }),
    );
  }

  list(organizationId: string) {
    return this.prisma.withOrganization(organizationId, (tx) =>
      tx.template.findMany({
        where: { organizationId, archivedAt: null },
        orderBy: { updatedAt: 'desc' },
      }),
    );
  }

  async get(organizationId: string, id: string) {
    const template = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.template.findFirst({
        where: { id, organizationId },
        include: { versions: { include: { fields: true }, orderBy: { version: 'desc' } } },
      }),
    );
    if (!template) {
      throw new NotFoundException({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'Template not found',
      });
    }
    return template;
  }

  async publishVersion(
    organizationId: string,
    templateId: string,
    documentId: string,
    fields: TemplateFieldInput[] = [],
  ) {
    // Un champ doit tenir entièrement dans sa page (tolérance d'arrondi).
    const EPS = 1e-6;
    const outside = fields.findIndex(
      (f) => f.x + f.width > 1 + EPS || f.y + f.height > 1 + EPS,
    );
    if (outside >= 0) {
      throw new BadRequestException({
        code: 'FIELD_OUT_OF_PAGE',
        message: `Field ${outside} extends beyond the page`,
      });
    }
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const template = await tx.template.findFirst({
        where: { id: templateId, organizationId },
      });
      if (!template) {
        throw new NotFoundException({
          code: 'TEMPLATE_NOT_FOUND',
          message: 'Template not found',
        });
      }
      // La clé étrangère ne passe pas par la RLS : vérifier que le document
      // appartient bien à l'organisation.
      const document = await tx.document.findFirst({
        where: { id: documentId, organizationId },
        select: { id: true },
      });
      if (!document) {
        throw new NotFoundException({
          code: 'DOCUMENT_NOT_FOUND',
          message: 'Document not found',
        });
      }
      const version = template.currentVersion + 1;
      const tv = await tx.templateVersion.create({
        data: {
          organizationId,
          templateId,
          version,
          documentId,
          publishedAt: new Date(),
          fields: {
            create: fields.map((f) => ({
              organizationId,
              page: f.page,
              x: f.x,
              y: f.y,
              width: f.width,
              height: f.height,
              rotation: f.rotation ?? 0,
              type: f.type,
              required: f.required ?? true,
              roleKey: f.role_key,
              labelI18nKey: f.label_i18n_key,
            })),
          },
        },
        include: { fields: true },
      });
      await tx.template.update({
        where: { id: templateId },
        data: { currentVersion: version },
      });
      return tv;
    });
  }

  async getVersion(organizationId: string, templateId: string, version: number) {
    const tv = await this.prisma.withOrganization(organizationId, async (tx) => {
      const template = await tx.template.findFirst({
        where: { id: templateId, organizationId },
      });
      if (!template) return null;
      return tx.templateVersion.findUnique({
        where: { templateId_version: { templateId, version } },
        include: { fields: true },
      });
    });
    if (!tv) {
      throw new NotFoundException({
        code: 'TEMPLATE_VERSION_NOT_FOUND',
        message: 'Template version not found',
      });
    }
    return tv;
  }
}
