import type { SecFilingsService } from '../sec/sec-filings.service';
import type { SecFilingReference } from '../sec/filing-identity';
import { filingTableLocations } from './filing-sections';
import { digest } from './generation-checkpoint';
export async function generationDocument(
  files: SecFilingsService,
  f: SecFilingReference,
  hash: string,
) {
  const current = await files.cachedDocument(f);
  if (!current) return null;
  if (current.hash === hash) return current;
  const old = await files.archivedDocument(f, hash);
  if (!old) return null;
  const content = (html: string) =>
    digest(
      filingTableLocations(html)
        .lines.filter((l) => !l.navigation)
        .map((l) => l.text),
    );
  return content(old.html) === content(current.html) ? old : null;
}
