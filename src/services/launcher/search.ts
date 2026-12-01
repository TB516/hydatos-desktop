import fuzzysort from "fuzzysort";
import type { DesktopApp } from "./apps.ts";

/** An app in the launcher's results, with where the query matched its name. */
export type AppMatch = {
  readonly app: DesktopApp;
  /** The UTF-16 indexes of the name's characters the query matched, empty when it didn't. */
  readonly nameIndexes: ReadonlyArray<number>;
};

// The fields searched, and how much a match in each counts. The name comes first, so its match is
// `result[0]`.
const searchFields: ReadonlyArray<{
  readonly text: (app: DesktopApp) => string | null;
  readonly weight: number;
}> = [
  { text: (app) => app.name, weight: 1 },
  { text: (app) => app.genericName, weight: 0.9 },
  { text: (app) => app.keywords.join(" "), weight: 0.85 },
  { text: (app) => app.appId.replace(/\.desktop$/, ""), weight: 0.8 },
  { text: (app) => app.description, weight: 0.7 },
];

const searchKeys = searchFields.map((field) => field.text);

// fuzzysort scores from 0 to 1, where 0.5 is a good match. Lower weighted matches are noise.
const MIN_RELEVANCE = 0.3;

// The most frecency can add to a match's relevance, enough to order close matches by use without
// lifting a poor match over a good one.
const MAX_FRECENCY_BONUS = 0.05;

/**
 * The launcher's results for `query`, best first. With no query, every app by frecency, then by
 * name. Otherwise apps whose name, generic name, keywords, desktop ID or description fuzzily
 * match, with the name weighted highest and frecency breaking near-ties.
 */
export function searchApps(
  apps: ReadonlyArray<DesktopApp>,
  query: string,
  scores: ReadonlyMap<string, number>,
): ReadonlyArray<AppMatch> {
  const frecency = (app: DesktopApp) => scores.get(app.appId) ?? 0;
  const trimmed = query.trim();

  if (trimmed === "") {
    return apps
      .toSorted((a, b) => frecency(b) - frecency(a) || compareNames(a, b))
      .map((app) => ({ app, nameIndexes: [] }));
  }

  const results = fuzzysort.go(trimmed, apps, {
    keys: searchKeys,
    // 0 means unlimited in fuzzysort 4; omitting it defaults to 10.
    limit: 0,
    threshold: MIN_RELEVANCE,
    scoreFn: (result) =>
      Math.max(...searchFields.map((field, index) => (result[index]?.score ?? 0) * field.weight)),
  });

  const ranked = results.map((result) => {
    const usage = frecency(result.obj);

    return {
      app: result.obj,
      nameIndexes: result[0]?.indexes ?? [],
      rank: result.score + (MAX_FRECENCY_BONUS * usage) / (usage + 2),
    };
  });

  return ranked
    .toSorted((a, b) => b.rank - a.rank || compareNames(a.app, b.app))
    .map(({ app, nameIndexes }) => ({ app, nameIndexes }));
}

function compareNames(a: DesktopApp, b: DesktopApp): number {
  return a.name.localeCompare(b.name);
}
