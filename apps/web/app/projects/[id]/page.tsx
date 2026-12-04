import { ProjectWorkspace } from '../../../components/projects/ProjectWorkspace';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ id: string }>;
}

export default async function ProjectPage({ params }: Props) {
  const { id } = await params;
  return <ProjectWorkspace id={id} />;
}
