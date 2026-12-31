export interface Draft {
  name: string; problem: string; source: 'greenfield' | 'local_dir' | 'github_url'; path: string; url: string; inPlace: boolean; files: string[]; constraints: string; budget: string; developers: string;
}

export const emptyDraft = (): Draft => ({ name: '', problem: '', source: 'greenfield', path: '', url: '', inPlace: false, files: [], constraints: '', budget: '', developers: '' });

const DATASET = /\.(csv|tsv|parquet|jsonl|ndjson|xlsx|sqlite|db)$/i;

/** What still stops this project from being created, or null. */
export function draftProblem(d: Draft): string | null {
  if (!d.name.trim()) return 'Give the project a name.';
  if (d.problem.trim().length < 10) return 'Describe the problem in at least a sentence.';
  if (d.source === 'local_dir' && !d.path.trim()) return 'Choose the folder to work in.';
  if (d.source === 'github_url' && !/^https?:\/\/\S+\/\S+/.test(d.url.trim())) return 'Enter the full https:// address of the repository.';
  if (d.budget.trim() && !(Number(d.budget) > 0)) return 'The budget must be a number above zero.';
  return null;
}

/** The body of `POST /projects`. */
export function createInput(d: Draft) {
  return {
    name: d.name.trim(),
    problemStatement: d.problem.trim(),
    source: d.source === 'greenfield' ? { type: 'greenfield' } : d.source === 'github_url' ? { type: 'github_url', url: d.url.trim() } : { type: 'local_dir', path: d.path.trim() },
    workspaceMode: d.source === 'local_dir' && d.inPlace ? 'in_place' : 'isolated',
    documents: d.files.filter((f) => !DATASET.test(f)),
    datasets: d.files.filter((f) => DATASET.test(f)),
    constraints: d.constraints.trim(),
    ...(d.budget.trim() ? { budgetUsd: Number(d.budget) } : {}),
    ...(d.developers ? { maxDevelopers: Number(d.developers) } : {}),
  };
}
