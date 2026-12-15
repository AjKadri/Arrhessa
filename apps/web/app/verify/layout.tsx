import type { ReactNode } from "react";
import { ProductShell } from "../../lib/shell.tsx";

export default function Layout({ children }: { children: ReactNode }) {
  return <ProductShell>{children}</ProductShell>;
}
