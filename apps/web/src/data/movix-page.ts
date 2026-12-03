import { MOVIX_PAGE_SCHEMA, MOVIX_PAGE_VERSION, type MovixPageContent } from '../../../api/src/movix-page-model.ts';
import { assertRenderedStructuredBlock, GeneralHomeRenderError } from './general-home.ts';

export function assertMovixPage(raw: unknown): asserts raw is MovixPageContent {
  assertRenderedStructuredBlock('movix', raw, MOVIX_PAGE_SCHEMA);
  if ((raw as MovixPageContent).version !== MOVIX_PAGE_VERSION) {
    throw new GeneralHomeRenderError('movix', 'version', 'Неизвестная версия страницы Movix.');
  }
}
