import type { Metadata } from "next";
import { Space_Mono, Syne } from "next/font/google";
import { AmbientParticles } from "@/components/ambient-particles";
import { AppNav } from "@/components/app-nav";
import "./globals.css";

const syne = Syne({
  subsets: ["latin"],
  variable: "--font-syne",
});

const mono = Space_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "NEXUS AI",
  description: "Self-learning AI cockpit with memory graph and BYOK settings.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>): JSX.Element {
  return (
    <html lang="en">
      <body className={`${syne.variable} ${mono.variable}`}>
        <div className="orb orb-1" />
        <div className="orb orb-2" />
        <AmbientParticles />
        <AppNav />
        <main>{children}</main>
      </body>
    </html>
  );
}
