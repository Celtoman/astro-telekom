import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated';
import { APP_VERSION } from './app-version';
import { editorialDigest } from './editorial-revisions';
import { editorialServingSource, servingMetrika } from './editorial-serving-source';
import { defaultMetrikaConfig, parseMetrikaConfig, type MetrikaConfig } from './metrika-model';
import { PrismaService } from './prisma.service';
import { validatePublicationSource } from './publication-validation';
import { RebuildQueueService } from './rebuild-queue.service';
import { SiteCatalogService } from './site-catalog.service';

type Tx = Prisma.TransactionClient;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const releaseOptions = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60_000 };
const maxRevision = 2_147_483_647;

function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > maxRevision) throw new BadRequestException('Укажите редакцию настроек.');
  return value;
}
function operationKey(id: unknown) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new BadRequestException('Укажите идентификатор операции.');
  return 'metrika:' + id;
}
function config(value: unknown) {
  try { return parseMetrikaConfig(value); }
  catch (error) { throw new BadRequestException((error as Error).message); }
}
async function working(tx: Tx, siteId: string) {
  const row = await tx.metrikaRevision.findFirst({ where: { siteId }, orderBy: { revision: 'desc' } });
  return row ? { revision: row.revision, config: config(row.config) } : { revision: 0, config: defaultMetrikaConfig() };
}
function assertRevision(expected: unknown, current: number) {
  if (revision(expected) !== current) throw new ConflictException('Сохранённая редакция изменилась. Обновите настройки.');
}
async function requireSite(tx: Tx, siteId: string) {
  const site = await tx.site.findUnique({ where: { id: siteId }, select: { id: true, slug: true } });
  if (!site) throw new NotFoundException('Сайт не найден.');
  return site;
}

@Injectable()
export class MetrikaSettingsService {
  constructor(private readonly db: PrismaService, private readonly catalog: SiteCatalogService, private readonly queue: RebuildQueueService) {}

