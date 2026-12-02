import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Contentkalender · SocialFlow",
};

export default function KalenderLayout({ children }: { children: React.ReactNode }) {
  return children;
}
