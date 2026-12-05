import { ConversationManager } from '../../components/chat/ConversationManager';

export const dynamic = 'force-dynamic';

interface Props {
  searchParams: Promise<{ view?: string }>;
}

export default async function ConversationsPage({ searchParams }: Props) {
  const { view } = await searchParams;
  return <ConversationManager initialView={view === 'archived' || view === 'trash' ? view : 'active'} />;
}