  async workspace(siteId: string) {
    return this.db.$transaction(async tx => {
      const site = await requireSite(tx, siteId);
      const draft = await working(tx, siteId);
      const release = await tx.sitePublication.findFirst({ where: { siteId, triggerEntity: 'metrika', status: { in: ['PENDING', 'RUNNING'] } },
        orderBy: { releaseSequence: 'desc' }, select: { scopeKey: true, triggerEntityId: true, changeSetDigest: true } });
      const pending = release ? { operationId: release.scopeKey.slice('metrika:'.length), revision: Number(release.triggerEntityId), digest: release.changeSetDigest } : null;
      try {
        const published = await servingMetrika(tx, site);
        return { ...draft, published, publishedAvailable: true, pending };
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        return { ...draft, published: null, publishedAvailable: false, pending };
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async history(siteId: string, before?: number) {
    await requireSite(this.db, siteId);
    if (before !== undefined && (!Number.isInteger(before) || before < 1 || before > maxRevision)) throw new BadRequestException('Некорректная граница истории.');
    const rows = await this.db.metrikaRevision.findMany({
      where: { siteId, ...(before === undefined ? {} : { revision: { lt: before } }) }, orderBy: { revision: 'desc' }, take: 26,
      select: { revision: true, config: true, createdAt: true },
    });
    const items = rows.slice(0, 25);
    return { items, nextBefore: rows.length > 25 ? items[items.length - 1].revision : null };
  }

  save(siteId: string, expected: unknown, raw: unknown, actorId?: string) {
    const next = config(raw);
    return this.writeRevision(siteId, expected, async () => next, actorId);
  }
  restore(siteId: string, expected: unknown, from: unknown, actorId?: string) {
    const selected = revision(from);
    return this.writeRevision(siteId, expected, async tx => {
      const row = await tx.metrikaRevision.findUnique({ where: { siteId_revision: { siteId, revision: selected } } });
      if (!row) throw new NotFoundException('Редакция не найдена.');
      return config(row.config);
    }, actorId);
  }
  private writeRevision(siteId: string, expected: unknown, nextConfig: (tx: Tx) => Promise<MetrikaConfig>, actorId?: string) {
    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Site" WHERE id = ${siteId} FOR UPDATE`;
      await requireSite(tx, siteId);
      const current = await working(tx, siteId);
      assertRevision(expected, current.revision);
      const next = await nextConfig(tx);
      if (editorialDigest(next) === editorialDigest(current.config)) return current;
      const number = current.revision + 1;
      await tx.metrikaRevision.create({ data: { siteId, revision: number, config: json(next), actorId } });
      return { revision: number, config: next };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async candidate(tx: Tx, siteId: string, expected: unknown) {
    const site = await requireSite(tx, siteId);
    const draft = await working(tx, siteId);
    assertRevision(expected, draft.revision);
    const { publication, source } = await editorialServingSource(tx, site);
    const before = source.metrika ?? null;
    const after = draft.config;
    const next = { ...source, metrika: after, metrikaRevision: draft.revision, publicationBaseId: publication.id };
    const validation = validatePublicationSource(next, { appVersion: APP_VERSION, siteRevision: publication.siteRevision },
      (data, now, resolution) => this.catalog.renderSource(data, now, resolution));
    const digest = editorialDigest({ basePublicationId: publication.id, draft });
    return { next, publication, validation, digest, before, after, changed: editorialDigest(before) !== editorialDigest(after) };
  }
  async review(siteId: string, expected: unknown) {
    const checked = await this.db.$transaction(tx => this.candidate(tx, siteId, expected), releaseOptions);
    return { ready: checked.changed && !!checked.validation.catalog, before: checked.before, after: checked.after,
      digest: checked.digest, basePublicationId: checked.publication.id, report: checked.validation.report };
  }
  async publish(siteId: string, expected: unknown, digest: unknown, operationId: unknown, actorId?: string) {
    const scopeKey = operationKey(operationId);
    const number = revision(expected);
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new BadRequestException('Сначала проверьте настройки.');
    const publication = await this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Site" WHERE id = ${siteId} FOR UPDATE`;
      const previous = await tx.sitePublication.findFirst({ where: { siteId, scopeKey } });
      if (previous) {
        if (previous.changeSetDigest !== digest || previous.triggerEntityId !== String(number)) throw new ConflictException('Идентификатор уже использован для другого выпуска.');
        return previous;
      }
      const pending = await tx.sitePublication.findFirst({ where: { siteId, status: { in: ['PENDING', 'RUNNING'] } }, select: { id: true } });
      if (pending) throw new ConflictException('На сайте уже идёт публикация.');
      const checked = await this.candidate(tx, siteId, number);
      if (checked.digest !== digest) throw new ConflictException('Снимок сайта изменился. Повторите проверку.');
      if (!checked.changed || !checked.validation.catalog) throw new ConflictException('Настройки совпадают с опубликованными или проверка завершилась ошибкой.');
      const siteRevision = checked.publication.siteRevision;
      const report = checked.validation.report;
      const validation = await tx.sitePublicationValidation.create({ data: { siteId, siteRevision,
        sourceSnapshot: json(checked.next), report: json(report), appVersion: APP_VERSION, outcome: report.outcome,
        checkedUrlCount: report.checkedUrlCount, requestedById: actorId } });
      return tx.sitePublication.create({ data: { siteId, siteRevision, scopeKey, basePublicationId: checked.publication.id, changeSetDigest: digest,
        triggerEntity: 'metrika', triggerEntityId: String(number), validationId: validation.id,
        catalog: json(checked.validation.catalog), requestedById: actorId, status: 'PENDING' } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: releaseOptions.timeout });
    if (['PENDING', 'RUNNING'].includes(publication.status)) {
      // Re-read the status under a lock shared by retries of this operation.
      // NO KEY UPDATE permits the queue's FK reference from its own connection.
      await this.db.$transaction(async tx => {
        const [current] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "SitePublication" WHERE id = ${publication.id} FOR NO KEY UPDATE`;
        if (current && ['PENDING', 'RUNNING'].includes(current.status)) {
          await this.queue.enqueue({ entity: 'metrika', id: String(number), siteId, publicationId: publication.id });
        }
      }, { timeout: 60_000 });
    }
    return { publicationId: publication.id, status: publication.status };
  }
  async operation(siteId: string, id: string) {
    const publication = await this.db.sitePublication.findFirst({ where: { siteId, scopeKey: operationKey(id) },
      select: { id: true, status: true, lastError: true, publishedAt: true } });
    if (!publication) throw new NotFoundException('Операция не найдена.');
    return publication;
  }
}
