// Only the fields used by resource search; provenance and file hashes stay on the course page.
export function discoveryFiles(catalog) {
  const sources = new Map(catalog.sources.map((s) => [s.id, s.name]));
  const byCode = Object.create(null);
  for (const course of catalog.courses) {
    const { code, resources } = course;
    if (!resources.length) continue;
    byCode[code] = resources.map(
      ({ id, title, type, authors, coverage, verified_at, locations, disputed }) => {
        const { note, evidence_url, review_url, contents, sample, basis, ...facts } = coverage;
        return {
          id,
          title,
          type,
          ...(disputed ? { disputed } : {}),
          authors,
          coverage: facts,
          verified_at,
          source_names: [...new Set(locations.map((l) => sources.get(l.source_id)))],
          locations: locations.map(
            ({ source_id, access, role, download_url, download_page, page_url, page_kind }) => ({
              source_id,
              access,
              role,
              download_url,
              download_page,
              page_url,
              page_kind,
            }),
          ),
        };
      },
    );
  }
  return new Map([['dist/data/site/resources.json', JSON.stringify(byCode)]]);
}
