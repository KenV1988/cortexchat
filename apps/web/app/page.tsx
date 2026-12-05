import { ChatWindow } from '../components/chat/ChatWindow';

interface Props {
  searchParams: Promise<{ temporary?: string; project?: string }>;
}

export default async function HomePage({ searchParams }: Props) {
  const params = await searchParams;
  const temporary = params.temporary === '1';
  const project = typeof params.project === 'string' ? params.project.slice(0, 100) : undefined;
  // The key makes "New chat" and "Temporary" start from a clean window.
  return <ChatWindow key={`${temporary}:${project ?? ''}`} initialMemory={{ projectId: temporary ? null : (project ?? null), memoryMode: null, isolated: false, noMemory: false, temporary }} />;
}
