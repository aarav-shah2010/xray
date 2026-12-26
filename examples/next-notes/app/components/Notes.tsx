'use client';

import { useState } from 'react';
import type { Note } from '@/lib/notes';

export function Notes({ initial }: { initial: Note[] }) {
  const [notes, setNotes] = useState(initial);
  const [draft, setDraft] = useState('');

  async function addNote(event: React.FormEvent) {
    event.preventDefault();
    const res = await fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: draft }) });
    if (!res.ok) return;
    setNotes(await res.json());
    setDraft('');
  }

  return (
    <section>
      <form onSubmit={addNote}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What did you see?" aria-label="New note" />
        <button type="submit">Add note</button>
      </form>
      <ul>
        {notes.map((note) => (
          <NoteRow key={note.id} note={note} />
        ))}
      </ul>
    </section>
  );
}

function NoteRow({ note }: { note: Note }) {
  return (
    <li>
      {note.text} <small>{note.tags.join(', ')}</small>
    </li>
  );
}
