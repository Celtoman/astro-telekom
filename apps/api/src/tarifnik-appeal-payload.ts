import type { TarifnikCoverageSnapshot } from './coverage.service';
import type { configurationSnapshot } from './tariff-configuration.service';
import { normalizePhone } from './lead-utils';

export const MAX_LEAD_QUESTION = 500;
const MAX_DESCRIPTION = 300;
const MAX_COMMENT = 800;

/** Only resolved snapshot data belongs here. Never use a public request as the subject. */
export type AppealSubject =
  | { type: 'connect_tariff'; configuration: ReturnType<typeof configurationSnapshot> }
  | { type: 'connect_open' | 'callback' | 'help' }
  | { type: 'callback_tariff'; tariffName: string; offerCity: string; connectionCity: string; otherCity: boolean }
  | { type: 'router' | 'movix'; modelKey: string; modelName: string };

interface AppealInput {
  campaign: string;
  phone: string;
  objectType: string | null;
  coverage: TarifnikCoverageSnapshot | null;
  targetProviderId: string;
  subject: AppealSubject;
  question?: string | null;
}

function describe(subject: AppealSubject): string | null {
  switch (subject.type) {
    case 'connect_tariff': {
      const { configuration } = subject;
      if (!configuration?.tariff?.name?.trim() || !Array.isArray(configuration.components)) return null;
      const parts = [`Подключение Дом.ру. Тариф «${configuration.tariff.name}».`];
      for (const component of configuration.components) {
        if (!component.title?.trim()) return null;
        if (component.kind === 'service') parts.push(`${component.title}.`);
        else if (component.kind === 'equipment' && component.methodTitle?.trim()) {
          // The current quote supports one unit per selected equipment type.
          parts.push(`${component.title} — 1 шт., ${component.methodTitle.toLocaleLowerCase('ru-RU')}.`);
        } else return null;
      }
      return parts.join(' ');
    }
    case 'connect_open': return 'Подключение Дом.ру. Нужно подобрать тариф.';
    case 'callback': return 'Консультация по подключению Дом.ру.';
    case 'help': return 'Помощь с подбором тарифа и подключением Дом.ру.';
    case 'callback_tariff': {
      if (!subject.tariffName?.trim() || !subject.offerCity?.trim() || !subject.connectionCity?.trim()) return null;
      const title = `Консультация по тарифу «${subject.tariffName}».`;
      return subject.otherCity
        ? `${title} Город предложения — ${subject.offerCity}. Город подключения — ${subject.connectionCity}. Уточнить местные условия.`
        : title;
    }
    case 'router':
    case 'movix':
      if (!subject.modelKey?.trim() || !subject.modelName?.trim()) return null;
      return subject.type === 'router'
        ? `Консультация по покупке роутера ${subject.modelName}.`
        : `Заказ ТВ-приставки ${subject.modelName}.`;
    default: return null;
  }
}

/** Builds data only. Authorisation to deliver and retry lives outside this formatter. */
export function buildAppealPayload(input: AppealInput) {
  const { coverage, objectType, targetProviderId, question } = input;
  const campaign = input.campaign.trim();
  const phone = normalizePhone(input.phone);
  if (!campaign || Array.from(campaign).length > 255) return { ok: false, reason: 'campaign' } as const;
  if (!/^79\d{9}$/.test(phone)) return { ok: false, reason: 'phone' } as const;
  if ((objectType !== 'apartment' && objectType !== 'house') || !targetProviderId
    || !coverage?.hasTargetProvider || coverage.targetProviderId !== targetProviderId
    || !Object.hasOwn(coverage.providers, targetProviderId)
    || typeof coverage.suggestion.data.house !== 'string' || !coverage.suggestion.data.house.trim()) {
    return { ok: false, reason: 'coverage' } as const;
  }
  const description = describe(input.subject);
  if (!description) return { ok: false, reason: 'missing_context' } as const;
  const prefix = question ? description + '\n' : description;
  const comment = prefix + (question ?? '');
  if (Array.from(question ?? '').length > MAX_LEAD_QUESTION || Array.from(prefix).length > MAX_DESCRIPTION
    || Array.from(comment).length > MAX_COMMENT) {
    return { ok: false, reason: 'comment_length' } as const;
  }
  return {
    ok: true, payload: {
      utm_campaign: campaign, phone, belong_type: objectType === 'house' ? 'house' : 'apartments',
      suggestion: coverage.suggestion, comment,
    },
  } as const;
}
