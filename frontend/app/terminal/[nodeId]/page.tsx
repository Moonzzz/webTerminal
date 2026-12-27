import { redirect } from 'next/navigation';
import TerminalClient from '@/components/TerminalClient';

export default async function TerminalPage({
  params,
}: {
  params: Promise<{ nodeId: string }>;
}) {
  const { nodeId } = await params;
  if (nodeId !== 'custom') {
    redirect('/');
  }

  return <TerminalClient nodeName="Custom SSH" useStoredTarget />;
}
