import type { Prisma } from '../generated';

export const telegramDeliveryKey = 'telegram:delivery';
export type DeliveryBoundary = { afterNumber: number; enabledAt: number };

export function readDeliveryBoundary(value: unknown): DeliveryBoundary | null {
  const b = value as DeliveryBoundary | null;
  return b && Number.isSafeInteger(b.afterNumber) && b.afterNumber >= 0 &&
    Number.isSafeInteger(b.enabledAt) && b.enabledAt > 0 ? b : null;
}

export async function activeDelivery(tx: Prisma.TransactionClient) {
  if (process.env.TELEGRAM_CARDS_ENABLED !== 'true') return null;
  return readDeliveryBoundary((await tx.integrationState.findUnique({where:{key:telegramDeliveryKey}}))?.data);
}

export async function emailQueue(tx: Prisma.TransactionClient) {
  const rows = await tx.leadNotification.groupBy({
    by: ['status','attempts'],
    where: {lead: {site: {slug:'domru-site'}}, status: {in:['PENDING','QUEUED','RETRYING','RUNNING']}},
    _count:true,
  });
  const result = {waiting:0,retries:0,running:0};
  for (const row of rows) {
    if (row.status==='RUNNING') result.running+=row._count;
    else if (row.status==='RETRYING' || row.attempts>0) result.retries+=row._count;
    else result.waiting+=row._count;
  }
  return result;
}
