import { addNote, listNotes } from '@/lib/notes';

export async function GET() {
  return Response.json(await listNotes());
}

export async function POST(request: Request) {
  const { text } = (await request.json()) as { text?: string };
  if (!text?.trim()) return Response.json({ error: 'Write something first.' }, { status: 400 });
  await addNote(text.trim());
  return Response.json(await listNotes(), { status: 201 });
}
