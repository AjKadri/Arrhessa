import { Verify } from "./verify.tsx";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Verify id={id} />;
}
