export type LiveBatchRequest = { id: string; view: string; query: string };
export type LiveBatchResult = { id: string; status: number; data?: unknown; error?: string };
export type LiveBatchResponse = { results: LiveBatchResult[] };
