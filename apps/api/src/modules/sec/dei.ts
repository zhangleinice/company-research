// SEC DEI namespaces have used dated, quarterly and annual releases.
export const isDeiConcept = (qualified: string | null | undefined) =>
  /^\{http:\/\/xbrl\.sec\.gov\/dei\/\d{4}(?:-\d{2}-\d{2}|q[1-4])?\}/.test(
    qualified ?? '',
  );
