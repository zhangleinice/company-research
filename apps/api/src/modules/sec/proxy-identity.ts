import { load } from 'cheerio';
export function validateProxy(html: string, cik: string) {
  const $ = load(html);
  const values = (key: string) =>
    $('[name="dei:' + key + '"]')
      .toArray()
      .map((el) => $(el).text().trim());
  const ids = values('EntityCentralIndexKey');
  const forms = values('DocumentType');
  const contexts = $('xbrli\\:identifier')
    .toArray()
    .map((el) => $(el).text().trim());
  const matches = ids.length ? ids : contexts;
  if (
    !matches.length ||
    matches.some((x) => !/^\d{1,10}$/.test(x) || x.padStart(10, '0') !== cik) ||
    (forms.length
      ? forms.some((x) => x !== 'DEF 14A')
      : !/definitive proxy statement/i.test($('body').text()))
  )
    throw Error('无法核准代理声明的申报身份');
}
