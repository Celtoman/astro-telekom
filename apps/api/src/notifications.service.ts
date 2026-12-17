import { Injectable } from '@nestjs/common';
import { LeadAccessService } from './lead-access.service';

interface LeadNotification {
  id: string;
  phone: string;
  name?: string | null;
  city: string;
  address?: string | null;
  tariff?: string | null;
  movixModel?: string;
  email?: string | null;
  addressCheck?: unknown;
}

const LEAD_NOTIFICATION_TIMEOUT_MS = 15_000;

export type LeadNotificationTransport = 'resend' | 'webhook' | 'none';
export type LeadNotificationFailureCode = 'http_error' | 'invalid_response' | 'network_error' | 'not_configured' | 'internal_error';

export interface LeadNotificationResult {
  transport: Exclude<LeadNotificationTransport, 'none'>;
  providerMessageId?: string;
}

function isRetryableNotificationStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export class LeadNotificationError extends Error {
  constructor(
    message: string,
    readonly transport: LeadNotificationTransport,
    readonly code: LeadNotificationFailureCode,
    readonly status?: number,
    readonly retryable = status === undefined ? code === 'network_error' : isRetryableNotificationStatus(status),
  ) {
    super(message);
    this.name = 'LeadNotificationError';
  }
}

@Injectable()
export class NotificationsService {
  constructor(private readonly leadAccess: LeadAccessService) {}

