import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException,
  Param, Patch, Req, UseGuards,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '../generated';
import { AdminTokenGuard } from './admin-token.guard';
import { ContentValidationError } from './content-validation-error';
import { PrismaService } from './prisma.service';
import { PublicationWorkflowService } from './publication-workflow.service';
import { parseSchemaSettings, readSchemaSettings, SchemaSettingsError } from './site-schema-settings';

function parseUpdate(input: unknown) {
  const body = input as { expectedWorkingRevision?: unknown; schema?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => key !== 'expectedWorkingRevision' && key !== 'schema') ||
      typeof body.expectedWorkingRevision !== 'number' || !Number.isSafeInteger(body.expectedWorkingRevision) ||
      body.expectedWorkingRevision < 0) {
    throw new BadRequestException('Передайте настройки микроразметки и рабочую версию сайта.');
  }
  try {
    return { schema: parseSchemaSettings(body.schema), expectedWorkingRevision: body.expectedWorkingRevision };
  } catch (error) {
    if (error instanceof SchemaSettingsError) throw new ContentValidationError(error.field, 'SCHEMA_INVALID', error.message);
    throw error;
  }
}

@Controller('admin/sites/:siteId/schema')
@UseGuards(AdminTokenGuard)
export class AdminSiteSchemaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publication: PublicationWorkflowService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async get(@Param('siteId') siteId: string) {
    const site = await this.prisma.site.findUnique({
      where: { id: siteId },
      select: { settings: true, workingRevision: true },
    });
    if (!site) throw new NotFoundException('Сайт не найден.');
    return { schema: readSchemaSettings(site.settings), workingRevision: site.workingRevision };
  }

  @Patch()
  @Header('Cache-Control', 'private, no-store')
  async update(@Param('siteId') siteId: string, @Body() input: unknown, @Req() request: { user?: { id: string } }) {
    const { schema, expectedWorkingRevision } = parseUpdate(input);
    const conflict = 'Рабочая версия сайта изменилась. Загрузите сохранённую версию и повторите правки.';
    return this.prisma.$transaction(async tx => {
      const current = await tx.site.findUnique({ where: { id: siteId } });
      if (!current) throw new NotFoundException('Сайт не найден.');
      if (current.workingRevision !== expectedWorkingRevision) throw new ConflictException(conflict);
      const previous = current.settings as Prisma.JsonObject | null;
      if (isDeepStrictEqual(previous?.schema, schema)) return { schema, workingRevision: current.workingRevision };
      const settings = { ...previous, schema };
      const updated = await tx.site.updateMany({
        where: { id: siteId, workingRevision: expectedWorkingRevision },
        data: { settings },
      });
      if (updated.count !== 1) throw new ConflictException(conflict);
      const revision = await this.publication.recordWorkingRevision(tx, {
        siteId, entityType: 'SITE', entityId: siteId, action: 'UPDATE',
        actorId: request.user?.id, source: 'admin',
        previousSnapshot: current,
        snapshot: { ...current, settings },
        changedFields: ['settings.schema'],
      });
      return { schema, workingRevision: revision.siteRevision };
    });
  }
}
