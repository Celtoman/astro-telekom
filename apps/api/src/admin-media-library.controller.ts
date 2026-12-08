import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { MultipartFile } from '@fastify/multipart';
import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '../generated';
import { AdminTokenGuard } from './admin-token.guard';
import { PrismaService } from './prisma.service';
import { PublicationWorkflowService } from './publication-workflow.service';
import { EditorialMediaService } from './editorial-media.service';
import { EDITORIAL_MEDIA_MAX_BYTES, type MediaDerivatives } from './editorial-media';
import { isMediaPurpose, type LibraryImage, type LibraryPage } from './media-library-model';
import { isSiteMediaPlacement, isSiteMediaSlot, readSiteMediaPlacements } from './site-media-placements';
import { siteImageProfile } from './site-media-registry';

type Request = {
  user?: { id: string };
  file(options: {
    limits: { fileSize: number; files: number; fields: number; parts: number };
  }): Promise<MultipartFile | undefined>;
};
const librarySelect = {
  id: true,
  sha256: true,
  filename: true,
  purpose: true,
  mimeType: true,
  width: true,
  height: true,
  bytes: true,
  derivatives: true,
} as const;
type LibraryRow = Prisma.MediaAssetGetPayload<{ select: typeof librarySelect }>;

function libraryItem(siteId: string, asset: LibraryRow): LibraryImage {
  const versions = (asset.derivatives as MediaDerivatives).body;
  if (!versions?.length) throw new ConflictException('Вариант изображения не подготовлен');
  return {
    id: asset.id,
    sha256: asset.sha256,
    filename: asset.filename,
    purpose: isMediaPurpose(asset.purpose) ? asset.purpose : 'other',
    mimeType: asset.mimeType,
    width: asset.width,
    height: asset.height,
    bytes: asset.bytes,
    src: '/media/editorial/' + versions[versions.length - 1].key,
    thumbnailPath: `/admin/sites/${encodeURIComponent(siteId)}/news/media/${encodeURIComponent(asset.id)}/file?kind=body&variant=${versions[0].sha256}`,
  };
}

@Controller('admin/sites/:siteId/media-library')
@UseGuards(AdminTokenGuard)
export class AdminMediaLibraryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: EditorialMediaService,
    private readonly publication: PublicationWorkflowService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(
    @Param('siteId') siteId: string,
    @Query('q') search = '',
    @Query('purpose') purpose?: string,
    @Query('after') after?: string,
  ): Promise<LibraryPage> {
    if (
      typeof search !== 'string' ||
      search.length > 180 ||
      (purpose !== undefined && !isMediaPurpose(purpose)) ||
      (after !== undefined && (typeof after !== 'string' || !/^[\w-]{1,128}$/.test(after)))
    ) {
      throw new BadRequestException('Некорректные параметры поиска изображений');
    }
    const cursor = after
      ? await this.prisma.mediaAsset.findFirst({
          where: { id: after, siteId, ready: true },
          select: { id: true, createdAt: true },
        })
      : null;
    if (after && !cursor) throw new BadRequestException('Обновите список изображений');
    const pageSize = 24;
    const rows = await this.prisma.mediaAsset.findMany({
      where: {
        siteId,
        ready: true,
        ...(purpose && { purpose }),
        ...(search.trim() && { filename: { contains: search.trim(), mode: 'insensitive' } }),
        ...(cursor && {
          OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: pageSize + 1,
      select: librarySelect,
    });
    const items = rows.slice(0, pageSize).map((row) => libraryItem(siteId, row));
    return { items, nextCursor: rows.length > pageSize ? items[pageSize - 1].id : null };
  }

  @Post()
  async upload(@Param('siteId') siteId: string, @Query('purpose') purpose = 'site', @Req() request: Request) {
    if (!isMediaPurpose(purpose)) throw new BadRequestException('Выберите назначение изображения');
    try {
      const file = await request.file({
        limits: { fileSize: EDITORIAL_MEDIA_MAX_BYTES, files: 1, fields: 0, parts: 1 },
      });
      if (!file) throw new BadRequestException('Выберите изображение');
      const data = await file.toBuffer();
      if (file.file.truncated) throw new BadRequestException('Изображение больше 10 МБ');
      const response = await this.media.upload(siteId, data, file.mimetype, file.filename, purpose);
      return libraryItem(siteId, await this.media.get(siteId, response.id));
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && String(error.code).startsWith('FST_')) {
        throw new BadRequestException('Загрузите один JPEG, PNG или WebP до 10 МБ');
      }
      throw error;
    }
  }

  @Get('placements')
  @Header('Cache-Control', 'private, no-store')
  async placements(@Param('siteId') siteId: string) {
    const site = await this.prisma.site.findUnique({
      where: { id: siteId },
      select: { settings: true, workingRevision: true },
    });
    if (!site) throw new NotFoundException('Сайт не найден');
    return { placements: readSiteMediaPlacements(site.settings), workingRevision: site.workingRevision };
  }

  @Get(':id/original')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async original(
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Res() reply: { type(mime: string): { send(file: Buffer): unknown } },
  ) {
    const file = await this.media.original(siteId, id);
    return reply.type(file.mimeType).send(file.buffer);
  }

  @Patch('placements/:slot')
  async setPlacement(
    @Param('siteId') siteId: string,
    @Param('slot') slot: string,
    @Body() input: { value?: unknown; expectedWorkingRevision?: number },
    @Req() request: Request,
  ) {
    if (
      !isSiteMediaSlot(slot) ||
      !input ||
      !Number.isSafeInteger(input.expectedWorkingRevision) ||
      (input.expectedWorkingRevision ?? -1) < 0 ||
      (input.value !== null && !isSiteMediaPlacement(input.value))
    ) {
      throw new BadRequestException('Проверьте изображение и версию страницы');
    }
    const value = input.value;
    if (value) await this.media.prepareUse(siteId, value, 'body', siteImageProfile(slot));
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.site.findUnique({ where: { id: siteId } });
      if (!current) throw new NotFoundException('Сайт не найден');
      if (current.workingRevision !== input.expectedWorkingRevision)
        throw new ConflictException('Рабочая версия изменилась. Обновите данные перед сохранением.');
      const placements = readSiteMediaPlacements(current.settings);
      if (isDeepStrictEqual(placements[slot] ?? null, value))
        return { placements, workingRevision: current.workingRevision };
      if (value) placements[slot] = value;
      else delete placements[slot];
      const settings = {
        ...((current.settings as Prisma.JsonObject) ?? {}),
        mediaPlacements: placements,
      } as Prisma.InputJsonObject;
      const updated = await tx.site.updateMany({
        where: { id: siteId, workingRevision: input.expectedWorkingRevision },
        data: { settings },
      });
      if (updated.count !== 1)
        throw new ConflictException('Рабочая версия изменилась. Обновите данные перед сохранением.');
      const rev = await this.publication.recordWorkingRevision(tx, {
        siteId,
        entityType: 'SITE',
        entityId: siteId,
        action: 'UPDATE',
        actorId: request.user?.id,
        source: 'admin',
        previousSnapshot: current as unknown as Record<string, unknown>,
        snapshot: { ...current, settings } as unknown as Record<string, unknown>,
        changedFields: [`settings.mediaPlacements.${slot}`],
      });
      return { placements, workingRevision: rev.siteRevision };
    });
  }
}