  async notifyLead(lead: LeadNotification & { notificationRevision: number }): Promise<LeadNotificationResult> {
    const idempotencyKey = `lead-notification-${lead.id}-revision-${lead.notificationRevision}`;
    const resendKey = process.env.RESEND_API_KEY;
    const recipient = process.env.LEADS_EMAIL;
    if (resendKey && recipient) {
      const response = await this.send('https://api.resend.com/emails', 'resend', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${resendKey}`,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          from: process.env.LEADS_EMAIL_FROM || 'leads@example.com',
          to: [recipient],
          subject: `Новая заявка ${lead.phone}`,
          text: [
            `Телефон: ${lead.phone}`,
            `Имя: ${lead.name || 'не указано'}`,
            `Город страницы: ${lead.city}`,
            `Адрес подключения: ${lead.address || 'не указан'}`,
            `Тариф: ${lead.tariff || 'не выбран'}`,
            ...(lead.movixModel ? [`Модель приставки: ${lead.movixModel}`] : []),
            `ID заявки: ${lead.id}`,
          ].join('\n'),
        }),
      });
      if (!response.ok) {
        throw new LeadNotificationError(
          `Lead notification via Resend responded ${response.status}`,
          'resend',
          'http_error',
          response.status,
        );
      }
      const raw = await this.readText(response, 'resend');
      let payload: unknown;
      try {
        payload = raw ? JSON.parse(raw) : null;
      } catch {
        throw new LeadNotificationError(
          'Lead notification via Resend returned an invalid response',
          'resend',
          'invalid_response',
        );
      }
      if (
        !payload
        || typeof payload !== 'object'
        || Array.isArray(payload)
        || typeof (payload as Record<string, unknown>).id !== 'string'
        || !(payload as Record<string, string>).id.trim()
      ) {
        throw new LeadNotificationError(
          'Lead notification via Resend returned an invalid response',
          'resend',
          'invalid_response',
        );
      }
      return { transport: 'resend', providerMessageId: (payload as Record<string, string>).id.trim() };
    }

    const webhookUrl = process.env.LEADS_EMAIL_WEBHOOK_URL;
    if (!webhookUrl) {
      throw new LeadNotificationError(
        'Lead notification transport is not configured',
        'none',
        'not_configured',
        undefined,
        false,
      );
    }

    const response = await this.send(webhookUrl, 'webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify({
        subject: `Новая заявка ${lead.phone}`,
        recipient,
        lead,
      }),
    });
    if (!response.ok) {
      throw new LeadNotificationError(
        `Lead notification webhook responded ${response.status}`,
        'webhook',
        'http_error',
        response.status,
      );
    }
    return { transport: 'webhook' };
  }

  private async send(url: string, transport: Exclude<LeadNotificationTransport, 'none'>, init: RequestInit) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(LEAD_NOTIFICATION_TIMEOUT_MS) });
    } catch (error) {
      if (error instanceof LeadNotificationError) throw error;
      throw new LeadNotificationError(
        `Lead notification via ${transport} failed before receiving a response`,
        transport,
        'network_error',
        undefined,
        true,
      );
    }
  }

  private async readText(response: Response, transport: Exclude<LeadNotificationTransport, 'none'>) {
    try {
      return await response.text();
    } catch {
      throw new LeadNotificationError(
        `Lead notification via ${transport} failed while reading the response`,
        transport,
        'network_error',
        undefined,
        true,
      );
    }
  }

  async notifyBotIncident(incidentId: string,direction='telegram',restored=false,minutes=0,reason?:string) {
    const recipient = process.env.LEADS_EMAIL;
    const token = process.env.RESEND_API_KEY;
    const webhook = process.env.LEADS_EMAIL_WEBHOOK_URL;
    if (!recipient || (!token && !webhook)) throw new Error('Technical mail is not configured');
    const telegram=direction.startsWith('telegram');
    const service=telegram?'Telegram':'Тарифник';
    const url=new URL('/integrations/'+(telegram?'telegram':'tarifnik'),process.env.ADMIN_URL||'http://localhost:3001');
    const labels:Record<string,string>={'telegram-card':'Очередь карточек','telegram-process':'Получение команд',
      telegram:'Отправка уведомлений',delivery:'Передача заявок',coverage:'Проверка адреса',tarifnik:'Связь с Тарифником'};
    const reasons:Record<string,string>={token:'Проверьте токен.',config:'Проверьте ключ и кампанию.',
      stopped:'Исчерпан лимит перезапусков.',owner:'После разблокировки отправьте /start.',
      exhausted:'Исчерпаны попытки доставки карточки.',partial:'Несколько сообщений не доставлены.'};
    const message = {
      subject: service+' · '+(restored?'Работа восстановлена':'Требуется проверка')+' · Дом.ру',
      text: [labels[direction]||service,restored?'Работа восстановлена.':'Сбой.',
        'Длительность, мин · '+minutes,restored?'':reasons[reason??''],url.href].filter(Boolean).join('\n'),
    };
    const response = await this.send(token ? 'https://api.resend.com/emails' : webhook!,
      token ? 'resend' : 'webhook', {
        method: 'POST',redirect:'error',
        headers: { 'content-type': 'application/json', 'idempotency-key':'telegram-incident-'+incidentId,
          ...(token ? {authorization:'Bearer '+token} : {}) },
        body: JSON.stringify(token ? {...message,from:process.env.LEADS_EMAIL_FROM||'leads@example.com',to:[recipient]}
          : {...message,to:recipient}),
      });
    if(!response.ok) throw new Error('Technical mail unavailable');
  }

  async notifyDeliveryFallback(lead: LeadNotification) {
    const recipient = process.env.LEADS_EMAIL;
    if (!recipient) {
      throw new Error(`LEADS_EMAIL is not configured; email fallback cannot be sent for lead ${lead.id}`);
    }
    const { token } = await this.leadAccess.issue(lead.id);
    const base = (process.env.ADMIN_URL || 'http://localhost:3001').replace(/\/$/, '');
    const link = `${base}/lead-access/?lead=${encodeURIComponent(lead.id)}#token=${encodeURIComponent(token)}`;
    const text = [
      'Автоматическая передача заявки в кол-центр не удалась после трех попыток.',
      `Телефон: ${lead.phone}`,
      `Имя: ${lead.name || 'не указано'}`,
      `Город страницы: ${lead.city}`,
      `Адрес подключения: ${lead.address || 'не указан'}`,
      `Тариф: ${lead.tariff || 'не выбран'}`,
      `Заявка: ${link}`,
      'Ссылка действует 24 часа.',
    ].join('\n');
    const resendKey = process.env.RESEND_API_KEY;
    if (resendKey) {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${resendKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          from: process.env.LEADS_EMAIL_FROM || 'leads@example.com',
          to: [recipient],
          subject: `Требует ручной передачи: ${lead.phone}`,
          text,
        }),
      });
      if (!response.ok) throw new Error(`Email fallback responded ${response.status}`);
      return;
    }
    const webhookUrl = process.env.LEADS_EMAIL_WEBHOOK_URL;
    if (webhookUrl) {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subject: `Требует ручной передачи: ${lead.phone}`, recipient, lead, text }),
      });
      if (!response.ok) throw new Error(`Email fallback webhook responded ${response.status}`);
      return;
    }
    throw new Error(`No email fallback transport is configured for lead ${lead.id}`);
  }
}
