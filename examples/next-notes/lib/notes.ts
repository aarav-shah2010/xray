import { DatabaseSync } from 'node:sqlite';

export interface Note { id: number; text: string; tags: string[] }

const store = globalThis as typeof globalThis & { notesDb?: DatabaseSync };

function db(): DatabaseSync {
  if (store.notesDb) return store.notesDb;
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL); CREATE TABLE tags (note_id INTEGER, name TEXT)');
  for (const [text, tag] of [['Heron by the weir', 'birds'], ['Otter prints in the mud', 'mammals'], ['First swallows of the year', 'birds'], ['Ice on the north bank', 'weather'], ['Kingfisher, twice', 'birds']]) {
    const { lastInsertRowid } = d.prepare('INSERT INTO notes (text) VALUES (?)').run(text);
    d.prepare('INSERT INTO tags VALUES (?, ?)').run(lastInsertRowid, tag);
  }
  return (store.notesDb = d);
}

/** Reads the tags one note at a time. X-RAY should notice. */
export async function listNotes(): Promise<Note[]> {
  const notes = db().prepare('SELECT id, text FROM notes ORDER BY id DESC').all() as { id: number; text: string }[];
  return notes.map((note) => ({ ...note, tags: tagsFor(note.id) }));
}

function tagsFor(noteId: number): string[] {
  return db().prepare('SELECT name FROM tags WHERE note_id = ?').all(noteId).map((row) => String(row.name));
}

export async function addNote(text: string): Promise<void> {
  db().prepare('INSERT INTO notes (text) VALUES (?)').run(text);
}
