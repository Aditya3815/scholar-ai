import { useSyncExternalStore } from "react";
import { MAX_OA_ABSTRACT_CHARS, type Paper } from "@scholar/shared";
import { ApiError, api } from "./api/client";

/**
 * Compare two to four papers from their abstracts. The chosen papers and the table live for the visit, in memory; the server keeps nothing. Every cell of the table is a sentence of the
 * paper's own abstract (the server turns the model's numbers into those sentences).
 */
export const MAX_COMPARE = 4;
export const MIN_COMPARE = 2;
export const ASPECT_LABEL: Record<string, string> = { aim: "Question or aim", method: "Method", data: "Sample or data", finding: "Main finding", limits: "Limitations the abstract states" };

export type CompareRow = { n: number; title: string; year: number | null; read: boolean; cells: Record<string, string[]> };
export type CompareResult = { aspects: string[]; papers: CompareRow[]; reason: "no_abstract" | "failed" | "unusable" | "quota" | null };
type State = { picked: Paper[]; open: boolean; status: "idle" | "working" | "done" | "error"; result: CompareResult | null; error: string | null };

let state: State = { picked: [], open: false, status: "idle", result: null, error: null };
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};
export const useCompare = (): State =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );

const same = (a: Paper, b: Paper) => a.id === b.id;
/** A paper can be compared when its card has an abstract to read. */
export const canCompare = (p: Paper): boolean => (p.abstract ?? "").trim().length >= 40;
export const isPicked = (p: Paper, picked: readonly Paper[] = state.picked): boolean => picked.some((x) => same(x, p));

/** Pick or drop a paper. A fifth pick is refused (the bar says so), never swapped for another. */
export function togglePick(p: Paper): "added" | "removed" | "full" {
  if (isPicked(p)) {
    set({ picked: state.picked.filter((x) => !same(x, p)), status: "idle", result: null, error: null });
    return "removed";
  }
  if (state.picked.length >= MAX_COMPARE) return "full";
  set({ picked: [...state.picked, p], status: "idle", result: null, error: null });
  return "added";
}
export const clearPicks = () => set({ picked: [], open: false, status: "idle", result: null, error: null });
export const closeCompare = () => set({ open: false });

const SAY: Partial<Record<number, string>> = { 401: "Sign in to compare papers.", 429: "Too many requests just now. Please wait a minute and try again." };

export async function runCompare(): Promise<void> {
  if (state.picked.length < MIN_COMPARE || state.status === "working") return;
  set({ open: true, status: "working", result: null, error: null });
  try {
    const body = { papers: state.picked.map((p) => ({ title: p.title, year: p.year, abstract: (p.abstract ?? "").slice(0, MAX_OA_ABSTRACT_CHARS) })) };
    const r = await api<CompareResult>("/api/v1/papers/compare", { method: "POST", json: body });
    set({ status: "done", result: r });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0;
    set({ status: "error", error: SAY[status] ?? (e instanceof ApiError && e.status === 429 ? e.message : "Comparing did not work just now. Please try again.") });
  }
}
