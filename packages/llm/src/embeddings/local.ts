// In-process CPU embeddings via transformers.js (ONNX), the third tier of the embedding fallback chain.
// The package and model are optional: nothing is downloaded unless an approval callback says yes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { agileforgeHome } from "../models/catalog.user.ts";

const PKG = "@huggingface/transformers";
type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

export function localModelDir(home = agileforgeHome()): string {
  return join(home, "models");
}

export async function localPackageInstalled(): Promise<boolean> {
  try {
    await import(PKG);
    return true;
  } catch {
    return false;
  }
}

export function localModelCached(model: string, home = agileforgeHome()): boolean {
  return existsSync(join(localModelDir(home), ...model.split("/")));
}

export class LocalEmbedder {
  private extractor: Promise<Extractor> | null = null;
  constructor(
    private readonly model: string,
    private readonly home = agileforgeHome(),
  ) {}

  private load(): Promise<Extractor> {
    if (!this.extractor) {
      this.extractor = (async () => {
        const mod = (await import(PKG)) as {
          env: { cacheDir: string; allowRemoteModels: boolean };
          pipeline: (task: string, model: string, opts?: Record<string, unknown>) => Promise<Extractor>;
        };
        mod.env.cacheDir = localModelDir(this.home);
        return mod.pipeline("feature-extraction", this.model, { dtype: "q8" });
      })();
    }
    return this.extractor;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const ex = await this.load();
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 32) {
      const t = await ex(texts.slice(i, i + 32), { pooling: "mean", normalize: true });
      out.push(...t.tolist());
    }
    return out;
  }
}
