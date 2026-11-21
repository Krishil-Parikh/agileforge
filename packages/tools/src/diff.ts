import { createTwoFilesPatch } from "diff";

export function unifiedDiff(
  path: string,
  before: string,
  after: string,
  context = 3,
): { diff: string; added: number; removed: number } {
  const diff = createTwoFilesPatch(`a/${path}`, `b/${path}`, before, after, "", "", { context });
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { diff, added, removed };
}
