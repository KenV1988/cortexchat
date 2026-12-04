import { AgentTaskView } from '../../../components/agents/AgentTaskView';

export const dynamic = 'force-dynamic';

export default async function AgentTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AgentTaskView id={id} />;
}
