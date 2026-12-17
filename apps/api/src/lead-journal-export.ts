import { leadReference } from './lead-reference';
import { strToU8, zipSync } from 'fflate';
import { LeadJournalQuery, visitExportRows } from './lead-journal';
import { transferLabels, checkLabels, placementLabels, typeLabels, decisionLabels, deliveryLabels, outcomeLabels, outcomeReasonLabels, stageLabels } from './lead-journal-labels';
import { classifyLeadReason } from './lead-reasons';
import { PrismaService } from './prisma.service';

type Cell = string | number | Date | null;
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
function xml(s: string) {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function row(cells: Cell[], index: number) {
  return (
    `<row r="${index}">` +
    cells
      .map((v, i) => {
        let col=i+1, letters='';
        while(col>0){col--;letters=String.fromCharCode(65+col%26)+letters;col=Math.floor(col/26);}
        const ref=letters+index;
        if (v instanceof Date) return `<c r="${ref}" s="1"><v>${(v.getTime() + 10800000) / 86400000 + 25569}</v></c>`;
        if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v || '')}</t></is></c>`;
      })
      .join('') +
    '</row>'
  );
}
function fields(raw:string|null){
  if(!raw)return null;
  const labels:Record<string,string>={houseKey:'Дом',tariff:'Тариф',equipment:'Оборудование',services:'Услуги',comment:'Вопрос'};
  try{
    const list=JSON.parse(raw);
    return Array.isArray(list) ? list.map(key=>labels[key]).filter(Boolean).join(', '):null;
  }catch{return null;}
}
const asDate = (v: string | null) => (v ? new Date(v) : null);
export async function exportLeadJournal(db: PrismaService, filters: LeadJournalQuery) {
  const dataRows = [
    row(
      [
        'Поступила, МСК',
        'Номер заявки',
        'Телефон',
        'Адрес',
        'Форма',
        'Страница',
        'Источник',
        'Итог',
        'Проверки',
        'Этап',
        'Причина',
        'Доставка',
        'Как принята',
        'Внешний номер',
        'Подтверждена, МСК',
        'Оповещение',
        'Основание решения',
        'Решение, МСК',
        'Тип обращения','Место вызова','Интерес','Город дома','Канал решения','Действие','Исходная заявка',
        'Обращений','Следующий шаг, МСК','Страница входа','UTM входа','Принята партнёром, МСК','Изменено','Больше не указано',
      ],
      1,
    ),
  ];
  const now = new Date();
  const summary = await db.$transaction(
    (tx) =>
      visitExportRows(tx, filters, now, (l) => {
        dataRows.push(
          row(
            [
              asDate(l.createdAt),
              leadReference(l.number),
              l.phone,
              l.address,
              l.formName,
              l.pageUrl,
              l.source,
              outcomeLabels[l.outcome],
              checkLabels[l.checkResult] || 'Нет данных',
              stageLabels[l.stage],
              l.outcomeReason==='manual_resolution' ? checkLabels[l.checkResult] : outcomeReasonLabels[l.outcomeReason],
              l.outcome==='resolved' && l.delivery==='not_sent' ? 'Без передачи' : l.delivery==='accepted' ? (l.recipient==='simulator'?'Принял имитатор':'Принял Тарифник') : deliveryLabels[l.delivery],
              outcomeReasonLabels[l.externalStatus || ''] || '',
              l.externalLeadId,
              asDate(l.deliveryConfirmedAt),
              l.notificationFailed
                ? 'Сбой'
                : (
                    {
                      SUCCEEDED: 'Отправлено',
                      PENDING: 'Ожидает',
                      QUEUED: 'В очереди',
                      RUNNING: 'Отправляется',
                      RETRYING: 'Повтор',
                    } as Record<string, string>
                  )[l.notificationStatus || ''] || 'Нет данных',
              l.reviewResolution ? decisionLabels[l.reviewResolution] || l.reviewResolution : null,
              asDate(l.ownerAt || l.reviewResolvedAt),
              typeLabels[l.intakeType || ''] || null,placementLabels[l.placement||'']||l.placement,l.interest,l.cityName,l.decisionSource,
              decisionLabels[l.ownerCommand||'']||null,l.primaryNumber ? leadReference(l.primaryNumber) : null,l.repeatCount,asDate(l.nextAt),l.firstPage,l.firstUtm,asDate(l.partnerAcceptedAt),fields(l.changedFields),fields(l.omittedFields),
            ],
            dataRows.length + 1,
          ),
        );
      }),
    { isolationLevel: 'RepeatableRead', timeout: 120_000 },
  );
  const summaryRows: Cell[][] = [
    ['Параметр', 'Значение'],
    ['Период (МСК)', summary.from + ' — ' + summary.to],
    ['Сформирован, МСК', now],
    ...(filters.transfer ? [['Выборка Тарифника',transferLabels[filters.transfer]]] : []),
    ['Группа', outcomeLabels[filters.outcome || ''] || 'Все'],
    ['Причина', outcomeReasonLabels[filters.outcomeReason || ''] || 'Все'],
    ['Поиск', filters.q || ''],
    ['Этап', stageLabels[filters.stage || ''] || 'Все'],
    ['Доставка', deliveryLabels[filters.delivery || ''] || 'Вся'],
    ['Причина обращения', filters.reasonCode === 'NONE' ? 'Не указана' : classifyLeadReason(filters.reasonCode)?.label || 'Все'],
    [
      'Фильтр оповещений',
      filters.notificationFailed === 'true' ? 'Сбой' : filters.notificationFailed === 'false' ? 'Без сбоя' : 'Все',
    ],
    ['Выгружено заявок', dataRows.length - 1],
    ['Поступило за период', summary.received],
    ...Object.entries(summary.counts).map(([k, v]) => [outcomeLabels[k], v]),
    ...Object.entries(summary.byReason).map(([k, v]) => [outcomeReasonLabels[k], v]),
    ['Сбой оповещения', summary.notificationFailed],
  ];
  const sheet = (body: string, widths: number[]) =>
    `<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`;
  const rel = (rels: string[][]) =>
    `<Relationships xmlns="${pkg}">${rels.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${office}/${kind}" Target="${target}"/>`).join('')}</Relationships>`;
  const files = {
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      [
        ['workbook.xml', 'sheet.main'],
        ['styles.xml', 'styles'],
        ['worksheets/sheet1.xml', 'worksheet'],
        ['worksheets/sheet2.xml', 'worksheet'],
      ]
        .map(
          ([file, type]) =>
            `<Override PartName="/xl/${file}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`,
        )
        .join('') +
      '</Types>',
    '_rels/.rels': rel([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Заявки" sheetId="1" r:id="rId1"/><sheet name="Сводка" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rel([
      ['rId1', 'worksheet', 'worksheets/sheet1.xml'],
      ['rId2', 'worksheet', 'worksheets/sheet2.xml'],
      ['rId3', 'styles', 'styles.xml'],
    ]),
    'xl/styles.xml': `<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy hh:mm"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': sheet(
      dataRows.join(''),
      [22, 32, 20, 36, 22, 32, 24, 24, 28, 24, 32, 26, 24, 24, 22, 22, 36, 22, 28,24,32,24,18,35,32,12,22,44,40,28,32,32],
    ),
    'xl/worksheets/sheet2.xml': sheet(summaryRows.map((r, i) => row(r, i + 1)).join(''), [36, 48]),
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}
