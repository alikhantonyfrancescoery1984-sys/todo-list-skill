export interface Note { id: string; path: string; text: string; version: number }
export interface Task { id: string; noteId: string; text: string; line: number; done: boolean; ambiguous: boolean; blockId?: string }
export interface NoteObservation { noteId: string; date: string }
export interface Completion { taskId: string; noteId: string; at: string; precision?: 'instant' | 'day' }
export interface Receipt { id: string; noteId: string; taskIds: string[]; at: string }
export interface State { schemaVersion: 3; notes: Note[]; observations: NoteObservation[]; receipts: Receipt[]; completions: Completion[] }
/** Folder-to-module classification only; no board or scheduling configuration. */
export interface FolderConfig { fallback: string; columnMap: Record<string, string> }
export const FOLDER_CONFIG: FolderConfig = {
  fallback: 'processing',
  columnMap: {'AI learning/': 'AI', 'English/': 'english', '课程/英语/': 'english', 'thai/': 'thai', 'spainish/': 'thai', 'lessons/google lesson assignment/': 'google lesson assignment', 'lessons/research/': 'research', 'lessons/': '课程'}
};
export const emptyState = (): State => ({ schemaVersion: 3, notes: [], observations: [], receipts: [], completions: [] });
export function fingerprint(text: string): string {
  let h = 2166136261; for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}
export const id = (prefix: string): string => `${prefix}-${globalThis.crypto.randomUUID()}`;