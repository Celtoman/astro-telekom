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
import { AdminTokenGuard, MachineOnly } from './admin-token.guard';
import { PrismaService } from './prisma.service';
import { PublicationWorkflowService } from './publication-workflow.service';
import { EditorialMediaService } from './editorial-media.service';
import { EDITORIAL_MEDIA_MAX_BYTES, type MediaDerivatives } from './editorial-media';
import { isMediaPurpose, isStaticMediaPublication, type LibraryImage, type LibraryImageDetails, type LibraryPage } from './media-library-model';
import { isSiteMediaPlacement, isSiteMediaSlot, readSiteMediaPlacements } from './site-media-placements';
import { siteImageProfile } from './site-media-registry';
import { confirmStaticMedia, mediaLibraryPublicUrl } from './media-library-public-url';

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
  title: true,
  defaultAlt: true,
  purpose: true,
  mimeType: true,
  width: true,
  height: true,
  bytes: true,
  derivatives: true,
} as const;
type LibraryRow = Prisma.MediaAssetGetPayload<{ select: typeof librarySelect }>;
const detailsSelect = { ...librarySelect, originalFilename: true, caption: true, description: true, createdAt: true,
  metadataRevision: true, staticPublication: true, site: { select: { id: true, slug: true, domain: true } } } as const;
type DetailsRow = Prisma.MediaAssetGetPayload<{ select: typeof detailsSelect }>;

function libraryItem(siteId: string, asset: LibraryRow): LibraryImage {
  const versions = (asset.derivatives as MediaDerivatives).body;
  if (!versions?.length) throw new ConflictException('Вариант изображения не подготовлен');
  return {
    id: asset.id,
    sha256: asset.sha256,
    filename: asset.filename,
    title: asset.title || asset.filename,
    defaultAlt: asset.defaultAlt,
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
        ...(search.trim() && { AND: [{ OR: ['title', 'filename', 'caption', 'description', 'defaultAlt'].map(
          field => ({ [field]: { contains: search.trim(), mode: 'insensitive' } })
        ) }] }),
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
  async upload(@Param('siteId') siteId: string, @Query('purpose') purpose = 'site', @Req() request: Request,
    @Query('title') title?: string, @Query('defaultAlt') defaultAlt?: string) {
    return this.uploadFile(siteId, purpose, request, false, title, defaultAlt);
  }

  @Post('import-vector')
  async importVector(@Param('siteId') siteId: string, @Query('purpose') purpose = 'site', @Req() request: Request,
    @Query('title') title?: string, @Query('defaultAlt') defaultAlt?: string) {
    return this.uploadFile(siteId, purpose, request, true, title, defaultAlt);
  }

  private async uploadFile(siteId: string, purpose: string, request: Request, trustedVector: boolean, title?: string, defaultAlt?: string) {
    if (!isMediaPurpose(purpose)) throw new BadRequestException('Выберите назначение изображения');
    if ((title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > 180)) ||
        (defaultAlt !== undefined && (typeof defaultAlt !== 'string' || defaultAlt.length > 1000)) ||
        /[\u0000-\u001f\u007f]/.test((title ?? '') + (defaultAlt ?? ''))) throw new BadRequestException('Проверьте название и альтернативный текст');
    try {
      const file = await request.file({
        limits: { fileSize: EDITORIAL_MEDIA_MAX_BYTES, files: 1, fields: 0, parts: 1 },
      });
      if (!file) throw new BadRequestException('Выберите изображение');
      const data = await file.toBuffer();
      if (file.file.truncated) throw new BadRequestException('Изображение больше 10 МБ');
      const response = await this.media.upload(siteId, data, file.mimetype, file.filename, purpose, trustedVector,
        { title: title?.trim(), defaultAlt: defaultAlt?.trim() });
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

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async details(@Param('siteId') siteId: string, @Param('id') id: string): Promise<LibraryImageDetails> {
    const asset = await this.prisma.mediaAsset.findFirst({
      where: { id, siteId, ready: true },
      select: detailsSelect,
    });
    if (!asset) throw new NotFoundException('Изображение не найдено');
    return this.card(asset);
  }

  private async card(asset: DetailsRow): Promise<LibraryImageDetails> {
    const sizes = asset.derivatives as MediaDerivatives;
    const all = [...sizes.body, ...sizes.cover, ...sizes.social, ...Object.values(sizes.crops ?? {}).flat()];
    const versions = [...new Map(all.map(v => [v.sha256, v])).values()]
      .sort((a, b) => a.width - b.width || a.height - b.height || a.sha256.localeCompare(b.sha256));
    const staticPublication = isStaticMediaPublication(asset.staticPublication) ? asset.staticPublication : null;
    return {
      ...libraryItem(asset.site.id, asset), originalFilename: asset.originalFilename, createdAt: asset.createdAt.toISOString(),
      caption: asset.caption, description: asset.description, metadataRevision: asset.metadataRevision,
      variants: versions.map(({ width, height, bytes, sha256 }) => ({ width, height, bytes, sha256 })),
      staticPublication,
      publicUrl: await mediaLibraryPublicUrl(this.prisma, asset.site, asset.id, versions, staticPublication),
    };
  }

  @MachineOnly()
  @Patch(':id/static-publication')
  async registerStaticPublication(@Param('siteId') siteId: string, @Param('id') id: string, @Body() input: unknown) {
    if (!isStaticMediaPublication(input)) throw new BadRequestException('Некорректное подтверждение статического файла');
    const asset = await this.prisma.mediaAsset.findFirst({ where: { id, siteId, ready: true },
      select: { sha256: true, site: { select: { id: true, slug: true, domain: true } } } });
    if (!asset) throw new NotFoundException('Изображение не найдено');
    if (asset.sha256 !== input.originalSha256 || !await confirmStaticMedia(asset.site, input, input.artifactId))
      throw new ConflictException('Изображение не подтверждено в обслуживаемой публикации');
    await this.prisma.mediaAsset.update({ where: { id, siteId }, data: { staticPublication: { ...input } } });
    return input;
  }

  @Patch(':id')
  @Header('Cache-Control', 'private, no-store')
  async updateMetadata(@Param('siteId') siteId: string, @Param('id') id: string, @Body() input: unknown) {
    const limits = { title: 180, caption: 1000, description: 5000, defaultAlt: 1000 };
    const body = input as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(k => k !== 'expectedRevision' && !Object.hasOwn(limits, k)) ||
      typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) ||
      body.expectedRevision < 1 || body.expectedRevision >= 2147483647) {
      throw new BadRequestException('Проверьте поля и версию карточки');
    }
    const data = { title: '', caption: '', description: '', defaultAlt: '' };
    for (const key of Object.keys(limits) as Array<keyof typeof limits>) {
      const value = body[key];
      if (typeof value !== 'string' || value.length > limits[key] || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
        throw new BadRequestException('Проверьте поле карточки: ' + key);
      data[key] = value.trim();
    }
    if (!data.title) throw new BadRequestException('Укажите название изображения');
    const [updated] = await this.prisma.mediaAsset.updateManyAndReturn({
      where: { id, siteId, ready: true, metadataRevision: body.expectedRevision },
      data: { ...data, metadataRevision: { increment: 1 } },
      select: detailsSelect,
    });
    if (!updated) {
      if (!await this.prisma.mediaAsset.findFirst({ where: { id, siteId, ready: true }, select: { id: true } }))
        throw new NotFoundException('Изображение не найдено');
      throw new ConflictException('Карточка изменилась. Откройте её заново перед сохранением.');
    }
    return this.card(updated);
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
      (input.value !== null && !isSiteMediaPlacement(input.value, slot))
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
