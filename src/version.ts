import { t } from "./i18n/core";

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.4.0";

export const APP_GIT_SHA: string =
  typeof __GIT_SHA__ !== "undefined" ? __GIT_SHA__ : "dev";

export const APP_BUILD_TIME: string =
  typeof __BUILD_TIME__ !== "undefined" ? __BUILD_TIME__ : "";

export const APP_REPO_URL = "https://github.com/feuvan/ironreign";
export const APP_RELEASES_URL = `${APP_REPO_URL}/releases`;

export interface ChangelogSection {
  heading: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string;
  sections: ChangelogSection[];
}

/**
 * Parses Keep-a-Changelog formatted markdown into structured release records
 * for the in-game ChangelogModal.
 */
export function parseChangelog(markdown: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let currentRelease: ChangelogRelease | null = null;
  let currentSection: ChangelogSection | null = null;

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const relMatch = line.match(/^## \[([^\]]+)\](?:\s*-\s*(.+))?$/);
    if (relMatch) {
      currentRelease = {
        version: relMatch[1]!.trim(),
        date: relMatch[2]?.trim() ?? "",
        sections: [],
      };
      releases.push(currentRelease);
      currentSection = null;
      continue;
    }

    const secMatch = line.match(/^###\s+(.+)$/);
    if (secMatch && currentRelease) {
      currentSection = {
        heading: secMatch[1]!.trim(),
        items: [],
      };
      currentRelease.sections.push(currentSection);
      continue;
    }

    const itemMatch = line.match(/^-\s+(.+)$/);
    if (itemMatch && currentRelease) {
      if (!currentSection) {
        currentSection = { heading: t("common:changelog.defaultSection"), items: [] };
        currentRelease.sections.push(currentSection);
      }
      currentSection.items.push(itemMatch[1]!.trim());
    }
  }

  return releases;
}
