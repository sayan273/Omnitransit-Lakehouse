import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { LiveProvider } from "@/components/live-provider";
import { ModuleProvider } from "@/components/module-context";
import { Sidebar } from "@/components/sidebar";
import { TopBar } from "@/components/topbar";

export const metadata: Metadata = {
  title: "OmniTransit Lakehouse",
  description: "Delta Lake medallion lakehouse + vision + agentic RAG for cyber-logistics corridors",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="font-sans antialiased">
        <LiveProvider>
          <ModuleProvider>
            <Sidebar />
            <div className="relative z-10 md:ml-60">
              <TopBar />
              <main className="min-h-screen p-4 md:p-8">{children}</main>
            </div>
          </ModuleProvider>
        </LiveProvider>
      </body>
    </html>
  );
}
