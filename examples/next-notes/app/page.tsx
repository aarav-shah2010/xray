import { listNotes } from '@/lib/notes';
import { Notes } from './components/Notes';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const notes = await listNotes();
  return (
    <main>
      <h1>Field notes</h1>
      <Notes initial={notes} />
    </main>
  );
}
