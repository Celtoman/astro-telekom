import { ContentValidationError } from './content-validation-error';
import { validateStructuredBlock } from './general-home';
import { MOVIX_PAGE_SCHEMA, MOVIX_PAGE_VERSION, type MovixPageContent } from './movix-page-model';

export function validateMovixPage(raw: unknown, draft = false): string[] {
  const missing = validateStructuredBlock('movix', raw, MOVIX_PAGE_SCHEMA, true);
  const fail = (field: string, code: string, message: string): never => {
    const error = new ContentValidationError(field, code, message);
    error.block = 'movix';
    throw error;
  };
  if ((raw as MovixPageContent).version !== MOVIX_PAGE_VERSION) fail('version', 'VERSION', 'Неизвестная версия страницы Movix.');
  if (!draft && missing.length) fail(missing[0], 'REQUIRED', 'Страница Movix не готова к публикации: заполните обязательное поле.');
  return missing;
}
