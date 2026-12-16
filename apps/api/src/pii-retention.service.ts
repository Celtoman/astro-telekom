import { archiveBeforeDelete, archiveHouseChecks, LEAD_DAYS, leadCutoff, retentionBatch, retentionBoundary } from './lead-retention';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './prisma.service';

const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 5_000;
const MAX_RETENTION_DAYS = 3_650;

function positiveInteger(value: string | undefined, maximum: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : null;
}

@Injectable()
export class PiiRetentionService {
  constructor(private readonly prisma: PrismaService) {}

  async purge(now = new Date()) {
    const retentionDays = positiveInteger(process.env.PII_RETENTION_DAYS, MAX_RETENTION_DAYS);
    if (retentionDays !== LEAD_DAYS) {
      throw new ServiceUnavailableException('PII retention policy is not configured');
    }
    const batchSize = positiveInteger(process.env.PII_RETENTION_BATCH_SIZE, MAX_BATCH_SIZE) ?? DEFAULT_BATCH_SIZE;
    const cutoffDate = leadCutoff(now);

    return this.prisma.$transaction(async (tx) => {
      const candidates = await retentionBatch(tx, now, batchSize);
      const ids = candidates.map((lead) => lead.id);

      await archiveBeforeDelete(tx, ids, now);
      const detachedDuplicates = ids.length
        ? await tx.lead.updateMany({
          where: { duplicateOfId: { in: ids }, id: { notIn: ids } },
          data: { duplicateOfId: null, duplicateReason: null },
        })
        : { count: 0 };
      const accessTokens = await tx.leadAccessToken.deleteMany({ where: { expiresAt: { lt: now } } });
      const leads = ids.length
        ? await tx.lead.deleteMany({ where: { id: { in: ids } } })
        : { count: 0 };
      if (leads.count !== ids.length) throw new Error('Retention batch changed during archival');
      await retentionBoundary(tx, now);
      await archiveHouseChecks(tx, cutoffDate);
      const addressChecks = await tx.addressCheck.deleteMany({
        where: { createdAt: { lte: cutoffDate }, leads: { none: {} } },
      });

      return {
        cutoff: cutoffDate.toISOString(),
        retentionDays,
        batchSize,
        complete: candidates.length < batchSize,
        detachedDuplicates: detachedDuplicates.count,
        deleted: {
          leads: leads.count,
          addressChecks: addressChecks.count,
          accessTokens: accessTokens.count,
        },
      };
    }, { isolationLevel: 'Serializable', timeout: 60_000 });
  }
}
