import {
  BadRequestException, ConflictException, Injectable, NotFoundException, PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RobotsSettings } from '../generated';
import { PrismaService } from './prisma.service';
import { defaultRobotsRules, prepareRobots, ROBOTS_LIMIT, validateRobotsFile } from './robots-policy';
import { RobotsPublicationService, robotsDigest, type RobotsTarget, type ServedRobots } from './robots-publication.service';
import type { PreviewRobotsDto, PublishRobotsDto, SaveRobotsDto } from './robots.dto';
import { normalizeSitemapOrigin } from './sitemap-policy';

const stale = () => new ConflictException('Данные изменились. Загрузите свежий черновик.');
const clearPending = { pendingId: null, pendingOrigin: null, pendingBase: null, pendingFile: null };

function inspect(text: string, origin: string) {
  const result = prepareRobots(text, origin);
  return { ...result, digest: robotsDigest(result.file) };
}

@Injectable()
export class RobotsSettingsService {
  constructor(private readonly db: PrismaService, private readonly web: RobotsPublicationService) {}

  private async target(siteId: string): Promise<RobotsTarget> {
    const site = await this.db.site.findUnique({ where: { id: siteId }, select: { id:true, domain:true, slug:true } });
    if (!site || site.slug !== (process.env.PUBLIC_SITE_SLUG?.trim() || 'domru-site')) {
      throw new NotFoundException('Сайт не найден.');
    }
    return { siteId, origin: normalizeSitemapOrigin(process.env.PUBLIC_SITE_URL || site.domain || '') };
  }

  private find(siteId: string) {
    return this.db.robotsSettings.findUnique({ where: { siteId } });
  }

  async preview(siteId: string, input: PreviewRobotsDto) {
    const { origin } = await this.target(siteId);
    if (input.text.length > 2 * ROBOTS_LIMIT) throw new PayloadTooLargeException('Слишком большой объём текста.');
    if (/[\uD800-\uDFFF]/u.test(input.text)) {
      throw new BadRequestException('Неверная кодировка текста.');
    }
    return inspect(input.text, origin);
  }

  async save(siteId: string, input: SaveRobotsDto) {
    const result = await this.preview(siteId, input);
    if (result.bytes > ROBOTS_LIMIT) throw new PayloadTooLargeException('Размер robots.txt превышает 500 000 байт.');
    const revision = input.expectedDraftRevision;
    const data = { draftText: result.text, draftRevision: revision + 1 };
    if (!revision) {
      try {
        await this.db.robotsSettings.create({ data: { siteId, ...data } });
      } catch (error) {
        if ((error as {code?:string}).code === 'P2002') throw stale();
        throw error;
      }
    } else {
      const updated = await this.db.robotsSettings.updateMany({
        where: { siteId, draftRevision: revision, pendingId: null }, data,
      });
      if (!updated.count) throw stale();
    }
    const resultState = await this.workspace(siteId);
    if (resultState.draft.revision !== data.draftRevision) throw stale();
    resultState.preview.sitemapRemoved = result.sitemapRemoved;
    return resultState;
  }

  // The pending row is the durable instruction. Never hold a PostgreSQL lock during HTTP.
  private async complete(target: RobotsTarget, row: RobotsSettings, current: ServedRobots) {
    const { pendingId, pendingFile, pendingOrigin, pendingBase } = row;
    if (!pendingId || !pendingFile || !pendingBase || pendingOrigin !== target.origin
        || validateRobotsFile(pendingFile, target.origin).errors.length) throw stale();
    let actual = current;
    if (current.file !== pendingFile || current.fallback) {
      if (current.digest !== pendingBase) throw stale();
      actual = await this.web.write(target, pendingFile, pendingBase, pendingId);
    }
    if (actual.file !== pendingFile || actual.fallback || actual.digest !== robotsDigest(pendingFile)) throw stale();
    const confirmed = await this.db.robotsSettings.updateMany({
      where: { siteId: target.siteId, pendingId, draftRevision: row.draftRevision },
      data: { ...clearPending, publishedOrigin: target.origin, publishedDigest: actual.digest,
        publishedFile: actual.file, lastOperationId: pendingId },
    });
    if (!confirmed.count && (await this.find(target.siteId))?.lastOperationId !== pendingId) throw stale();
    return actual;
  }

  async workspace(siteId: string) {
    const target = await this.target(siteId);
    const { origin } = target;
    let row = await this.find(siteId);
    let actual: ServedRobots | null = null;
    let problem: string | null = null;
    try {
      actual = await this.web.read(target);
      if (row?.pendingId) {
        actual = await this.complete(target, row, actual);
        row = await this.find(siteId);
      } else if (row?.publishedOrigin === origin && row.publishedDigest !== actual.digest) {
        // Only a missing override and a verified static fallback may be repaired.
        const backup = row.publishedFile;
        if (!actual.fallback || !backup || robotsDigest(backup) !== row.publishedDigest
          || validateRobotsFile(backup, origin).errors.length) throw stale();
        actual = await this.web.write(target, backup, actual.digest, randomUUID());
      }
    } catch (error) {
      actual = null;
      problem = error instanceof ConflictException
        ? 'Содержимое или домен витрины не совпадает с ожидаемым. Публикация остановлена.'
        : 'Не удалось проверить robots.txt на витрине. Публикация временно недоступна.';
    }
    const text = row?.draftText ?? (actual ? prepareRobots(actual.file, origin).text : defaultRobotsRules());
    return {
      origin, testMode: actual?.testMode ?? false, pending: Boolean(row?.pendingId), problem,
      published: actual ? { file: actual.file, digest: actual.digest } : null,
      draft: { text, revision: row?.draftRevision ?? 0 }, preview: inspect(text, origin),
    };
  }

  async publish(siteId: string, input: PublishRobotsDto) {
    const target = await this.target(siteId);
    const row = await this.find(siteId);
    if (!row || row.draftRevision !== input.expectedDraftRevision) throw stale();
    const preview = inspect(row.draftText, target.origin);
    if (preview.errors.length) throw new BadRequestException('Исправьте ошибки в robots.txt.');
    if (preview.digest !== input.previewDigest) throw stale();
    if (row.pendingId) {
      if (row.pendingId !== input.operationId || row.pendingBase !== input.expectedPublishedDigest) throw stale();
      return this.workspace(siteId);
    }
    if (row.lastOperationId === input.operationId) {
      if (row.publishedDigest !== preview.digest) throw stale();
      return this.workspace(siteId);
    }
    const current = await this.web.read(target).catch(error => {
      if (error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException('Не удалось проверить файл перед публикацией.');
    });
    if (current.digest !== input.expectedPublishedDigest || current.digest === preview.digest
        || (row.publishedOrigin === target.origin && row.publishedDigest !== current.digest)) throw stale();
    const pending = { pendingId: input.operationId, pendingOrigin: target.origin,
      pendingBase: current.digest, pendingFile: preview.file };
    const locked = await this.db.robotsSettings.updateMany({
      where: { siteId, draftRevision: row.draftRevision, pendingId: null, publishedDigest: row.publishedDigest },
      data: pending,
    });
    if (!locked.count) throw stale();
    // A lost response is ambiguous. Re-read before any idempotent retry.
    return this.workspace(siteId);
  }
}
