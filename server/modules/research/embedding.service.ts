// Local embedding-based reranker backed by @xenova/transformers (bge-small-zh-v1.5).
// The heavy dependency is imported lazily inside loadExtractor, so merely loading
// this module (or running CI tests) never requires @xenova/transformers to be present.

const DEFAULT_MODEL = 'Xenova/bge-small-zh-v1.5';
const DEFAULT_ENDPOINT = 'https://hf-mirror.com';
const DEFAULT_CACHE_DIR = '.runtime/embeddings';

export type EmbeddingTensor = { dims: number[]; data: Float32Array | number[] };
export type EmbeddingExtractor = (texts: string[]) => Promise<unknown>;
export type RerankResult = { index: number; relevance_score: number };

// Lazily resolve @xenova/transformers and return a feature-extraction pipeline that
// mean-pools and L2-normalizes. The model is downloaded to `cacheDir` via `endpoint`
// on first use, not on import.
export async function loadExtractor({
  model = DEFAULT_MODEL,
  endpoint = DEFAULT_ENDPOINT,
  cacheDir = DEFAULT_CACHE_DIR,
}: { model?: string; endpoint?: string; cacheDir?: string } = {}): Promise<EmbeddingExtractor> {
  // @ts-ignore - @xenova/transformers is a heavy optional dependency that may be absent (CI typechecks without it installed)
  const { env, pipeline } = (await import('@xenova/transformers')) as any;
  env.remoteHost = endpoint;
  env.cacheDir = cacheDir;
  return await pipeline('feature-extraction', model, { pooling: 'mean', normalize: true });
}

// Slice a single row (feature vector) out of a batched tensor {dims, data}.
function row({ dims, data }: EmbeddingTensor, index: number): Float32Array | number[] {
  const size = dims[dims.length - 1];
  const offset = index * size;
  return data.slice(offset, offset + size);
}

function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

// Re-rank candidates by cosine similarity to `query`, highest first. The extractor is
// a function that maps an array of texts to a batched tensor ({dims:[n,d], data}),
// where row 0 is the query embedding and rows 1..n are the candidate embeddings.
// Returns [{index, relevance_score}] sorted by relevance_score DESC; [] for no candidates.
export async function rerank(
  query: string,
  candidates: { content: string }[] | null | undefined,
  extractor: EmbeddingExtractor,
): Promise<RerankResult[]> {
  if (!candidates || candidates.length === 0) return [];
  const texts = [query, ...candidates.map(candidate => String(candidate.content))];
  const { dims, data } = (await extractor(texts)) as EmbeddingTensor;
  const queryVec = row({ dims, data }, 0);
  return candidates
    .map((_, index) => ({
      index,
      relevance_score: cosine(queryVec, row({ dims, data }, index + 1)),
    }))
    .sort((a, b) => b.relevance_score - a.relevance_score);
}
